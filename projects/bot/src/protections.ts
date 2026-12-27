import { createHash } from "node:crypto"
import {
    altGuardSettings,
    moderationGate,
    type AutomodAttachment,
    type ModerationActionContext,
    type ModerationActionType,
    type ModerationGateRequest,
    type ModerationGateResult,
    type ModerationSettings,
} from "@neonflux/contracts/moderation"
import type { ModerationActor } from "@neonflux/contracts/shared"
import { evaluateAltRisk, snowflakeCreatedAt, stripInvisible } from "@neonflux/contracts/security-guards"
import {
    guildFeatures,
    GuildFeatureToggles,
    ignoreNotFound,
    permissionBits,
    isThreadChannel,
    type BotEventContext,
    type Client,
    type GuildMember,
    type Message,
} from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Data, Effect, Exit } from "effect"
import { actionPermission } from "./action-executor.ts"
import type { BotConfig } from "./config.ts"
import { contained, warnFailure } from "./contained.ts"
import { actionContext, applyDefconPresence, performActionGrant } from "./moderation.ts"
import type { ModerationStore } from "./moderation-store.ts"
import { serverReplyStyle } from "./general-settings.ts"
import { ownInvites } from "./own-invites.ts"
import { NO_MENTIONS, renderCard } from "./reply-style.ts"
import { sourceTimestamp } from "./responses.ts"
import {
    channelPermissionInput,
    readAuthenticatedBotId,
    readSafetyAuthority,
    type SafetyAuthority,
} from "./safety-permissions.ts"
import {
    forgetRecentBanName,
    forgetServerSecurityMemory,
    recentBanNamesForServer,
    recordRecentBanName,
    rememberMemberName,
} from "./security-memory.ts"

export {
    forgetRecentBanName,
    forgetServerSecurityMemory,
    recentBanNamesForServer,
    recordRecentBanName,
    rememberMemberName,
}

class ProtectionHandlingError extends Data.TaggedError("ProtectionHandlingError")<{
    readonly stage: "identity" | "timestamp" | "context"
}> {}

// Protection fails closed for itself: it takes no action on an event it could not verify, and the event's other handlers still run
export function containProtection<A, E, R, B = A>(protection: Effect.Effect<A, E, R>, fallback: B) {
    return protection.pipe(
        Effect.catch((error) =>
            warnFailure("Protection could not verify an event and took no action", error).pipe(Effect.as(fallback)),
        ),
    )
}

const MAX_CONTENT = 20000,
    MAX_MENTIONS = 1000,
    MAX_ATTACHMENTS = 20

function parseTimestamp(value: string | null | undefined) {
    if (!value) return undefined
    const parsed = Date.parse(value)
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined
}

// Evaluation uses the bot's cached server data. A granted action reads Fluxer again before it acts
function protectionContext(client: Client, serverId: string, userId: string, channelId?: string) {
    return Effect.gen(function* () {
        const botId = yield* readAuthenticatedBotId(client)
        const authority = yield* readSafetyAuthority(client, serverId, botId, {
            targetId: userId,
            ...(channelId ? { channelId } : {}),
            cached: true,
        })
        const target = authority.target
        if (!target) return yield* Effect.fail(new ProtectionHandlingError({ stage: "identity" }))
        const bits = yield* Effect.try(() =>
            client.permissions.calculate({
                guild: authority.guild,
                member: authority.bot,
                roles: authority.roles,
                ...channelPermissionInput(authority),
            }),
        )
        const targetBits = yield* Effect.try(() =>
            client.permissions.calculate({ guild: authority.guild, member: target, roles: authority.roles }),
        )
        const actions: ModerationActionType[] =
            channelId === undefined
                ? ["log", "warn", "delete", "timeout", "quarantine", "jail"]
                : ["log", "warn", "delete", "timeout", "quarantine"]
        const botAuthorizedActions = actions.filter((action) => {
            const permission = actionPermission(action)
            return permission === undefined || (bits & permission) === permission
        })
        const context: ModerationActionContext = {
            ...actionContext(authority),
            botAuthorizedActions,
            ...(channelId === undefined ? { targetRoleIds: [...target.roleIds] } : {}),
        }
        const targetIsStaff =
            target.userId === authority.guild.ownerId || permissionBits.has(targetBits, "Administrator")
        const pauseInvitesAuthorized = permissionBits.has(authority.botServerPermissions, "ManageGuild")
        return {
            authority,
            target,
            botId,
            context,
            roleIds: [...new Set([serverId, ...target.roleIds])],
            targetIsStaff,
            pauseInvitesAuthorized,
        }
    }).pipe(Effect.mapError(() => new ProtectionHandlingError({ stage: "context" })))
}

/** What evaluation reads from the message itself, including forwarded snapshots and attachment metadata */
export function messageFacts(config: BotConfig, event: "create" | "edit", message: Message) {
    return Effect.gen(function* () {
        const createdAt = yield* sourceTimestamp(message)
        const editedAt = event === "edit" && message.editedAt ? Date.parse(message.editedAt) : undefined
        if (event === "edit" && (editedAt === undefined || !Number.isSafeInteger(editedAt)))
            return yield* Effect.fail(new ProtectionHandlingError({ stage: "timestamp" }))
        const snapshots = message.messageSnapshots ?? []
        const hasForward = snapshots.length > 0
        const snapshotTexts = snapshots.map((snapshot) => snapshot.content ?? "").filter((text) => text.length > 0)
        const combined =
            snapshotTexts.length > 0
                ? [message.content, ...snapshotTexts].filter((text) => text.length > 0).join("\n")
                : message.content
        const content = combined.length > MAX_CONTENT ? combined.slice(0, MAX_CONTENT) : combined
        const mentionedUserIds = [
            ...new Set([
                ...(message.mentions ?? []).map((user) => user.id),
                ...snapshots.flatMap((snapshot) => snapshot.mentionUserIds ?? []),
            ]),
        ].slice(0, MAX_MENTIONS)
        const hasRoleMentions =
            message.mentionRoleIds !== undefined ||
            snapshots.some((snapshot) => snapshot.mentionRoleIds !== undefined && snapshot.mentionRoleIds !== null)
        const mentionedRoleIds = hasRoleMentions
            ? [
                  ...new Set([
                      ...(message.mentionRoleIds ?? []),
                      ...snapshots.flatMap((snapshot) => snapshot.mentionRoleIds ?? []),
                  ]),
              ].slice(0, MAX_MENTIONS)
            : null
        const rawAttachments = [
            ...(message.attachments ?? []),
            ...snapshots.flatMap((snapshot) => snapshot.attachments ?? []),
        ]
        const attachments: AutomodAttachment[] = rawAttachments.slice(0, MAX_ATTACHMENTS).map((attachment) => ({
            filename: attachment.filename.slice(0, 256),
            ...(attachment.contentType ? { contentType: attachment.contentType.slice(0, 128) } : {}),
            ...(attachment.contentHash ? { contentHash: attachment.contentHash.slice(0, 128) } : {}),
        }))
        const normalizedText = stripInvisible(content).normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase()
        const attachmentHashes = attachments
            .map((attachment) => attachment.contentHash)
            .filter((hash): hash is string => Boolean(hash))
            .sort()
        // A message with none of these has the hash of nothing, which the backend never counts as a repeated message
        const stickers = [...(message.stickers ?? []), ...snapshots.flatMap((snapshot) => snapshot.stickers ?? [])]
            .map((sticker) => `sticker:${sticker.id}`)
            .sort()
        const hashSource = [normalizedText, ...attachmentHashes, ...stickers].join("\0")
        const joinedAt = parseTimestamp(message.member?.joinedAt)
        return {
            serverId: config.serverId,
            messageId: message.id,
            createdAt,
            event,
            ...(editedAt !== undefined ? { editedAt } : {}),
            userId: message.author.id,
            channelId: message.channelId,
            content,
            contentHash: createHash("sha256").update(hashSource).digest("hex"),
            mentionedUserIds,
            mentionedRoleIds,
            mentionedEveryone: message.mentionedEveryone ?? null,
            mentionedHere: Boolean(message.mentionedHere),
            hasForward,
            ...(joinedAt !== undefined ? { joinedAt } : {}),
            ...(attachments.length > 0 ? { attachments } : {}),
        }
    })
}
// The permission read already holds the channel, so a thread's parent costs nothing more
const parent = (channel: SafetyAuthority["channel"]) =>
    isThreadChannel(channel) ? { parentChannelId: channel.parentId } : {}

type GateRequest = Omit<ModerationGateRequest, "serverId">
type ProtectionIdentity = Effect.Success<ReturnType<typeof protectionContext>>

/** Whether a member runs the server or holds a role !mod staff names, as far as the last known settings tell */
export const isStaff = (actor: ModerationActor, settings: ModerationSettings | undefined) =>
    actor.isOwner ||
    actor.isAdministrator ||
    Object.values(settings?.staffRoleIds ?? {}).some((ids) => ids.some((id) => actor.roleIds.includes(id)))

// Whom the backend's evaluation passes before it counts or stores anything: the owner, Administrators, NeonFlux itself and holders of a
// staff role. Without known settings the staff roles are left to the backend
const neverActedOn = (identity: ProtectionIdentity, settings: ModerationSettings | undefined) =>
    identity.targetIsStaff ||
    identity.context.targetProtected ||
    Object.values(settings?.staffRoleIds ?? {}).some((ids) => ids.some((id) => identity.roleIds.includes(id)))

function evaluateMemberMessage(
    store: ModerationStore,
    config: BotConfig,
    event: "create" | "edit",
    message: Message,
    client: Client,
    gate?: GateRequest,
    exempt: (identity: ProtectionIdentity) => boolean = () => false,
) {
    return Effect.gen(function* () {
        const facts = yield* messageFacts(config, event, message)
        const identity = yield* protectionContext(client, config.serverId, message.author.id, message.channelId)
        if (exempt(identity)) return "exempt" as const
        const joinedAt = facts.joinedAt ?? parseTimestamp(identity.target.joinedAt)
        const result = yield* store.evaluate({
            ...facts,
            ...(joinedAt !== undefined ? { joinedAt } : {}),
            ...parent(identity.authority.channel),
            roleIds: identity.roleIds,
            targetIsStaff: identity.targetIsStaff,
            context: identity.context,
            joinsCase: true,
            ...(yield* ownInvites(client, config.serverId, facts.content)),
            ...(gate ? { gate } : {}),
        })
        return { result, identity, message }
    })
}
const grantOf = (
    store: ModerationStore,
    config: BotConfig,
    client: Client,
    { result, identity, message }: Exclude<Effect.Success<ReturnType<typeof evaluateMemberMessage>>, "exempt">,
) =>
    Effect.gen(function* () {
        if (result.grant)
            yield* performActionGrant(
                store,
                config.serverId,
                identity.botId,
                client,
                result.grant,
                config,
                // A deletion needs only what NeonFlux may do in the channel, which the evaluation just worked out. Five fresh reads for each
                // message would use up Fluxer's limit in the middle of a raid, while the spam stays visible
                result.grant.action === "delete" ? identity.authority : undefined,
            )
        // The message belongs to a case that is already open, so there is nothing to record about it
        else if (result.caught?.deleteMessage)
            yield* contained(
                client.messages
                    .delete(
                        { id: message.id, channelId: message.channelId },
                        { timeoutMs: 5000, auditReason: `NeonFlux case ${result.caught.caseNo}` },
                    )
                    .pipe(ignoreNotFound()),
                "A message of an open automod case could not be deleted",
            )
        return result.blocked
    })

function handleProtectionMessage(
    store: ModerationStore,
    config: BotConfig,
    event: "create" | "edit",
    message: Message,
    client: Client,
) {
    return evaluateMemberMessage(store, config, event, message, client).pipe(
        Effect.flatMap((evaluated) =>
            evaluated === "exempt" ? Effect.succeed(false) : grantOf(store, config, client, evaluated),
        ),
    )
}

/**
 * The gate answer for a member's message and, while message protection is on, the protection verdict. While the last answer
 * reported protection on, one evaluation answers both. For ordinary non-command chat when protection is known off at DEFCON 3,
 * the cached gate avoids a redundant backend round-trip until a chat command or dashboard/backup reload invalidates it.
 * With protection on, the cached gate also answers ordinary chat of a member protection never acts on, such as an Administrator.
 * A protection that could not judge the message reports unknown, as containProtection does
 */
export function admitMemberMessage(
    store: ModerationStore,
    hints: ModerationHints,
    config: BotConfig,
    event: "create" | "edit",
    message: Message,
    client: Client,
    gate: GateRequest,
    protect = true,
    ordinaryChat = false,
) {
    return Effect.gen(function* () {
        const settled =
            ordinaryChat && gate.command === "public" && hints.known() && hints.defcon() === 3
                ? {
                      gate: {
                          allowed: true,
                          defcon: 3 as const,
                          messageProtectionEnabled: hints.messageProtection(),
                          joinProtectionEnabled: hints.joinProtection(),
                          botMessageProtectionEnabled: hints.botMessages(),
                      },
                      blocked: false as const,
                  }
                : undefined
        if (settled && !settled.gate.messageProtectionEnabled) return settled
        const tried = protect && hints.messageProtection()
        if (tried) {
            const evaluated = yield* containProtection(
                evaluateMemberMessage(
                    store,
                    config,
                    event,
                    message,
                    client,
                    gate,
                    (identity) => settled !== undefined && neverActedOn(identity, hints.settings()),
                ),
                undefined,
            )
            if (settled && evaluated === "exempt") return settled
            if (evaluated && evaluated !== "exempt") {
                const blocked = yield* containProtection(grantOf(store, config, client, evaluated), "unknown" as const)
                return {
                    gate: evaluated.result.gate ?? (yield* store.gate({ serverId: config.serverId, ...gate })),
                    blocked,
                }
            }
        }
        const answer = yield* store.gate({ serverId: config.serverId, ...gate })
        const blocked =
            !protect || !answer.messageProtectionEnabled
                ? false
                : tried
                  ? ("unknown" as const)
                  : yield* containProtection(
                        handleProtectionMessage(store, config, event, message, client),
                        "unknown" as const,
                    )
        return { gate: answer, blocked }
    })
}

/**
 * Automod for a message from a webhook or another bot. NeonFlux's own messages are never evaluated. It reads no member, since
 * a webhook has none, and a granted action can only log or delete the message
 */
export function handleBotProtectionMessage(
    store: ModerationStore,
    config: BotConfig,
    event: "create" | "edit",
    message: Message,
    client: Client,
) {
    return Effect.gen(function* () {
        const botId = yield* readAuthenticatedBotId(client)
        if (message.author.id === botId) return
        const facts = yield* messageFacts(config, event, message)
        const authority = yield* readSafetyAuthority(client, config.serverId, botId, {
            channelId: message.channelId,
            cached: true,
        })
        const bits = yield* Effect.try(() =>
            client.permissions.calculate({
                guild: authority.guild,
                member: authority.bot,
                roles: authority.roles,
                ...channelPermissionInput(authority),
            }),
        )
        const botAuthorizedActions = (["log", "delete"] as const).filter(
            (action) => (bits & (actionPermission(action) ?? 0n)) === (actionPermission(action) ?? 0n),
        )
        const result = yield* store.evaluate({
            ...facts,
            ...parent(authority.channel),
            roleIds: [],
            targetIsStaff: false,
            author: message.webhookId ? "webhook" : "bot",
            ...(yield* ownInvites(client, config.serverId, facts.content)),
            context: { ...actionContext(authority), botAuthorizedActions },
        })
        if (result.grant)
            yield* performActionGrant(
                store,
                config.serverId,
                botId,
                client,
                result.grant,
                config,
                result.grant.action === "delete" ? authority : undefined,
            )
    })
}

/** Server-scoped invalidation hooks so dashboard or backup changes clear cached moderation hints immediately */
export const moderationRechecks = new Map<string, () => void>()

/** What the last moderation answer reported. Undefined until the first answer */
export interface ModerationHints {
    readonly known: () => boolean
    readonly botMessages: () => boolean
    readonly messageProtection: () => boolean
    readonly joinProtection: () => boolean
    readonly defcon: () => 1 | 2 | 3 | undefined
    readonly settings: () => ModerationSettings | undefined
    readonly recheck: () => void
}

/**
 * The gate flags and DEFCON level as the server's startup observation, each gate, evaluation and join answer and each chat
 * settings change report them. A bot message costs no backend call while bot message checks are off, and ordinary chat skips
 * gate checks while protection is known off at DEFCON 3 until a chat command or dashboard/backup reload invalidates the hint
 */
export function trackModerationHints(store: ModerationStore) {
    let gate: ModerationGateResult | undefined
    let currentSettings: ModerationSettings | undefined
    const learn = (answer: ModerationGateResult | undefined) =>
        Effect.sync(() => {
            if (answer) gate = answer
        })
    const settings = (value: ModerationSettings) =>
        Effect.sync(() => {
            currentSettings = value
            gate = moderationGate(value, "public")
        })
    const tracked: ModerationStore = {
        ...store,
        evaluate: (input) => store.evaluate(input).pipe(Effect.tap((result) => learn(result.gate))),
        observe: (input) => store.observe(input).pipe(Effect.tap((result) => settings(result.settings))),
        join: (input) => store.join(input).pipe(Effect.tap((result) => settings(result.settings))),
        gate: (input) => store.gate(input).pipe(Effect.tap(learn)),
        query: (input) =>
            store
                .query(input)
                .pipe(Effect.tap((result) => (result.type === "settings" ? settings(result.settings) : Effect.void))),
        manage: (input) =>
            store
                .manage(input)
                .pipe(
                    Effect.tap((result) =>
                        !result.duplicate && result.type === "settings" ? settings(result.settings) : Effect.void,
                    ),
                ),
    }
    const hints: ModerationHints = {
        known: () => gate !== undefined,
        botMessages: () => gate?.botMessageProtectionEnabled ?? false,
        messageProtection: () => gate?.messageProtectionEnabled ?? true,
        joinProtection: () => gate?.joinProtectionEnabled ?? true,
        defcon: () => gate?.defcon,
        settings: () => currentSettings,
        recheck: () => {
            gate = undefined
            currentSettings = undefined
        },
    }
    return { hints, store: tracked }
}

/** The case of a burst says that invites are paused, so staff hear at once when that did not work. A burst asks for the pause once */
const tellPauseFailed = (client: Client, serverId: string, logChannelId: string | null) =>
    Effect.gen(function* () {
        if (!logChannelId) return
        const card = {
            title: "Invites could not be paused",
            description:
                "A join burst is on and Fluxer did not confirm the pause. Check the invites in the server settings",
        }
        yield* contained(
            client.messages.send(
                logChannelId,
                { ...renderCard(card, serverReplyStyle(serverId))[0]!, allowedMentions: NO_MENTIONS },
                { timeoutMs: 5000 },
            ),
            "Staff could not be told that invites stay open during a join burst",
        )
    })

/** Join protection for a new member, using zero per-join user fetches. Returns the server settings and whether a burst is active */
export function handleProtectionJoin(
    store: ModerationStore,
    config: BotConfig,
    context: BotEventContext<"guildMemberAdd">,
    hints?: ModerationHints,
): Effect.Effect<{ readonly settings: ModerationSettings; readonly burstActive: boolean } | undefined, unknown> {
    return Effect.gen(function* () {
        const member: GuildMember = context.event
        if (member.guildId !== config.serverId) return
        if (member.user && member.user.id !== member.userId)
            return yield* Effect.fail(new ProtectionHandlingError({ stage: "identity" }))
        if (member.isBot || member.user?.isBot || member.user?.isSystem) return
        const joinedAt = Date.parse(member.joinedAt)
        if (!Number.isSafeInteger(joinedAt) || joinedAt < 0)
            return yield* Effect.fail(new ProtectionHandlingError({ stage: "timestamp" }))
        const username = member.user?.username ?? member.username
        const displayName = member.user?.displayName ?? null
        rememberMemberName(config.serverId, member.userId, [username, displayName, member.nickname])
        const identity = yield* protectionContext(context.client, config.serverId, member.userId)
        const cachedSettings = hints?.settings()
        const policy = cachedSettings
            ? altGuardSettings(cachedSettings)
            : { ...altGuardSettings({}), altGuardEnabled: true }
        const now = yield* Clock.currentTimeMillis
        const accountCreatedAt = snowflakeCreatedAt(member.userId)
        const verdict = evaluateAltRisk(
            {
                userId: member.userId,
                joinedAt,
                ...(accountCreatedAt !== undefined ? { accountCreatedAt } : {}),
                username,
                displayName,
                hasAvatar: member.user ? Boolean(member.user.avatar || member.avatar) : true,
                flags: member.user?.flags ?? 0,
                recentBannedNames: recentBanNamesForServer(config.serverId, now, member.userId),
            },
            policy,
        )
        const altReasons = verdict.reasons.slice(0, 10).map((reason) => reason.slice(0, 160))
        const result = yield* store.join({
            serverId: config.serverId,
            userId: member.userId,
            joinedAt,
            targetIsStaff: identity.targetIsStaff,
            ...(altReasons.length ? { altReasons } : {}),
            pauseInvitesAuthorized: identity.pauseInvitesAuthorized,
            context: identity.context,
        })
        yield* applyDefconPresence(context.client, config, result.settings.defcon)
        if (result.pauseInvites) {
            const paused = yield* Effect.exit(
                Effect.gen(function* () {
                    const guild = yield* context.client.guilds.fetch(config.serverId, { timeoutMs: 5000 })
                    if (guildFeatures.toggles(guild.features).includes(GuildFeatureToggles.InvitesDisabled)) return
                    yield* context.client.guilds.edit(
                        config.serverId,
                        {
                            featureToggles: guildFeatures.patch(guild.features, {
                                enable: [GuildFeatureToggles.InvitesDisabled],
                            }),
                        },
                        { timeoutMs: 5000, auditReason: "NeonFlux join-burst protection" },
                    )
                }),
            )
            if (Exit.isFailure(paused)) {
                if (Cause.hasInterrupts(paused.cause)) return yield* Effect.failCause(paused.cause)
                yield* warnFailure("Server invites could not be paused during join-burst protection", paused.cause)
                yield* tellPauseFailed(context.client, config.serverId, result.settings.logChannelId)
            }
        }
        if (result.grant)
            yield* performActionGrant(store, config.serverId, identity.botId, context.client, result.grant, config)
        return { settings: result.settings, burstActive: Boolean(result.burstActive) }
    })
}
