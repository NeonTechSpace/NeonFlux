import { v } from "convex/values"
import { JAIL_RECORD_LIMIT } from "@neonflux/contracts/jail"
import {
    ModerationEvaluateRequest,
    ModerationJoinRequest,
    altGuardSettings,
    probationSettings,
    type AutomodRule,
    type ModerationEvaluateResult,
    type ModerationJoinResult,
} from "@neonflux/contracts/moderation"
import { matchesAttachmentRule, stripInvisible, withoutInvites } from "@neonflux/contracts/security-guards"
import { serviceMutation } from "./serviceGuard.ts"
import { reserveAction } from "./moderationActions.ts"
import { domains, domainMatches, foldWords, gateFor, wordMatches } from "./moderationDomain.ts"
import { deceptiveLink, protectedDomains } from "./moderationLinks.ts"
import { config, readSettings, receipt, state } from "./moderationStore.ts"
import { jailedRows, publicJailSettings, readJailRecord, readJailSettings } from "./jailStore.ts"
import type { Doc } from "./_generated/dataModel.js"
import type { MutationCtx, QueryCtx } from "./_generated/server.js"
import { decode, fresh, listsChannel } from "./validation.ts"
import { recordAudit } from "./auditLog.ts"

const PROBATION_INVITE =
    /(?:fluxer\.gg|fluxer\.(?:app|com)\/invite|discord\.gg|discord\.com\/invite|discordapp\.com\/invite)\/[^\s<>]+/i

const byPriority = (a: AutomodRule, b: AutomodRule) =>
    b.priority - a.priority || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
// The rule types that judge text alone: words, domains, invites and deceptive links
const contentTypes: readonly AutomodRule["type"][] = ["words", "domains", "invites", "deceptive-links"]
// ownInvites are the codes in the text that lead to the server itself
function contentMatches(rule: AutomodRule, content: string, ownInvites: readonly string[] = []) {
    if (rule.type === "deceptive-links") return deceptiveLink(content, [...protectedDomains, ...rule.patterns])
    if (rule.type === "words") {
        const folded = foldWords(content)
        return rule.patterns.some((p) => wordMatches(folded, p))
    }
    if (rule.type === "invites") {
        const others = withoutInvites(content, ownInvites).toLowerCase()
        return rule.patterns.some((p) => others.includes(p))
    }
    if (rule.type !== "domains") return false
    return rule.domainMode === "allow"
        ? domains(content).some((host) => !domainMatches([host], rule.patterns))
        : domainMatches(domains(content), rule.patterns)
}
/** The hash of a message with no text, files or stickers. Such messages have nothing in common, so they never count as one repeated */
const NOTHING_SAID = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
/** How long a timeout may take to take hold in Fluxer, which is the bot's deadline for that request */
const TIMEOUT_TAKES_HOLD_MS = 5000
/**
 * Whether a message was sent before NeonFlux's own timeout of its author took hold. The rest of a burst is still on its way then, and
 * timing the author out again for each message would fail or repeat the member's notice
 */
async function sentBeforeTimeout(
    ctx: MutationCtx,
    serverId: string,
    userId: string,
    sentAt: number,
    durationSeconds: number,
) {
    const held = await ctx.db
        .query("securityRecoveries")
        .withIndex("by_server_target_type", (q) =>
            q.eq("serverId", serverId).eq("targetId", userId).eq("type", "timeout"),
        )
        .order("desc")
        .first()
    if (!held || held.status === "uncertain") return false
    const row = await ctx.db
        .query("moderationCases")
        .withIndex("by_server_case", (q) => q.eq("serverId", serverId).eq("caseNo", held.caseNo))
        .unique()
    const length = row?.grant?.durationSeconds ?? 0
    return (
        length >= durationSeconds &&
        // One not confirmed yet counts from its reservation, so a lost confirmation never keeps the member from being timed out later
        sentAt <
            (held.knownDeadline === undefined ? held.createdAt : held.knownDeadline - length * 1000) +
                TIMEOUT_TAKES_HOLD_MS
    )
}
/** The name of the first enabled content rule that matches text NeonFlux would post for a member, or null. Exempt roles apply, and a channel limits rules to those covering it. A thread counts as in its parent channel too */
export async function blockingContentRule(
    ctx: QueryCtx | MutationCtx,
    serverId: string,
    content: string,
    roleIds: readonly string[],
    channelId?: string,
    parentChannelId?: string,
): Promise<string | null> {
    if (!config(await readSettings(ctx, serverId)).automodEnabled) return null
    const rules = (
        await ctx.db
            .query("automodRules")
            .withIndex("by_server_name", (q) => q.eq("serverId", serverId))
            .take(101)
    ).map((row) => row.rule as AutomodRule)
    return (
        rules
            .filter(
                (r) =>
                    r.enabled &&
                    contentTypes.includes(r.type) &&
                    !r.exemptRoleIds.some((id) => roleIds.includes(id)) &&
                    (channelId === undefined ||
                        ((!r.channelIds.length || listsChannel(r.channelIds, channelId, parentChannelId)) &&
                            !listsChannel(r.exemptChannelIds, channelId, parentChannelId))),
            )
            .sort(byPriority)
            .find((r) => contentMatches(r, content))?.name ?? null
    )
}

export const evaluate = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<ModerationEvaluateResult> => {
        const input = decode(ModerationEvaluateRequest, request)
        const now = Date.now()
        // Channel rules treat a message in a thread as in its parent channel too
        const { serverId, messageId, userId, channelId, parentChannelId, context, author } = input
        const roleIds = [...new Set(input.roleIds)]
        const timestamp = input.event === "edit" ? input.editedAt! : input.createdAt
        fresh(timestamp, now)
        const content = input.content
        const hash = input.contentHash
        const userMentions = [...new Set(input.mentionedUserIds)]
        const roleMentions = input.mentionedRoleIds === null ? null : [...new Set(input.mentionedRoleIds)]
        const everyone = input.mentionedEveryone
        const massMention = everyone === true || input.mentionedHere === true
        const attachments = input.attachments ?? []
        const targetIsStaff = input.targetIsStaff
        const current = await state(ctx, serverId)
        const settings = config(current)
        // A member message may carry its gate request. While message protection is off nothing is stored for it
        const gate = input.gate ? gateFor(settings, input.gate) : undefined
        const answer = (result: ModerationEvaluateResult): ModerationEvaluateResult =>
            gate ? { ...result, gate } : result
        if (gate && !gate.messageProtectionEnabled) return answer({ duplicate: false, blocked: false })
        // A webhook or another bot is checked only while automod checks bot messages, and nothing is stored for it otherwise
        if (author && !(settings.automodEnabled && settings.automodBotMessagesEnabled))
            return answer({ duplicate: false, blocked: false })
        const earlierCase = await ctx.db
            .query("moderationCases")
            .withIndex("by_server_source", (q) => q.eq("serverId", serverId).eq("sourceId", messageId))
            .take(3)
        // A catch that was only written down leaves the message open to an edit, which filters that act still judge
        const earlier = earlierCase.filter((c) => c.origin !== "manual"),
            settledBy = earlier.find((c) => c.action !== "log" || c.blocksPublic)
        if (settledBy || (earlier.length && input.event === "create"))
            return answer({ duplicate: true, blocked: settledBy?.blocksPublic ?? false })
        const protectedMember =
            targetIsStaff ||
            context.targetProtected ||
            Object.values(settings.staffRoleIds).some((list) => list.some((id) => roleIds.includes(id))) ||
            userId === context.botId
        // Staff and bot messages never trigger automod or honeypots, so skip receipt and window writes completely
        if (protectedMember) return answer({ duplicate: false, blocked: false })
        const version = input.event === "create" ? "create" : `edit:${timestamp}:${hash}`
        const claim = await receipt(ctx, serverId, `message:${messageId}`, now, {
            versions: [version],
            createCounted: input.event === "create",
        })
        if (claim.duplicate) {
            const latestEdit = Math.max(
                0,
                ...claim.row.versions.filter((v) => v.startsWith("edit:")).map((v) => Number(v.split(":")[1])),
            )
            if (
                claim.row.claimed ||
                claim.row.versions.includes(version) ||
                (input.event === "edit" && timestamp < latestEdit) ||
                (input.event === "create" && claim.row.createCounted)
            )
                return answer({ duplicate: true, blocked: claim.row.blocked })
            await ctx.db.patch(claim.row._id, {
                versions: [...claim.row.versions, version].slice(-2),
                createCounted: input.event === "create" || claim.row.createCounted,
            })
        }
        const written = earlier.length > 0 || claim.row.written === true
        const rules = settings.automodEnabled
            ? (
                  await ctx.db
                      .query("automodRules")
                      .withIndex("by_server_name", (q) => q.eq("serverId", serverId))
                      .take(101)
              ).map((row) => row.rule as AutomodRule)
            : []
        const mentions = userMentions.length + (roleMentions?.length ?? 0) + (massMention ? 1 : 0)
        const links = domains(content).length
        const raidHashes = [
            ...new Set([
                ...(content.trim().length > 0 ? [hash] : []),
                ...attachments
                    .map((attachment) => attachment.contentHash?.trim())
                    .filter((value): value is string => Boolean(value)),
            ]),
        ]
        if (input.event === "create" && settings.automodEnabled) {
            const where = {
                serverId,
                userId,
                channelId,
                ...(parentChannelId ? { parentChannelId } : {}),
                timestamp,
                expiresAt: now + 300000,
            }
            // Window rows are stored only while at least one enabled rule actually counts that window kind
            const counted = (type: AutomodRule["type"]) => rules.some((r) => r.enabled && r.type === type)
            if (counted("spam") || counted("repeat") || counted("channel-burst"))
                await ctx.db.insert("automodWindows", { ...where, kind: "message", contentHash: hash })
            if (mentions && counted("mention-rate"))
                await ctx.db.insert("automodWindows", { ...where, kind: "mention", count: mentions })
            if (links && counted("link-rate"))
                await ctx.db.insert("automodWindows", { ...where, kind: "link", count: links })
            if (raidHashes.length && counted("raid-wave"))
                for (const raidHash of raidHashes)
                    await ctx.db.insert("automodWindows", { ...where, kind: "raid", contentHash: raidHash })
        }
        // Evaluates rate rules with bounded reads and zero cross-rule starvation. Channel-scoped rules (up to 8 channels)
        // read their channel and parent-thread indexes directly; unscoped or content-hash rules share one cached bounded scan
        // per window kind within this event so earlier rules never exhaust or duplicate reads for later rules
        const MAX_SHARED_WINDOW_SCAN = 256
        const MAX_INDEXED_CHANNELS = 8
        const maxWindowMs = (types: readonly AutomodRule["type"][]) => {
            let maxSeconds = 0
            for (const rule of rules)
                if (rule.enabled && types.includes(rule.type) && rule.windowSeconds > maxSeconds)
                    maxSeconds = rule.windowSeconds
            return maxSeconds * 1000
        }
        const sharedMinSince = {
            message: now - maxWindowMs(["spam", "repeat", "channel-burst"]),
            mention: now - maxWindowMs(["mention-rate"]),
            link: now - maxWindowMs(["link-rate"]),
        } as const
        const raidMinSince = now - maxWindowMs(["raid-wave"])
        const sharedWindowCache = new Map<string, Promise<Doc<"automodWindows">[]>>()
        const readSharedWindows = (kind: "message" | "mention" | "link", sameContent: boolean) => {
            const cacheKey = `${kind}:${sameContent ? "hash" : "all"}`
            let pending = sharedWindowCache.get(cacheKey)
            if (!pending) {
                const minSince = sharedMinSince[kind]
                const query = sameContent
                    ? ctx.db
                          .query("automodWindows")
                          .withIndex("by_server_user_hash_time", (q) =>
                              q
                                  .eq("serverId", serverId)
                                  .eq("userId", userId)
                                  .eq("contentHash", hash)
                                  .gte("timestamp", minSince),
                          )
                    : ctx.db
                          .query("automodWindows")
                          .withIndex("by_server_user_kind_time", (q) =>
                              q
                                  .eq("serverId", serverId)
                                  .eq("userId", userId)
                                  .eq("kind", kind)
                                  .gte("timestamp", minSince),
                          )
                pending = query.order("desc").take(MAX_SHARED_WINDOW_SCAN)
                sharedWindowCache.set(cacheKey, pending)
            }
            return pending
        }
        const reaches = async (candidate: AutomodRule, kind: "message" | "mention" | "link", sameContent = false) => {
            let count = 0
            const since = now - candidate.windowSeconds * 1000
            const matches = (w: {
                kind: string
                channelId?: string
                parentChannelId?: string
                contentHash?: string
                count?: number
            }) =>
                w.kind === kind &&
                (!candidate.channelIds.length || listsChannel(candidate.channelIds, w.channelId, w.parentChannelId)) &&
                !listsChannel(candidate.exemptChannelIds, w.channelId, w.parentChannelId) &&
                (!sameContent || w.contentHash === hash)
            const scopedChannels =
                !sameContent && candidate.channelIds.length > 0 && candidate.channelIds.length <= MAX_INDEXED_CHANNELS
                    ? [...new Set(candidate.channelIds.filter((cid) => !candidate.exemptChannelIds.includes(cid)))]
                    : undefined
            if (scopedChannels) {
                let remaining = Math.max(candidate.threshold * 4, 256)
                const seen = new Set<string>()
                for (const scopedChannel of scopedChannels) {
                    const sources = [
                        ctx.db
                            .query("automodWindows")
                            .withIndex("by_server_user_kind_channel_time", (q) =>
                                q
                                    .eq("serverId", serverId)
                                    .eq("userId", userId)
                                    .eq("kind", kind)
                                    .eq("channelId", scopedChannel)
                                    .gte("timestamp", since),
                            ),
                        ctx.db
                            .query("automodWindows")
                            .withIndex("by_server_user_kind_parent_time", (q) =>
                                q
                                    .eq("serverId", serverId)
                                    .eq("userId", userId)
                                    .eq("kind", kind)
                                    .eq("parentChannelId", scopedChannel)
                                    .gte("timestamp", since),
                            ),
                    ]
                    for (const source of sources) {
                        for await (const w of source.order("desc")) {
                            if (remaining <= 0) return false
                            remaining--
                            if (seen.has(w._id)) continue
                            seen.add(w._id)
                            if (matches(w) && (count += w.count ?? 1) >= candidate.threshold) return true
                        }
                    }
                }
                return false
            }
            for (const w of await readSharedWindows(kind, sameContent)) {
                if (w.timestamp < since) break
                if (matches(w) && (count += w.count ?? 1) >= candidate.threshold) return true
            }
            return false
        }
        const channelBurstReaches = async (candidate: AutomodRule) => {
            const since = now - candidate.windowSeconds * 1000
            const channels = new Set<string>()
            for (const w of await readSharedWindows("message", false)) {
                if (w.timestamp < since) break
                if (
                    w.kind === "message" &&
                    w.channelId !== undefined &&
                    (!candidate.channelIds.length ||
                        listsChannel(candidate.channelIds, w.channelId, w.parentChannelId)) &&
                    !listsChannel(candidate.exemptChannelIds, w.channelId, w.parentChannelId)
                ) {
                    channels.add(w.channelId)
                    if (channels.size >= candidate.threshold) return true
                }
            }
            return false
        }
        const raidWindowCache = new Map<string, Promise<Doc<"automodWindows">[]>>()
        const readRaidWindows = (targetHash: string) => {
            let pending = raidWindowCache.get(targetHash)
            if (!pending) {
                pending = ctx.db
                    .query("automodWindows")
                    .withIndex("by_server_hash_time", (q) =>
                        q.eq("serverId", serverId).eq("contentHash", targetHash).gte("timestamp", raidMinSince),
                    )
                    .order("desc")
                    .take(MAX_SHARED_WINDOW_SCAN)
                raidWindowCache.set(targetHash, pending)
            }
            return pending
        }
        const raidWaveReaches = async (candidate: AutomodRule) => {
            if (!raidHashes.length) return false
            const since = now - candidate.windowSeconds * 1000
            for (const targetHash of raidHashes) {
                const users = new Set<string>()
                for (const w of await readRaidWindows(targetHash)) {
                    if (w.timestamp < since) break
                    if (w.kind !== "raid") continue
                    if (
                        candidate.channelIds.length > 0 &&
                        !listsChannel(candidate.channelIds, w.channelId, w.parentChannelId)
                    )
                        continue
                    if (listsChannel(candidate.exemptChannelIds, w.channelId, w.parentChannelId)) continue
                    users.add(w.userId)
                    if (users.size >= candidate.threshold) return true
                }
            }
            return false
        }
        // A webhook or bot has no member to warn or time out, so a warning only logs and a timeout deletes the message
        const wants = (r: AutomodRule) =>
            author ? ({ log: "log", warn: "log", delete: "delete", timeout: "delete" } as const)[r.action] : r.action
        const acts = (r: AutomodRule) => settings.automodMode === "enforce" && wants(r) !== "log"
        // One message gets one result, so a filter that only logs never keeps one that acts from acting
        const candidates = rules
            .filter(
                (r) =>
                    r.enabled &&
                    (!written || acts(r)) &&
                    (!r.channelIds.length || listsChannel(r.channelIds, channelId, parentChannelId)) &&
                    !listsChannel(r.exemptChannelIds, channelId, parentChannelId) &&
                    !r.exemptRoleIds.some((id) => roleIds.includes(id)),
            )
            .sort((a, b) => Number(wants(b) !== "log") - Number(wants(a) !== "log") || byPriority(a, b))
        let selected: AutomodRule | undefined
        for (const candidate of candidates) {
            const created = input.event === "create"
            const hits =
                candidate.type === "spam"
                    ? created && (await reaches(candidate, "message"))
                    : candidate.type === "repeat"
                      ? created && hash !== NOTHING_SAID && (await reaches(candidate, "message", true))
                      : candidate.type === "channel-burst"
                        ? created && (await channelBurstReaches(candidate))
                        : candidate.type === "raid-wave"
                          ? created && (await raidWaveReaches(candidate))
                          : candidate.type === "attachments"
                            ? matchesAttachmentRule(attachments, candidate.patterns, candidate.domainMode)
                            : candidate.type === "mention-rate"
                              ? created && mentions > 0 && (await reaches(candidate, "mention"))
                              : candidate.type === "link-rate"
                                ? created && links > 0 && (await reaches(candidate, "link"))
                                : candidate.type === "mentions"
                                  ? massMention ||
                                    userMentions.length + (roleMentions?.length ?? 0) >= candidate.threshold
                                  : contentMatches(candidate, content, input.ownInvites)
            if (hits) {
                selected = candidate
                break
            }
        }
        // Honeypots quarantine a member, so they apply to members only
        const honeypot =
            !author &&
            settings.securityEnabled &&
            settings.honeypotEnabled &&
            listsChannel(settings.honeypotChannelIds, channelId, parentChannelId) &&
            // A honeypot that only watches never replaces a matching automod rule that acts
            (settings.securityMode === "enforce" || (!written && !(selected && acts(selected))))
        const probation = probationSettings(settings)
        const probationTriggers: string[] = []
        if (
            !honeypot &&
            !author &&
            settings.securityEnabled &&
            probation.probationEnabled &&
            input.joinedAt !== undefined &&
            now - input.joinedAt < probation.probationMinutes * 60000 &&
            !probation.probationExemptRoleIds.some((id) => roleIds.includes(id))
        ) {
            const cleanContent = stripInvisible(withoutInvites(content, input.ownInvites ?? []))
            if (probation.probationBlockInvites && PROBATION_INVITE.test(cleanContent))
                probationTriggers.push("invite link")
            if (probation.probationBlockLinks && domains(cleanContent).length > 0 && !probationTriggers.length)
                probationTriggers.push("link")
            if (probation.probationBlockAttachments && attachments.length > 0) probationTriggers.push("attachment")
            if (probation.probationBlockForwards && input.hasForward === true)
                probationTriggers.push("forwarded message")
        }
        const probationHit =
            probationTriggers.length > 0 &&
            (settings.securityMode === "enforce" && probation.probationAction !== "log"
                ? !(selected && acts(selected))
                : !selected && !written)
        if (!honeypot && !probationHit && !selected) return answer({ duplicate: false, blocked: false })
        const securityTrigger = honeypot || probationHit
        const enforce = securityTrigger ? settings.securityMode === "enforce" : settings.automodMode === "enforce"
        const desired = honeypot ? "quarantine" : probationHit ? probation.probationAction : wants(selected!)
        const durationSeconds = honeypot
            ? 900
            : probationHit
              ? probation.probationDurationSeconds
              : selected!.durationSeconds
        const silences = desired === "timeout" || desired === "quarantine"
        const strongerTimeout =
            silences &&
            ((context.currentTimeoutUntil && Date.parse(context.currentTimeoutUntil) >= now + durationSeconds * 1000) ||
                (await sentBeforeTimeout(ctx, serverId, userId, timestamp, durationSeconds)))
        const may = (type: "delete" | typeof desired) =>
            context.botActionAuthorized &&
            (context.botAuthorizedActions === undefined || context.botAuthorizedActions.includes(type))
        // What NeonFlux cannot act on, by the checks reserveAction would refuse, is logged instead so the finding stays
        const cannotAct =
            desired !== "log" &&
            (!may(desired) ||
                (["warn", "timeout", "quarantine"].includes(desired) &&
                    (!context.botCanManageTarget || !context.actorCanManageTarget)) ||
                (silences && context.currentTimeoutUntil === undefined))
        // A timeout takes the message with it. A member already timed out, or one NeonFlux may not time out, still loses the message
        const action =
            !enforce || desired === "log"
                ? "log"
                : strongerTimeout || cannotAct
                  ? silences && may("delete")
                      ? "delete"
                      : "log"
                  : desired
        const deletes = action === "delete" || ((action === "timeout" || action === "quarantine") && may("delete"))
        const blocked = enforce && desired !== "log"
        const watching = enforce ? "" : " (watch only)"
        const unable = !enforce
            ? ""
            : cannotAct
              ? action === "delete"
                  ? " (NeonFlux could only delete the message)"
                  : " (NeonFlux could not act)"
              : silences && action !== "log" && !deletes
                ? " (NeonFlux could not delete the message)"
                : ""
        const raidWave = !securityTrigger && selected?.type === "raid-wave"
        const settle = () =>
            ctx.db.patch(claim.row._id, blocked ? { claimed: true, blocked: true } : { written: true as const })
        // The rest of a burst joins the case its rule opened within the rule's window, so staff get one case and one log post. A warning
        // always is a case of its own, since the warning limit counts them, and so is a timeout, which a member can appeal
        if (input.joinsCase && selected && !securityTrigger && !author && (action === "log" || action === "delete")) {
            const { name, windowSeconds } = selected,
                recent = await ctx.db
                    .query("moderationCases")
                    .withIndex("by_server_user", (q) => q.eq("serverId", serverId).eq("targetId", userId))
                    .order("desc")
                    .take(10)
            const open = recent.find(
                (row) =>
                    row.ruleName === name &&
                    row.origin !== "manual" &&
                    row.createdAt > now - windowSeconds * 1000 &&
                    !row.erased &&
                    (row.action === action || row.action === "timeout"),
            )
            if (open && desired !== "warn") {
                await ctx.db.patch(open._id, { caught: (open.caught ?? 1) + 1 })
                await settle()
                return answer({
                    duplicate: false,
                    blocked,
                    caught: { caseNo: open.caseNo, deleteMessage: action === "delete" },
                })
            }
        }
        const result = await reserveAction(ctx, {
            serverId,
            sourceId: messageId,
            settings,
            input: {
                type: action,
                ...(author ? {} : { targetId: userId }),
                channelId,
                ...(deletes ? { messageIds: [messageId] } : {}),
                ...(["timeout", "quarantine"].includes(action) ? { durationSeconds } : {}),
                reason: honeypot
                    ? `Honeypot triggered${watching}${unable}`
                    : probationHit
                      ? `New-member probation blocked ${probationTriggers.join(", ")}${watching}${unable}`
                      : author
                        ? `Automod ${selected!.name}, ${author} ${userId}${watching}${unable}`
                        : `Automod ${selected!.name}${watching}${unable}`,
            },
            context,
            origin: securityTrigger || raidWave ? "security" : "automod",
            ...(honeypot
                ? { incident: "honeypot" as const }
                : probationHit
                  ? { incident: "probation" as const }
                  : raidWave
                    ? { incident: "raid-wave" as const }
                    : {}),
            ...(!securityTrigger && selected ? { ruleName: selected.name } : {}),
            blocked,
            now,
        })
        await settle()
        return answer({ duplicate: false, blocked, ...result })
    },
})

export const join = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<ModerationJoinResult> => {
        const input = decode(ModerationJoinRequest, request)
        const now = Date.now()
        const { serverId, userId, joinedAt, targetIsStaff, context } = input
        fresh(joinedAt, now)
        let settings = config(await state(ctx, serverId))
        const claim = await receipt(ctx, serverId, `join:${userId}:${joinedAt}`, now)
        if (claim.duplicate) return { duplicate: true, settings }
        if (!settings.securityEnabled || targetIsStaff || context.targetProtected || userId === context.botId)
            return { duplicate: false, settings }
        if (settings.joinEnabled) {
            await ctx.db.insert("automodWindows", {
                serverId,
                userId,
                kind: "join",
                timestamp: joinedAt,
                expiresAt: now + 300000,
            })
        }
        const altGuard = altGuardSettings(settings)
        const altReasons = input.altReasons?.map((reason) => reason.trim()).filter(Boolean) ?? []
        const altFlagged = altGuard.altGuardEnabled && altReasons.length > 0
        const rawWatched = settings.watchlistEnabled
            ? await ctx.db
                  .query("securityWatchlist")
                  .withIndex("by_server_user", (q) => q.eq("serverId", serverId).eq("userId", userId))
                  .unique()
            : null
        const watched =
            rawWatched && (rawWatched.expiresAt === undefined || rawWatched.expiresAt > now) ? rawWatched : null
        const joins = settings.joinEnabled
            ? await ctx.db
                  .query("automodWindows")
                  .withIndex("by_server_kind_time", (q) =>
                      q
                          .eq("serverId", serverId)
                          .eq("kind", "join")
                          .gte("timestamp", now - settings.joinWindowSeconds * 1000),
                  )
                  .take(101)
            : []
        const burst = joins.length >= settings.joinThreshold
        if (!watched && !burst && !altFlagged) return { duplicate: false, settings }
        // One join-burst case covers every join inside the burst window
        const burstCase = burst
            ? await ctx.db
                  .query("moderationCases")
                  .withIndex("by_server_incident", (q) =>
                      q
                          .eq("serverId", serverId)
                          .eq("incident", "join-burst")
                          .gte("createdAt", now - settings.joinWindowSeconds * 1000),
                  )
                  .first()
            : null
        if (burstCase && !watched && !altFlagged) return { duplicate: false, settings, burstActive: true }
        let result: Awaited<ReturnType<typeof reserveAction>>,
            held = false
        // The case of a burst says what it changed in the server, since both stay until somebody undoes them
        const reacts = burst && !burstCase && settings.securityMode === "enforce",
            wantsPause = reacts && altGuard.joinPauseInvites,
            pauseInvites = wantsPause && input.pauseInvitesAuthorized === true,
            raisesDefcon = reacts && settings.joinDefcon2 && settings.defcon === 3
        const changed = [
            ...(pauseInvites
                ? ["Invites are paused until someone turns them on again in the server settings"]
                : wantsPause
                  ? ["Invites could not be paused, since NeonFlux lacks Manage community"]
                  : []),
            ...(raisesDefcon ? ["DEFCON is 2 until someone sets it back to 3"] : []),
        ]
            .map((step) => `. ${step}`)
            .join("")
        const fitted = (base: string, suffix: string) => {
            const room = 512 - suffix.length
            return `${base.length > room ? `${base.slice(0, room - 1)}…` : base}${suffix}`
        }
        const finding = watched
            ? ({
                  incident: "watchlist",
                  // Only security staff may read why, so the case names where
                  reason: `Watchlist member joined. Security staff see why with security watchlist show ${userId}`,
              } as const)
            : burst && !burstCase
              ? ({ incident: "join-burst", reason: "Join burst detected" } as const)
              : undefined
        // A flagged account is held also when its join is the one that completes a burst or is on the watchlist, in that same case
        if (finding && !altFlagged) {
            result = await reserveAction(ctx, {
                serverId,
                sourceId: `join:${userId}:${joinedAt}`,
                settings,
                input: {
                    type: "log",
                    targetId: userId,
                    reason: fitted(finding.reason, changed),
                },
                context,
                origin: "security",
                incident: finding.incident,
                now,
            })
        } else {
            const enforce = settings.securityMode === "enforce"
            const desired = altGuard.altAction
            const durationSeconds = altGuard.altQuarantineSeconds
            const strongerTimeout =
                desired === "quarantine" &&
                context.currentTimeoutUntil &&
                Date.parse(context.currentTimeoutUntil) >= now + durationSeconds * 1000
            let jailReady = desired === "jail",
                // Somebody jailed who comes back is held already, and a new length would end a jail that has none
                jailedAlready = false
            if (jailReady && enforce) {
                const jail = publicJailSettings(await readJailSettings(ctx, serverId))
                const jailRecord = await readJailRecord(ctx, serverId, userId)
                const atLimit =
                    !jailRecord && (await jailedRows(ctx, serverId, JAIL_RECORD_LIMIT)).length >= JAIL_RECORD_LIMIT
                jailReady =
                    jail.enabled &&
                    Boolean(jail.roleId && jail.channelId) &&
                    context.targetRoleIds !== undefined &&
                    !(jailRecord && jailRecord.state !== "active") &&
                    !atLimit
                jailedAlready = jailRecord?.state === "active"
            }
            const cannotAct =
                desired !== "log" &&
                (!context.botActionAuthorized ||
                    (context.botAuthorizedActions !== undefined && !context.botAuthorizedActions.includes(desired)) ||
                    !context.botCanManageTarget ||
                    !context.actorCanManageTarget ||
                    (desired === "quarantine" && context.currentTimeoutUntil === undefined) ||
                    (desired === "jail" && !jailReady))
            const action = !enforce || strongerTimeout || jailedAlready || cannotAct ? "log" : desired
            held = action !== "log" || jailedAlready
            const suffix = !enforce
                ? " (watch only)"
                : jailedAlready
                  ? " (already jailed)"
                  : cannotAct
                    ? " (NeonFlux could not act)"
                    : ""
            const reason = fitted(
                `${finding ? `${finding.reason}. ` : ""}Alt guard: ${altReasons.join(", ")}`,
                `${suffix}${changed}`,
            )
            result = await reserveAction(ctx, {
                serverId,
                sourceId: `join:${userId}:${joinedAt}`,
                settings,
                input: {
                    type: action,
                    targetId: userId,
                    ...(action === "quarantine" || action === "jail" ? { durationSeconds } : {}),
                    reason,
                },
                context,
                origin: "security",
                incident: finding?.incident ?? "alt-guard",
                now,
            })
        }
        await ctx.db.patch(claim.row._id, { claimed: true })
        if (raisesDefcon) {
            settings = { ...settings, defcon: 2 }
            await ctx.db.patch((await state(ctx, serverId))._id, { config: settings })
            await recordAudit(
                ctx,
                serverId,
                { userId: "system", name: "Auto-protection", source: "system" },
                {
                    kind: "setting",
                    feature: "moderation",
                    setting: "defcon",
                    summary: "Auto-protection raised DEFCON to 2 after join burst",
                    changes: [{ path: "defcon", before: 3, after: 2 }],
                },
            )
        }
        return {
            duplicate: false,
            settings,
            ...result,
            ...(pauseInvites ? { pauseInvites: true as const } : {}),
            // A flood of joins and a member who was held get no greeting. One who is only written down is greeted like anyone
            ...(burst || held ? { burstActive: true as const } : {}),
        }
    },
})
