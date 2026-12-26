import {
    auditActionCategory,
    type MetadataLogsCategory,
    type MetadataLogsEventSelector,
    type MetadataLogsEventType,
} from "@neonflux/contracts/metadata-logs"
import type {
    Client,
    GuildAuditLogEntryCreate,
    Message,
    PreviousSnapshots,
    StageInstance,
    VoiceState,
    VoiceStateSnapshot,
} from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Effect } from "effect"
import { READ_AGAIN_MS } from "./contained.ts"
import type { MetadataLogsStore } from "./metadata-log-store.ts"
import {
    createMetadataObservationSession,
    projectMetadataEvent,
    projectVoiceMetadataEvent,
    type MetadataPrevious,
    type TrackedVoiceState,
} from "./metadata-log-projector.ts"
import { createWebhookNames } from "./metadata-log-webhooks.ts"
import { COUNTER_AUDIT_REASON } from "./counter-worker.ts"
import { REPORT_AUDIT_REASON } from "./report-command.ts"
import { remember } from "./optional-work.ts"
import { messageRevisionsOf } from "./message-revisions.ts"
import { readAuthenticatedBotId } from "./safety-permissions.ts"
import { readChannelParent } from "./channel-parents.ts"

/** How long gateway events skip admission after the backend answered that metadata logs, or message logging, are off, unless a logs change rechecks sooner */
export const METADATA_OFF_RECHECK_MS = 60000
/**
 * Maximum age of the in-memory routing manifest before an opportunistic refresh. Every logs change rechecks it at once, so this only
 * bounds a change the bot missed
 */
export const METADATA_ROUTING_TTL_MS = 3600000
/** Minimum interval between automatic routing refreshes triggered by an unexpected unrouted answer */
const UNROUTED_RECHECK_COOLDOWN_MS = 10000
/** Each server's recheck after a logs change made on the dashboard or restored from a backup, which reach the bot outside chat */
export const metadataRechecks = new Map<string, () => Effect.Effect<void>>()

export interface GatewayRoutingManifest {
    readonly enabled: boolean
    readonly configRevision: number
    readonly activeCategories: ReadonlySet<MetadataLogsCategory>
    readonly enabledEvents: ReadonlySet<MetadataLogsEventSelector>
    readonly disabledEvents: ReadonlySet<MetadataLogsEventSelector>
    readonly fetchedAt: number
}

const VOICE_EVENT_TYPES: readonly MetadataLogsEventType[] = ["voice-join", "voice-leave", "voice-move", "voice-state"]
const STAGE_EVENT_TYPES: readonly MetadataLogsEventType[] = ["stage-create", "stage-update", "stage-delete"]

/** Pure routing predicate used by Layer 2 gateway gating to drop unrouted events in RAM before projection or REST/Convex calls */
export function isGatewayEventRouted(
    routing: GatewayRoutingManifest,
    category: MetadataLogsCategory,
    eventType: MetadataLogsEventType,
    auditAction?: number,
): boolean {
    if (!routing.enabled) return false
    if (auditAction !== undefined) {
        const specific = `audit-entry:${auditAction}` as MetadataLogsEventSelector
        if (routing.disabledEvents.has(specific)) return false
        if (routing.enabledEvents.has(specific)) return true
        if (routing.disabledEvents.has("audit-entry")) return false
        if (routing.enabledEvents.has("audit-entry")) return true
        return routing.activeCategories.has(auditActionCategory(auditAction)) || routing.activeCategories.has("audit")
    }
    if (routing.disabledEvents.has(eventType)) return false
    if (routing.enabledEvents.has(eventType)) return true
    return routing.activeCategories.has(category)
}

/** Whether any voice event is currently routed (used to keep voice state memory at zero when Voice is opt-out) */
export function isVoiceRouted(routing: GatewayRoutingManifest): boolean {
    return (
        routing.enabled &&
        (routing.activeCategories.has("voice") || VOICE_EVENT_TYPES.some((type) => routing.enabledEvents.has(type)))
    )
}

function isStageRouted(routing: GatewayRoutingManifest): boolean {
    return routing.enabled && STAGE_EVENT_TYPES.some((type) => isGatewayEventRouted(routing, "resources", type))
}

const GATEWAY_EVENT_HINTS: Record<
    string,
    { readonly category: MetadataLogsCategory; readonly types: readonly MetadataLogsEventType[] }
> = {
    guildMemberAdd: { category: "membership", types: ["member-add"] },
    guildMemberUpdate: { category: "membership", types: ["member-update"] },
    guildMemberRemove: { category: "membership", types: ["member-remove"] },
    guildRoleCreate: { category: "resources", types: ["role-create"] },
    guildRoleUpdate: { category: "resources", types: ["role-update"] },
    guildRoleDelete: { category: "resources", types: ["role-delete"] },
    guildChannelCreate: { category: "resources", types: ["channel-create"] },
    guildChannelUpdate: { category: "resources", types: ["channel-update"] },
    guildChannelDelete: { category: "resources", types: ["channel-delete"] },
    guildChannelUpdateBulk: { category: "resources", types: ["channel-update"] },
    threadCreate: { category: "resources", types: ["thread-create"] },
    threadUpdate: { category: "resources", types: ["thread-update"] },
    threadDelete: { category: "resources", types: ["thread-delete"] },
    stageInstanceCreate: { category: "resources", types: ["stage-create"] },
    stageInstanceUpdate: { category: "resources", types: ["stage-update"] },
    stageInstanceDelete: { category: "resources", types: ["stage-delete"] },
    guildUpdate: { category: "resources", types: ["server-update"] },
    messageCreate: { category: "messages", types: ["webhook-message-create"] },
    messageUpdate: { category: "messages", types: ["message-update", "webhook-message-update"] },
    messageDelete: { category: "messages", types: ["message-delete", "webhook-message-delete"] },
    messageDeleteBulk: { category: "messages", types: ["message-bulk-delete"] },
}

function canGatewayNameRoute(routing: GatewayRoutingManifest, name: string, payload: unknown): boolean {
    if (!routing.enabled) return false
    if (name === "guildAuditLogEntryCreate") {
        const actionType = (payload as Partial<GuildAuditLogEntryCreate> | null | undefined)?.actionType
        if (typeof actionType === "number") return isGatewayEventRouted(routing, "audit", "audit-entry", actionType)
        return true
    }
    const hint = GATEWAY_EVENT_HINTS[name]
    if (!hint) return true
    return hint.types.some((type) => isGatewayEventRouted(routing, hint.category, type))
}

/**
 * The audit entry of a counter's own rename: NeonFlux made it, under the reason only a counter's rename gives, and the name is the
 * only change. Its other renames, such as the structure editor's, stay logged. The router leaves out the channel event of the rename
 */
function ownCounterEntry(name: string, payload: unknown, botId: string | undefined) {
    if (name !== "guildAuditLogEntryCreate" || !botId) return false
    const entry = payload as GuildAuditLogEntryCreate
    return (
        entry.actionType === 11 &&
        entry.userId === botId &&
        entry.reason === COUNTER_AUDIT_REASON &&
        !!entry.changes?.length &&
        entry.changes.every((change) => change.key === "name")
    )
}

/** The audit entry of a report command NeonFlux deleted. It names the member who reported, so it stays out of logs */
function ownReportEntry(name: string, payload: unknown, botId: string | undefined) {
    if (name !== "guildAuditLogEntryCreate" || !botId) return false
    const entry = payload as GuildAuditLogEntryCreate
    return entry.actionType === 72 && entry.userId === botId && entry.reason === REPORT_AUDIT_REASON
}

/**
 * Webhook messages wait for the server's buckets and the bill guard. Posts also wait for their own switch, which is kept in memory, so
 * while the switch is off a webhook's post costs no backend call and no read. A channel the backend answered excluded is remembered
 * until the next logs change, so a webhook there spends neither a token nor a backend call.
 * Active category and event routes are cached in RAM so unrouted gateway events drop before projection, REST reads or Convex calls
 */
export function createMetadataGatewayAdmission(
    store: MetadataLogsStore,
    serverId: string,
    notify: () => Effect.Effect<void>,
    webhookAdmission: { posts: Effect.Effect<boolean>; edits: Effect.Effect<boolean> } = {
        posts: Effect.succeed(true),
        edits: Effect.succeed(true),
    },
    webhookNames = createWebhookNames(),
) {
    const observation = createMetadataObservationSession()
    const excludedWebhookChannels = new Map<string, true>()
    const voiceStates = new Map<string, TrackedVoiceState & { readonly receipt: number }>()
    // Latest receipt observed per user across voice updates and snapshots so separate event queues never apply stale state
    const voiceReceipts = new Map<string, number>()
    let voiceResetReceipt = 0
    const pruneVoiceBefore = (receipt: number) => {
        for (const [userId, entry] of voiceStates) if (entry.receipt <= receipt) voiceStates.delete(userId)
        for (const [userId, seen] of voiceReceipts) if (seen <= receipt) voiceReceipts.delete(userId)
    }
    const rememberVoiceReceipt = (userId: string, receipt: number) => {
        if (voiceReceipts.size >= 10000 && !voiceReceipts.has(userId)) {
            const oldest = voiceReceipts.keys().next().value
            if (oldest !== undefined) voiceReceipts.delete(oldest)
        }
        voiceReceipts.delete(userId)
        voiceReceipts.set(userId, receipt)
    }
    const stageInstances = new Map<string, { readonly stage: StageInstance; readonly receipt: number }>()
    // Latest receipt observed per stage instance so separate event queues never overwrite newer stage state
    const stageReceipts = new Map<string, number>()
    let stageResetReceipt = 0
    const pruneStagesBefore = (receipt: number) => {
        for (const [stageId, entry] of stageInstances) if (entry.receipt <= receipt) stageInstances.delete(stageId)
        for (const [stageId, seen] of stageReceipts) if (seen <= receipt) stageReceipts.delete(stageId)
    }
    const rememberStageReceipt = (stageId: string, receipt: number) => {
        if (stageReceipts.size >= 1000 && !stageReceipts.has(stageId)) {
            const oldest = stageReceipts.keys().next().value
            if (oldest !== undefined) stageReceipts.delete(oldest)
        }
        stageReceipts.delete(stageId)
        stageReceipts.set(stageId, receipt)
    }
    const rememberStageInstance = (stage: StageInstance, receipt: number) => {
        if (stageInstances.size >= 1000 && !stageInstances.has(stage.id)) {
            const oldest = stageInstances.keys().next().value
            if (oldest !== undefined) stageInstances.delete(oldest)
        }
        stageInstances.delete(stage.id)
        stageInstances.set(stage.id, { stage, receipt })
    }
    // A recheck starts a new generation, so a disabled answer to an admission sent before it cannot pause admission again
    let lastFailureAt = -Infinity,
        failures = 0,
        offUntil = 0,
        messagesOffUntil = 0,
        generation = 0,
        // The client of the last event or read, whose message memory a recheck updates
        known: Client | undefined,
        // When a voice event may ask for the missing routing again, later after each try
        routingAskAt = 0,
        routingTries = 0,
        // What the last answer said of message events and webhook posts. Unknown until one answers, so a webhook's edit or
        // deletion asks once and then costs nothing while message events are not logged
        messagesLogged: boolean | undefined,
        webhookPosts = false,
        routing: GatewayRoutingManifest | undefined,
        lastUnroutedRecheckAt = -Infinity

    // The backend says whether this server's message events reach a log channel and returns the active routing manifest.
    // An answer to a read sent before a later recheck says nothing about the settings the recheck follows, so only the latest read decides
    // Answers whether the read went through
    const readMessages = (client: Client, failed: "forget" | "keep") =>
        Effect.gen(function* () {
            known = client
            const asked = generation
            const result = yield* store
                .work({ serverId, operation: { type: "messages" } })
                .pipe(Effect.catchCause((cause) => (Cause.hasInterrupts(cause) ? Effect.interrupt : Effect.void)))
            if (asked !== generation) return true
            if (result?.type === "messages") {
                messageRevisionsOf(client).keepText(serverId, result.logged)
                messagesLogged = result.logged
                webhookPosts = result.webhookPosts
                if (result.enabled !== undefined && result.activeCategories !== undefined) {
                    const fetchedAt = yield* Clock.currentTimeMillis
                    routing = {
                        enabled: result.enabled,
                        configRevision: result.configRevision ?? 0,
                        activeCategories: new Set(result.activeCategories),
                        enabledEvents: new Set(result.enabledEvents ?? []),
                        disabledEvents: new Set(result.disabledEvents ?? []),
                        fetchedAt,
                    }
                    if (!isVoiceRouted(routing)) {
                        voiceStates.clear()
                        voiceReceipts.clear()
                    }
                    if (!isStageRouted(routing)) {
                        stageInstances.clear()
                        stageReceipts.clear()
                    }
                }
                return true
            }
            if (failed === "forget") messageRevisionsOf(client).keepText(serverId, false)
            return false
        })

    // Voice events are dropped while the routing is unknown, so after a failed first read they ask for it themselves. A server
    // where nobody joins a voice channel asks for nothing
    const readMissingRouting = (client: Client, now: number) =>
        Effect.suspend(() => {
            if (routing || now < routingAskAt) return Effect.void
            routingAskAt = now + READ_AGAIN_MS[Math.min(routingTries++, READ_AGAIN_MS.length - 1)]!
            return Effect.asVoid(readMessages(client, "keep"))
        })

    const refreshIfStale = (client: Client, now: number) =>
        routing && now - routing.fetchedAt > METADATA_ROUTING_TTL_MS
            ? Effect.asVoid(readMessages(client, "keep"))
            : Effect.void

    const handleUnroutedResponse = (client: Client, now: number) => {
        if (now - lastUnroutedRecheckAt < UNROUTED_RECHECK_COOLDOWN_MS) return Effect.void
        lastUnroutedRecheckAt = now
        return Effect.asVoid(readMessages(client, "keep"))
    }

    // previous is what the bot last knew of a changed or deleted resource or message, so a record can name what changed
    const admit = (
        name: string,
        payload: unknown,
        client: Client,
        previous?: MetadataPrevious,
        receipt = Number.POSITIVE_INFINITY,
    ) =>
        Effect.gen(function* () {
            known = client
            const now = yield* Clock.currentTimeMillis
            if (now < offUntil) return
            yield* refreshIfStale(client, now)
            // Layer 2 RAM short-circuit BEFORE any REST calls, projection, or Convex HTTP calls
            if (routing && !canGatewayNameRoute(routing, name, payload)) return
            const asked = generation
            const botId = yield* readAuthenticatedBotId(client).pipe(Effect.catch(() => Effect.succeed(undefined)))
            if (ownCounterEntry(name, payload, botId) || ownReportEntry(name, payload, botId)) return
            const scope = observation(serverId, now)
            // A changed thread's tags show by name when the SDK holds its forum
            const forum =
                name === "threadUpdate" && previous
                    ? yield* client.channels.get(String((payload as { parentId?: unknown }).parentId))
                    : undefined
            const tags =
                forum && "availableTags" in forum && forum.availableTags
                    ? new Map(forum.availableTags.map((tag) => [tag.id, tag.name]))
                    : undefined
            // An audit entry about a webhook shows its name. The read this may cost happens only while logs are not known to be off
            const audit = name === "guildAuditLogEntryCreate" ? (payload as GuildAuditLogEntryCreate) : undefined
            const webhook =
                audit?.targetId && audit.actionType >= 50 && audit.actionType <= 52
                    ? yield* webhookNames.ofAudit(client, audit.targetId, audit)
                    : undefined
            const isStageEvent =
                name === "stageInstanceCreate" || name === "stageInstanceUpdate" || name === "stageInstanceDelete"
            const stagePayload =
                isStageEvent &&
                payload !== null &&
                typeof payload === "object" &&
                !Array.isArray(payload) &&
                (payload as Partial<StageInstance>).guildId === serverId &&
                typeof (payload as Partial<StageInstance>).id === "string"
                    ? (payload as StageInstance)
                    : undefined
            const stageFresh =
                stagePayload !== undefined &&
                receipt >= stageResetReceipt &&
                (!Number.isFinite(receipt) || receipt > (stageReceipts.get(stagePayload.id) ?? 0))
            const effectivePrevious =
                previous ??
                (name === "stageInstanceUpdate" && stageFresh ? stageInstances.get(stagePayload.id)?.stage : undefined)
            const projected = projectMetadataEvent(
                name,
                payload,
                { ...scope, ...(botId ? { botId } : {}) },
                effectivePrevious,
                {
                    ...(tags ? { tags } : {}),
                    webhook,
                },
            )
            if (
                !projected ||
                (routing &&
                    !isGatewayEventRouted(routing, projected.category, projected.type, projected.auditAction)) ||
                (projected.category === "messages" &&
                    (now < messagesOffUntil ||
                        (projected.type.startsWith("webhook-message-") && messagesLogged === false)))
            )
                return
            if (stagePayload && stageFresh) {
                if (Number.isFinite(receipt)) rememberStageReceipt(stagePayload.id, receipt)
                if (name === "stageInstanceDelete") stageInstances.delete(stagePayload.id)
                else rememberStageInstance(stagePayload, receipt)
            }
            const webhookKey = projected.type.startsWith("webhook-message-")
                ? `${projected.type}:${projected.channelId}`
                : undefined
            if (webhookKey) {
                if (excludedWebhookChannels.has(webhookKey)) return
                const allowed = yield* projected.type === "webhook-message-create"
                    ? webhookAdmission.posts
                    : webhookAdmission.edits
                if (!allowed) return
            }
            // Message rules treat a thread as its parent channel too. Only an admissible message event costs a lookup
            const parentChannelId =
                projected.category === "messages" && projected.channelId
                    ? yield* readChannelParent(client, projected.channelId)
                    : undefined
            const event = parentChannelId ? { ...projected, parentChannelId } : projected
            const own = audit !== undefined && botId !== undefined && audit.userId === botId
            const result = yield* store.admit({ serverId, event, ...(own ? { own } : {}) })
            // The process keeps this server's message text only while its message events reach a log channel, which
            // an admitted message event proves. An answer to an admission sent before a later recheck says nothing about
            // the settings the recheck follows, so it leaves the memory to the recheck's read
            const memory = messageRevisionsOf(client)
            if (result.admitted) {
                if (event.category === "messages") {
                    if (asked === generation) {
                        memory.keepText(serverId, true)
                        messagesLogged = true
                    }
                    // The router noted this edit before the answer, so the memory now keeps its text for the next one
                    // while it keeps the server's text
                    if (name === "messageUpdate") memory.created(payload as Message)
                }
                // Another record may already show the change, and then nothing waits to be posted
                if (result.record.delivery?.state !== "cancelled") yield* notify()
            } else if (webhookKey && result.reason === "excluded" && asked === generation) {
                remember(excludedWebhookChannels, webhookKey, true)
            } else if (result.reason === "unrouted" && asked === generation) {
                yield* handleUnroutedResponse(client, now)
            } else if ((result.reason === "disabled" || result.reason === "messages-off") && asked === generation) {
                memory.keepText(serverId, false)
                messagesLogged = false
                if (result.reason === "disabled") {
                    offUntil = now + METADATA_OFF_RECHECK_MS
                    if (routing) routing = { ...routing, enabled: false }
                    voiceStates.clear()
                    stageInstances.clear()
                    stageReceipts.clear()
                } else messagesOffUntil = now + METADATA_OFF_RECHECK_MS
            }
        }).pipe(
            Effect.catchCause((cause) => {
                if (Cause.hasInterrupts(cause)) return Effect.failCause(cause)
                return Effect.gen(function* () {
                    failures++
                    const now = yield* Clock.currentTimeMillis
                    if (now - lastFailureAt < 60000) return
                    lastFailureAt = now
                    const count = failures
                    failures = 0
                    if (routing && !isGatewayEventRouted(routing, "operations", "admission-failure")) return
                    const scope = observation(serverId, now)
                    yield* store
                        .admit({
                            serverId,
                            event: {
                                originServerId: serverId,
                                category: "operations",
                                type: "admission-failure",
                                source: { kind: "observation", sessionId: scope.sessionId, sequence: scope.sequence },
                                observedAt: now,
                                actor: { kind: "unknown" },
                                resourceIds: [],
                                changedFields: [],
                                count,
                                outcome: "failed",
                            },
                        })
                        .pipe(Effect.catch(() => Effect.void))
                })
            }),
        )

    const voiceSnapshot = (snapshot: VoiceStateSnapshot, client: Client, receipt = Number.POSITIVE_INFINITY) =>
        Effect.sync(() => {
            known = client
            if (snapshot.guildId !== serverId) return
            if (receipt < voiceResetReceipt) return
            if (Number.isFinite(receipt)) voiceResetReceipt = receipt
            if (!routing || !isVoiceRouted(routing)) {
                pruneVoiceBefore(receipt)
                return
            }
            pruneVoiceBefore(receipt)
            for (const state of snapshot.voiceStates) {
                if (state.channelId && (voiceReceipts.get(state.userId) ?? 0) <= receipt) {
                    voiceStates.set(state.userId, {
                        channelId: state.channelId,
                        isMuted: state.isMuted,
                        isDeafened: state.isDeafened,
                        receipt,
                    })
                }
            }
        })

    const voiceState = (
        state: VoiceState,
        client: Client,
        receipt = Number.POSITIVE_INFINITY,
        cachedPrevious?: PreviousSnapshots["voiceStateUpdate"],
    ) =>
        Effect.gen(function* () {
            known = client
            if (state.guildId !== serverId) return
            if (receipt < voiceResetReceipt) return
            if (Number.isFinite(receipt) && receipt <= (voiceReceipts.get(state.userId) ?? 0)) return
            const now = yield* Clock.currentTimeMillis
            if (now < offUntil) return
            yield* refreshIfStale(client, now)
            yield* readMissingRouting(client, now)
            // Opt-in voice: zero RAM and zero Convex calls while voice is unrouted
            if (!routing || !isVoiceRouted(routing)) {
                if (voiceStates.size > 0) voiceStates.clear()
                if (voiceReceipts.size > 0) voiceReceipts.clear()
                return
            }
            // Recheck receipt order after the async refresh in case a newer snapshot, outage or update ran first
            if (receipt < voiceResetReceipt) return
            if (Number.isFinite(receipt) && receipt <= (voiceReceipts.get(state.userId) ?? 0)) return
            if (Number.isFinite(receipt)) rememberVoiceReceipt(state.userId, receipt)
            const previous =
                voiceStates.get(state.userId) ??
                (cachedPrevious?.channelId
                    ? {
                          channelId: cachedPrevious.channelId,
                          isMuted: cachedPrevious.isMuted,
                          isDeafened: cachedPrevious.isDeafened,
                      }
                    : undefined)
            if (state.channelId === null) voiceStates.delete(state.userId)
            else
                voiceStates.set(state.userId, {
                    channelId: state.channelId,
                    isMuted: state.isMuted,
                    isDeafened: state.isDeafened,
                    receipt,
                })
            const scope = observation(serverId, now)
            const event = projectVoiceMetadataEvent(previous, state, scope)
            if (!event || !isGatewayEventRouted(routing, "voice", event.type)) return
            const asked = generation
            const result = yield* store.admit({ serverId, event })
            if (result.admitted) yield* notify()
            else if (result.reason === "unrouted" && asked === generation) yield* handleUnroutedResponse(client, now)
            else if (result.reason === "disabled" && asked === generation) {
                offUntil = now + METADATA_OFF_RECHECK_MS
                routing = { ...routing, enabled: false }
                voiceStates.clear()
                voiceReceipts.clear()
                stageInstances.clear()
                stageReceipts.clear()
            }
        }).pipe(Effect.catchCause((cause) => (Cause.hasInterrupts(cause) ? Effect.failCause(cause) : Effect.void)))

    return Object.assign(admit, {
        /** What a webhook posted, when its switch is on. The bucket and the bill guard are asked with the other webhook events */
        webhookPost: (message: Message, client: Client) =>
            Effect.suspend(() =>
                !webhookPosts || messagesLogged === false ? Effect.void : admit("messageCreate", message, client),
            ),
        voiceSnapshot,
        voiceState,
        voiceClear: (receipt = Number.POSITIVE_INFINITY) =>
            Effect.sync(() => {
                if (receipt < voiceResetReceipt) return
                if (Number.isFinite(receipt)) voiceResetReceipt = receipt
                pruneVoiceBefore(receipt)
            }),
        stageClear: (receipt = Number.POSITIVE_INFINITY) =>
            Effect.sync(() => {
                if (receipt < stageResetReceipt) return
                if (Number.isFinite(receipt)) stageResetReceipt = receipt
                pruneStagesBefore(receipt)
            }),
        // At a server's start the first edit already shows its earlier text where message events are logged and caches the routing manifest.
        // A failed read keeps nothing. The first admitted message event starts keeping text, and the next voice event asks again
        start: (client: Client) => Effect.asVoid(readMessages(client, "forget")),
        // A logs change ends the pauses at once and asks the backend again for the updated routing manifest. Text kept
        // before stays unless the answer says they are not. After a failed read the next event asks again
        recheck: () =>
            Effect.suspend(() => {
                offUntil = 0
                messagesOffUntil = 0
                routingAskAt = 0
                routingTries = 0
                generation++
                excludedWebhookChannels.clear()
                if (!known) return Effect.void
                return readMessages(known, "keep").pipe(
                    Effect.map((read) => {
                        if (!read && routing) routing = { ...routing, fetchedAt: -Infinity }
                    }),
                )
            }),
    })
}
