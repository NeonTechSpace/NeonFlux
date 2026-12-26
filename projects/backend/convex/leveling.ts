import { changeConfiguration } from "./configurationChange.ts"
import { v } from "convex/values"
import {
    LEVELING_LIMITS,
    LEVELING_VOICE_STEP_SECONDS,
    LevelingAwardRequest,
    LevelingManageOperation,
    LevelingManageRequest,
    LevelingPreflightRequest,
    LevelingQueryRequest,
    LevelingVoiceRequest,
    type LevelingAwardResult,
    type LevelingCandidate,
    type LevelingManageResult,
    type LevelingPreflightResult,
    type LevelingQueryResult,
    type LevelingRejectReason,
    type LevelingVoiceResult,
    sameLevelingFence,
} from "@neonflux/contracts/leveling"
import { serviceMutation, serviceQuery } from "./serviceGuard.ts"
import type { MutationCtx } from "./_generated/server.js"
import type { Doc } from "./_generated/dataModel.js"
import { actor, administrator } from "./moderationDomain.ts"
import { evaluationKey, roleSnapshots, safeRole } from "./rolesDomain.ts"
import { participationProtection, rolePolicy } from "./roleClaims.ts"
import { requireAdministrator } from "./moderationStore.ts"
import {
    advance,
    defaultLevelingSettings,
    levelForXp,
    levelMappings,
    levelingRewardMode,
    LEVELING_DAY,
    LEVELING_WINDOW,
    LEVELING_XP_CAP,
    observed,
    server,
    settingsPatch,
} from "./levelingDomain.ts"
import {
    currentXp,
    dropRankCounts,
    ensureProfile,
    levelingRank,
    levelingState,
    profileFence,
    publicAudit,
    publicProfile,
    queueLeveling,
    rankProfile,
    readLeveling,
    readProfile,
    startLevelingSweep,
    type LevelingRead,
} from "./levelingStore.ts"
import { decode, fail, failedWith, listsChannel, source } from "./validation.ts"
import { ringWork } from "./workSignal.ts"
async function admission(
    ctx: LevelingRead,
    serverId: string,
    message: LevelingCandidate,
    state: Doc<"levelingSettings"> | null,
    profile: Doc<"levelingProfiles"> | null,
): Promise<LevelingRejectReason | null> {
    const now = Date.now(),
        config = state?.config ?? defaultLevelingSettings()
    if (!config.enabled) return "disabled"
    if (
        message.createdAt < now - LEVELING_WINDOW ||
        message.createdAt > now + 1000 ||
        message.createdAt <= (state?.resetAt ?? -1) ||
        message.createdAt <= (profile?.resetAt ?? -1)
    )
        return "stale"
    if (
        (config.onlyChannelIds && !listsChannel(config.onlyChannelIds, message.channelId, message.parentChannelId)) ||
        listsChannel(config.excludedChannelIds, message.channelId, message.parentChannelId)
    )
        return "excluded"
    const receipt = await ctx.db
        .query("levelingAwardReceipts")
        .withIndex("by_source", (q) => q.eq("serverId", serverId).eq("messageId", message.messageId))
        .unique()
    if (receipt) return "duplicate"
    if (profile?.digests.some((x) => x.creditedAt > now - LEVELING_WINDOW && x.digest === message.digest))
        return "duplicate"
    if (
        (profile?.lastEventAt !== undefined &&
            message.createdAt - profile.lastEventAt < config.cooldownSeconds * 1000) ||
        (profile?.lastAwardAt !== undefined && now - profile.lastAwardAt < config.cooldownSeconds * 1000)
    )
        return "cooldown"
    const moderation = await ctx.db
        .query("moderationSettings")
        .withIndex("by_server", (q) => q.eq("serverId", serverId))
        .unique()
    if (moderation && moderation.config.defcon !== 3) return "policy"
    return null
}

/** When the member next earns: the later of the end of the wait after their last earning message and the one after their last award */
const cooldownEnd = (config: { cooldownSeconds: number }, lastEventAt: number, lastAwardAt: number) =>
    Math.max(lastEventAt, lastAwardAt) + config.cooldownSeconds * 1000

export const preflight = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<LevelingPreflightResult> => {
        const input = decode(LevelingPreflightRequest, request),
            serverId = server(input.serverId),
            message = input.candidate
        const state = await readLeveling(ctx, serverId),
            profile = await readProfile(ctx, serverId, message.userId),
            denied = await admission(ctx, serverId, message, state, profile),
            config = state?.config ?? defaultLevelingSettings()
        return denied
            ? {
                  eligible: false,
                  reason: denied,
                  ...(denied === "cooldown"
                      ? { nextAt: cooldownEnd(config, profile?.lastEventAt ?? 0, profile?.lastAwardAt ?? 0) }
                      : {}),
              }
            : { eligible: true, policyRevision: config.revision, fence: profileFence(config, profile) }
    },
})

export const award = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<LevelingAwardResult> => {
        const input = decode(LevelingAwardRequest, request),
            serverId = server(input.serverId),
            message = input.candidate,
            member = input.member,
            now = Date.now()
        const observedAt = observed(input.observedAt, now),
            expected = input.fence,
            policyRevision = input.policyRevision
        const state = await readLeveling(ctx, serverId),
            config = state?.config ?? defaultLevelingSettings(),
            old = await readProfile(ctx, serverId, message.userId)
        if (policyRevision !== config.revision || !sameLevelingFence(expected, profileFence(config, old)))
            return { awarded: false, reason: "fence" }
        const denied = await admission(ctx, serverId, message, state, old)
        if (denied)
            return {
                awarded: false,
                reason: denied,
                ...(denied === "cooldown"
                    ? { nextAt: cooldownEnd(config, old?.lastEventAt ?? 0, old?.lastAwardAt ?? 0) }
                    : {}),
            }
        if (
            member.userId !== message.userId ||
            member.isBot ||
            message.createdAt < Date.parse(member.joinedAt) ||
            Date.parse(member.joinedAt) > observedAt + 1000
        )
            return { awarded: false, reason: "membership" }
        if (config.excludedRoleIds.some((id) => member.roleIds.includes(id)))
            return { awarded: false, reason: "excluded" }
        // admission already verified moderationSettings.config.defcon === 3
        await participationProtection(ctx, serverId, member.userId, member.timeoutUntil, 3)
        const profile = old ?? (await ensureProfile(ctx, serverId, message.userId)),
            before = currentXp(config, profile),
            xp = Math.min(LEVELING_XP_CAP, before + config.xpPerMessage)
        const digests = [
            ...profile.digests.filter((x) => x.creditedAt > now - LEVELING_WINDOW),
            { digest: message.digest, creditedAt: now },
        ].slice(-64)
        await ctx.db.patch(profile._id, {
            xp,
            scoreEpoch: config.scoreEpoch,
            joinedAt: member.joinedAt,
            away: undefined,
            lastEventAt: message.createdAt,
            lastAwardAt: now,
            digests,
            digestExpiresAt: digests[0]!.creditedAt + LEVELING_WINDOW,
            ...(await rankProfile(ctx, profile, xp, config.scoreEpoch)),
        })
        await ctx.db.insert("levelingAwardReceipts", {
            serverId,
            messageId: message.messageId,
            userId: message.userId,
            createdAt: message.createdAt,
            expiresAt: now + LEVELING_DAY,
        })
        const rewardQueued =
            config.mappings.length > 0 &&
            (levelForXp(before) !== levelForXp(xp) || profile.joinedAt !== member.joinedAt)
        if (rewardQueued) await queueLeveling(ctx, serverId, message.userId, now)
        // The message names only the level the member reached
        const level = levelForXp(xp),
            announce = config.levelUp
        return {
            awarded: true,
            nextAt: cooldownEnd(config, message.createdAt, now),
            xpAdded: xp - before,
            profile: publicProfile(config, message.userId, (await ctx.db.get(profile._id))!),
            rewardQueued,
            ...(announce &&
            level > levelForXp(before) &&
            (!announce.rewardsOnly || config.mappings.some((mapping) => mapping.level === level))
                ? { levelUp: { level, channelId: announce.channelId } }
                : {}),
        }
    },
})

const VOICE_STEP = LEVELING_VOICE_STEP_SECONDS * 1000,
    // Two processes and their clocks differ a little, so a step may end this much early
    VOICE_SLACK = 30000,
    // A request that failed is sent again with the next one, and an older one is refused
    VOICE_WINDOW = 15 * 60000,
    // A repeated request is always one of the newest, since the bot sends one request at a time
    VOICE_BATCHES = 8
/**
 * Credits the time members spent in calls, one request per server every 5 minutes. A repeated request is found by its ID. Whoever sends
 * it, a member never earns more steps than fit after the end of their last credited one, so an overlapping second bot process doubles
 * nothing
 */
export const voice = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<LevelingVoiceResult> => {
        const input = decode(LevelingVoiceRequest, request),
            serverId = server(input.serverId),
            now = Date.now(),
            { endedAt } = input
        if (endedAt < now - VOICE_WINDOW || endedAt > now + 1000) fail(400, "Invalid request")
        let awarded = 0,
            rewardQueued = false
        const levelUps: LevelingVoiceResult["levelUps"] = [],
            result = () => ({ enabled: true, awarded, rewardQueued, levelUps })
        const state = await readLeveling(ctx, serverId),
            config = state?.config
        if (!config?.enabled || !config.voice) return { ...result(), enabled: false }
        const { xp: perStep, dailyXp } = config.voice
        const batches = await ctx.db
            .query("levelingVoiceBatches")
            .withIndex("by_server", (q) => q.eq("serverId", serverId))
            .unique()
        if (batches?.batchIds.includes(input.batchId)) return result()
        const moderation = await ctx.db
            .query("moderationSettings")
            .withIndex("by_server", (q) => q.eq("serverId", serverId))
            .unique()
        if (moderation && moderation.config.defcon !== 3) return result()
        const batchIds = [...(batches?.batchIds ?? []), input.batchId].slice(-VOICE_BATCHES)
        if (batches) await ctx.db.patch(batches._id, { batchIds })
        else await ctx.db.insert("levelingVoiceBatches", { serverId, batchIds })
        const day = Math.floor(now / LEVELING_DAY)
        for (const member of input.members) {
            if (
                config.excludedChannelIds.includes(member.channelId) ||
                config.excludedRoleIds.some((id) => member.roleIds.includes(id)) ||
                Date.parse(member.joinedAt) > endedAt
            )
                continue
            const old = await readProfile(ctx, serverId, member.userId)
            const steps =
                old?.voiceAt === undefined
                    ? member.steps
                    : Math.min(member.steps, Math.floor((endedAt - old.voiceAt + VOICE_SLACK) / VOICE_STEP))
            // Time in a call before a reset does not count toward the score after it
            const resetAt = Math.max(state?.resetAt ?? 0, old?.resetAt ?? 0)
            if (steps < 1 || endedAt - steps * VOICE_STEP < resetAt - VOICE_SLACK) continue
            const today = old?.voiceDay === day ? (old.voiceXp ?? 0) : 0,
                before = currentXp(config, old),
                earned = Math.min(steps * perStep, dailyXp - today, LEVELING_XP_CAP - before)
            if (earned < 1) continue
            try {
                await participationProtection(ctx, serverId, member.userId, member.timeoutUntil, 3)
            } catch (error) {
                if (failedWith(error, 403)) continue
                throw error
            }
            const profile = old ?? (await ensureProfile(ctx, serverId, member.userId)),
                xp = before + earned,
                level = levelForXp(xp)
            await ctx.db.patch(profile._id, {
                xp,
                scoreEpoch: config.scoreEpoch,
                joinedAt: member.joinedAt,
                away: undefined,
                voiceAt: endedAt,
                voiceDay: day,
                voiceXp: today + earned,
                ...(await rankProfile(ctx, profile, xp, config.scoreEpoch)),
            })
            awarded++
            const leveled = level > levelForXp(before)
            if (config.mappings.length > 0 && (leveled || profile.joinedAt !== member.joinedAt)) {
                await queueLeveling(ctx, serverId, member.userId, now)
                rewardQueued = true
            }
            const announce = config.levelUp
            if (
                leveled &&
                announce?.channelId &&
                (!announce.rewardsOnly || config.mappings.some((mapping) => mapping.level === level))
            )
                levelUps.push({ userId: member.userId, level, channelId: announce.channelId })
        }
        return result()
    },
})

async function audit(
    ctx: MutationCtx,
    serverId: string,
    actorId: string,
    value: {
        type: "adjust" | "reset-member" | "reset-server"
        scoreEpoch: number
        reason: string
        userId?: string
        beforeXp?: number
        afterXp?: number
    },
) {
    const state = await levelingState(ctx, serverId),
        now = Date.now()
    await ctx.db.patch(state._id, { nextAuditNo: advance(state.nextAuditNo) })
    const id = await ctx.db.insert("levelingAudits", {
        serverId,
        auditNo: state.nextAuditNo,
        actorId,
        ...value,
        createdAt: now,
        expiresAt: now + 180 * LEVELING_DAY,
    })
    return publicAudit((await ctx.db.get(id))!)
}
export const manage = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<LevelingManageResult> => {
        const input = decode(LevelingManageRequest, request),
            now = Date.now(),
            identity = source(input, now),
            op = input.operation
        const critical =
            op.type === "reset-member" ||
            op.type === "reset-server" ||
            op.type === "reconcile" ||
            (op.type === "mappings" && !op.mappings.length) ||
            (op.type === "settings" && op.patch.enabled === false)
        const who = await requireAdministrator(ctx, identity.serverId, input.actor, critical)
        const operationKey = evaluationKey(op),
            previous = await ctx.db
                .query("levelingManagementReceipts")
                .withIndex("by_source", (q) => q.eq("serverId", identity.serverId).eq("messageId", identity.messageId))
                .unique()
        if (previous) {
            if (
                previous.actorId !== who.userId ||
                previous.operationKey !== operationKey ||
                previous.createdAt !== identity.createdAt
            )
                fail(409, "Leveling source binding changed")
            return { duplicate: true }
        }
        await levelingState(ctx, identity.serverId)
        let result: LevelingManageResult
        if (op.type === "settings" || op.type === "mappings") {
            result = await changeConfiguration(
                ctx,
                identity.serverId,
                "leveling",
                {
                    kind: "chat",
                    createdAt: identity.createdAt,
                    actor: { userId: who.userId, source: "command" },
                    operation: op,
                },
                () => applyLevelingConfiguration(ctx, identity.serverId, op, now),
            )
        } else if (op.type === "adjust" || op.type === "reset-member" || op.type === "reset-server") {
            result = await applyLevelingConfiguration(ctx, identity.serverId, op, now, {
                actorId: who.userId,
                createdAt: identity.createdAt,
            })
        } else {
            if (op.userId !== undefined) {
                if (await readProfile(ctx, identity.serverId, op.userId))
                    await queueLeveling(ctx, identity.serverId, op.userId, now)
            } else await startLevelingSweep(ctx, identity.serverId)
            result = {
                duplicate: false,
                type: "reconcile",
                queued: op.userId === undefined || Boolean(await readProfile(ctx, identity.serverId, op.userId)),
            }
        }
        await ctx.db.insert("levelingManagementReceipts", {
            serverId: identity.serverId,
            messageId: identity.messageId,
            actorId: who.userId,
            operationKey,
            createdAt: identity.createdAt,
            expiresAt: now + LEVELING_DAY,
        })
        return result
    },
})

/**
 * Sets a member's score in the current season and records the correction in the leveling audit. Chat corrections and backup restores both
 * write it here. correctedAt orders corrections, so an older one queued behind this one never overrides it. Reward roles follow only when the
 * caller queues the member
 */
export async function correctProfile(
    ctx: MutationCtx,
    serverId: string,
    config: Doc<"levelingSettings">["config"],
    actorId: string,
    profile: Doc<"levelingProfiles">,
    change: { type: "adjust" | "reset-member"; xp: number; reason: string; correctedAt: number; resetAt?: number },
) {
    const record = await audit(ctx, serverId, actorId, {
        type: change.type,
        userId: profile.userId,
        beforeXp: currentXp(config, profile),
        afterXp: change.xp,
        scoreEpoch: config.scoreEpoch,
        reason: change.reason,
    })
    await ctx.db.patch(profile._id, {
        xp: change.xp,
        scoreEpoch: config.scoreEpoch,
        adjustmentRevision: advance(profile.adjustmentRevision),
        correctedAt: Math.max(change.correctedAt, profile.correctedAt ?? 0),
        ...(change.resetAt !== undefined ? { resetAt: Math.max(change.resetAt, profile.resetAt ?? 0) } : {}),
        ...(await rankProfile(ctx, profile, profile.away ? 0 : change.xp, config.scoreEpoch)),
    })
    return record
}

export const query = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<LevelingQueryResult> => {
        const input = decode(LevelingQueryRequest, request),
            serverId = server(input.serverId)
        const who = actor(input.actor),
            member = input.member,
            now = Date.now(),
            observedAt = observed(input.observedAt, now)
        if (
            who.userId !== member.userId ||
            !who.nativePermissionAuthorized ||
            member.isBot ||
            Date.parse(member.joinedAt) > observedAt + 1000
        )
            fail(403, "Current member permission required")
        const op = input.operation,
            state = await readLeveling(ctx, serverId),
            config = state?.config ?? defaultLevelingSettings()
        if (op.type === "settings" || op.type === "status" || op.type === "audits") {
            if (!administrator(who)) fail(403, "Administrator permission required")
        } else await participationProtection(ctx, serverId, member.userId, member.timeoutUntil)
        if (op.type === "settings") return { type: "settings", settings: config }
        if (op.type === "status")
            return {
                type: "status",
                dirty: state?.dirty ?? 0,
                sweepPending: state?.sweepPending ?? false,
                profiles: state?.profiles ?? 0,
            }
        if (op.type === "audits") {
            const before = op.beforeAuditNo ?? Number.MAX_SAFE_INTEGER
            const rows = await ctx.db
                .query("levelingAudits")
                .withIndex("by_number", (q) => q.eq("serverId", serverId).lt("auditNo", before))
                .order("desc")
                .take(11)
            return {
                type: "audits",
                audits: rows.slice(0, 10).map(publicAudit),
                ...(rows.length > 10 ? { nextBeforeAuditNo: rows[9]!.auditNo } : {}),
            }
        }
        if (op.type === "rank") {
            const userId = op.userId ?? who.userId,
                stored = await readProfile(ctx, serverId, userId),
                profile = publicProfile(config, userId, stored)
            if (profile.xp === 0) return { type: "rank", profile, rank: { type: "unranked" } }
            return {
                type: "rank",
                profile,
                rank: await levelingRank(ctx, state!, profile.xp, stored?.away === true),
            }
        }
        // Members who left the server keep their score and are not listed
        let rows: Doc<"levelingProfiles">[]
        if (op.cursor === undefined)
            rows = await ctx.db
                .query("levelingProfiles")
                .withIndex("by_board", (q) =>
                    q.eq("serverId", serverId).eq("scoreEpoch", config.scoreEpoch).eq("away", undefined).gt("xp", 0),
                )
                .order("desc")
                .take(11)
        else {
            const { xp, userId, scoreEpoch } = op.cursor
            if (scoreEpoch !== config.scoreEpoch) fail(409, "Leaderboard score epoch changed")
            const ties = await ctx.db
                .query("levelingProfiles")
                .withIndex("by_board", (q) =>
                    q
                        .eq("serverId", serverId)
                        .eq("scoreEpoch", config.scoreEpoch)
                        .eq("away", undefined)
                        .eq("xp", xp)
                        .lt("userId", userId),
                )
                .order("desc")
                .take(11)
            rows =
                ties.length === 11
                    ? ties
                    : [
                          ...ties,
                          ...(await ctx.db
                              .query("levelingProfiles")
                              .withIndex("by_board", (q) =>
                                  q
                                      .eq("serverId", serverId)
                                      .eq("scoreEpoch", config.scoreEpoch)
                                      .eq("away", undefined)
                                      .gt("xp", 0)
                                      .lt("xp", xp),
                              )
                              .order("desc")
                              .take(11 - ties.length)),
                      ]
        }
        const last = rows[9]
        return {
            type: "leaderboard",
            profiles: rows.slice(0, 10).map((row) => publicProfile(config, row.userId, row)),
            ...(rows.length > 10 && last
                ? { nextCursor: { xp: last.xp, userId: last.userId, scoreEpoch: config.scoreEpoch } }
                : {}),
        }
    },
})

// Chat, dashboard jobs and presets change settings, role rewards and XP corrections through here
export async function applyLevelingConfiguration(
    ctx: MutationCtx,
    serverId: string,
    value: unknown,
    now: number,
    actor?: { actorId: string; createdAt: number },
): Promise<LevelingManageResult> {
    const op = decode(LevelingManageOperation, value),
        identity = { serverId },
        state = await levelingState(ctx, serverId),
        config = state.config
    let result: LevelingManageResult
    if (op.type === "settings") {
        if (op.expectedRevision !== config.revision) fail(409, "Leveling settings changed")
        const settings = settingsPatch(config, op.patch)
        await ctx.db.patch(state._id, { config: settings })
        if ((!config.enabled && settings.enabled) || levelingRewardMode(config) !== levelingRewardMode(settings)) {
            await startLevelingSweep(ctx, identity.serverId)
            await ringWork(ctx)
        }
        result = { duplicate: false, type: "settings", settings }
    } else if (op.type === "mappings") {
        if (op.expectedMappingRevision !== config.mappingRevision) fail(409, "Leveling mappings changed")
        const mappings = levelMappings(op.mappings),
            roles = roleSnapshots(op.roles),
            policy = await rolePolicy(ctx, identity.serverId)
        for (const map of mappings) safeRole(identity.serverId, map.roleId, roles, policy.staffRoleIds, true)
        const refs = await ctx.db
            .query("roleReferences")
            .withIndex("by_consumer", (q) =>
                q.eq("serverId", identity.serverId).eq("consumerKey", "level").eq("configuration", true),
            )
            .take(LEVELING_LIMITS.rewards + 1)
        for (const ref of refs) {
            await ctx.db.delete(ref._id)
        }
        for (const map of mappings) {
            await ctx.db.insert("roleReferences", {
                serverId: identity.serverId,
                consumerKey: "level",
                roleId: map.roleId,
                configuration: true,
                desired: true,
                createdAt: now,
            })
        }
        const settings = { ...config, mappingRevision: advance(config.mappingRevision), mappings }
        await ctx.db.patch(state._id, { config: settings })
        await startLevelingSweep(ctx, identity.serverId)
        await ringWork(ctx)
        result = { duplicate: false, type: "settings", settings }
    } else if (op.type === "adjust" || op.type === "reset-member") {
        if (!actor) fail(403, "Administrator permission required")
        const userId = op.userId,
            profile = await ensureProfile(ctx, identity.serverId, userId)
        // Corrections apply in source order, so a delayed older correction cannot restore a superseded score
        if (op.type === "adjust" && actor.createdAt < (profile.correctedAt ?? 0))
            fail(409, "A newer correction was already applied")
        const xp = op.type === "adjust" ? op.xp : 0
        const record = await correctProfile(ctx, identity.serverId, config, actor.actorId, profile, {
            type: op.type,
            xp,
            reason: op.reason,
            correctedAt: actor.createdAt,
            ...(op.type === "reset-member" ? { resetAt: now } : {}),
        })
        await queueLeveling(ctx, identity.serverId, userId, now)
        await ringWork(ctx)
        result = {
            duplicate: false,
            type: "profile",
            profile: publicProfile(config, userId, (await ctx.db.get(profile._id))!),
            audit: record,
        }
    } else if (op.type === "reset-server") {
        if (!actor) fail(403, "Administrator permission required")
        const settings = { ...config, scoreEpoch: advance(config.scoreEpoch) },
            record = await audit(ctx, identity.serverId, actor.actorId, {
                type: "reset-server",
                scoreEpoch: settings.scoreEpoch,
                reason: op.reason,
            })
        await ctx.db.patch(state._id, { config: settings, resetAt: Math.max(now, state.resetAt ?? 0) })
        await dropRankCounts(ctx, state)
        await startLevelingSweep(ctx, identity.serverId)
        await ringWork(ctx)
        result = { duplicate: false, type: "reset", settings, audit: record }
    } else fail(400, "Invalid leveling configuration")
    return result
}
