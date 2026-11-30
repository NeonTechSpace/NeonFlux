import {
    MetadataConfigurationOperation,
    metadataTypes,
    sameMetadataLogBinding,
    type MetadataLogsBinding,
    type MetadataLogsContext,
    type MetadataLogsCounters,
    type MetadataLogsDelivery,
    type MetadataLogsEvent,
    type MetadataLogsRecord,
    type MetadataLogsSettings,
} from "@neonflux/contracts/metadata-logs"
import type { Doc } from "./_generated/dataModel.js"
import type { MutationCtx, QueryCtx } from "./_generated/server.js"
import { cleanupAdmin, cleanupAuthority, cleanupAutomation } from "./cleanupStore.ts"
import {
    metadataCategories,
    metadataContext,
    metadataEvent,
    metadataNumber,
    metadataPresentation,
    metadataSourceKey,
    METADATA_CAPACITY,
    METADATA_DAY,
    METADATA_RETENTION,
} from "./metadataLogsDomain.ts"
import { canonicalJson, decode, fail, integer, type AuditActor } from "./validation.ts"
import { auditedChange } from "./auditLog.ts"
import { configurationScopes } from "./configurationScope.ts"
import {
    deleteScopeFieldRevisions,
    recordScopeFieldRevisions,
    sourceFromAuditActor,
} from "./configurationScopeRevisions.ts"
import { wakeMetadataDeliveries } from "./metadataLogsWork.ts"

export type { MetadataConfigurationOperation } from "@neonflux/contracts/metadata-logs"

export type MetadataRead = MutationCtx | QueryCtx
export const readMetadataSettings = (ctx: MetadataRead, serverId: string) =>
    ctx.db
        .query("metadataLogSettings")
        .withIndex("by_server", (q) => q.eq("serverId", serverId))
        .unique()
export const emptyMetadataCategories = () => ({
    membership: 0,
    resources: 0,
    messages: 0,
    audit: 0,
    settings: 0,
    operations: 0,
    security: 0,
})
export const defaultMetadataRoutes = () =>
    metadataCategories.map((category) => ({ category, enabled: false, revision: 1 }))
export async function metadataState(ctx: MutationCtx, serverId: string) {
    const old = await readMetadataSettings(ctx, serverId)
    if (old) return old
    const id = await ctx.db.insert("metadataLogSettings", {
        serverId,
        enabled: false,
        revision: 1,
        configRevision: 0,
        routes: defaultMetadataRoutes(),
        eventRoutes: [],
        allChannels: true,
        messageChannelIds: [],
        excludedChannelIds: [],
        retained: 0,
        nextRecordNo: 1,
        categories: emptyMetadataCategories(),
        queued: 0,
        reserved: 0,
        failed: 0,
        uncertain: 0,
        suppressed: 0,
        operationNextAt: 0,
        receipts: 0,
    })
    return (await ctx.db.get(id))!
}
export function publicMetadataSettings(row: Doc<"metadataLogSettings"> | null): MetadataLogsSettings {
    return {
        enabled: row?.enabled ?? false,
        revision: row?.revision ?? 1,
        configRevision: row?.configRevision ?? 0,
        routes: row?.routes ?? defaultMetadataRoutes(),
        eventRoutes: row?.eventRoutes ?? [],
        // A new server starts with every channel, and an older row without the choice keeps its list
        allChannels: row ? (row.allChannels ?? false) : true,
        webhookPosts: row?.webhookPosts ?? false,
        messageChannelIds: row?.messageChannelIds ?? [],
        excludedChannelIds: row?.excludedChannelIds ?? [],
        retained: row?.retained ?? 0,
        capacity: METADATA_CAPACITY,
        retentionMs: METADATA_RETENTION,
        suppressed: row?.suppressed ?? 0,
    }
}
export function publicMetadataRecord(row: Doc<"metadataLogRecords">): MetadataLogsRecord {
    return {
        recordNo: row.recordNo,
        event: row.event as MetadataLogsEvent,
        admittedAt: row.admittedAt,
        expiresAt: row.expiresAt,
        presentation: row.presentation,
        delivery: row.delivery,
    }
}
export const readMetadataRecord = (ctx: MetadataRead, serverId: string, recordNo: number) =>
    ctx.db
        .query("metadataLogRecords")
        .withIndex("by_number", (q) => q.eq("serverId", serverId).eq("recordNo", recordNo))
        .unique()
export async function metadataRecord(ctx: MetadataRead, serverId: string, recordNo: number) {
    const row = await readMetadataRecord(ctx, serverId, recordNo)
    if (!row) fail(404, "Metadata record not found")
    return row
}
export async function metadataBoundRecord(ctx: MetadataRead, serverId: string, binding: MetadataLogsBinding) {
    const row = await metadataRecord(ctx, serverId, binding.recordNo),
        d = row.delivery
    if (!d || !sameMetadataLogBinding(d, binding)) fail(409, "Metadata delivery binding changed")
    return row as typeof row & { delivery: NonNullable<typeof row.delivery> }
}
export async function metadataAdmin(
    ctx: MetadataRead,
    serverId: string,
    context: MetadataLogsContext,
    critical = false,
) {
    await cleanupAdmin(ctx, serverId, { ...context, channelType: 0 }, critical)
}
export async function metadataAuthority(
    ctx: MetadataRead,
    serverId: string,
    context: MetadataLogsContext,
    channelId: string,
    ownerId: string,
) {
    if (context.channelType === 1) fail(403, "Public metadata destination required")
    await cleanupAuthority(ctx, serverId, { ...context, channelType: context.channelType }, channelId, ownerId)
}
export async function metadataAutomation(
    ctx: MetadataRead,
    serverId: string,
    context: MetadataLogsContext,
    channelId: string,
) {
    if (context.channelType === 1) fail(403, "Public metadata destination required")
    await cleanupAutomation(ctx, serverId, { ...context, channelType: context.channelType }, channelId)
}
const nonNegative = <T extends Record<string, number>>(counts: T) =>
    Object.fromEntries(Object.entries(counts).map(([key, n]) => [key, Math.max(0, n)])) as T
export async function metadataDelivery(
    ctx: MutationCtx,
    row: Doc<"metadataLogRecords">,
    delivery: MetadataLogsDelivery,
    extras: { claimToken?: string | undefined; cleanupAt?: number | undefined } = {},
) {
    // The counters change only with the delivery state, so a delivery that keeps its state leaves the settings row alone
    if (row.delivery?.state !== delivery.state) {
        const state = await metadataState(ctx, row.serverId),
            counts = {
                queued: state.queued,
                reserved: state.reserved,
                failed: state.failed,
                uncertain: state.uncertain,
            }
        if (row.delivery && row.delivery.state in counts) counts[row.delivery.state as keyof typeof counts]--
        if (delivery.state in counts) counts[delivery.state as keyof typeof counts]++
        await ctx.db.patch(state._id, nonNegative(counts))
    }
    const actionable =
        delivery.state === "queued" ||
        delivery.state === "reserved" ||
        (delivery.state === "failed" &&
            delivery.noDispatch === true &&
            delivery.problem === undefined &&
            delivery.generation < 3 &&
            row.expiresAt > Date.now())
    const unresolved =
        (delivery.state === "uncertain" && !delivery.resolution) ||
        (delivery.state === "failed" && !delivery.noDispatch && !delivery.resolution)
    // A record of message text, its earlier text or attachments goes when it expires even while its post is not confirmed, so
    // member text is never kept past the record's 30 days. Other unconfirmed records stay so staff can still check their post
    const details = row.event.details,
        memberText = details?.text !== undefined || details?.before !== undefined || !!details?.attachments?.length
    await ctx.db.patch(row._id, {
        delivery,
        actionable,
        nextCheckAt: delivery.nextCheckAt,
        cleanupAt: actionable || (unresolved && !memberText) ? undefined : row.expiresAt,
        ...extras,
    })
    return publicMetadataRecord((await ctx.db.get(row._id))!)
}
/** Counter decrements of one server, summed so a batch patches each settings row once */
export type MetadataCounterRelease = {
    retained: number
    receipts: number
    categories: Record<string, number>
    deliveries: Record<"queued" | "reserved" | "failed" | "uncertain", number>
}
const noRelease = (): MetadataCounterRelease => ({
    retained: 0,
    receipts: 0,
    categories: {},
    deliveries: { queued: 0, reserved: 0, failed: 0, uncertain: 0 },
})
export function metadataRelease(releases: Map<string, MetadataCounterRelease>, serverId: string) {
    const release = releases.get(serverId) ?? noRelease()
    releases.set(serverId, release)
    return release
}
// Counters are informational. Drift never blocks retention or admission
export async function applyMetadataReleases(ctx: MutationCtx, releases: Map<string, MetadataCounterRelease>) {
    for (const [serverId, r] of releases) {
        const state = await metadataState(ctx, serverId)
        await ctx.db.patch(state._id, {
            retained: Math.max(0, state.retained - r.retained),
            receipts: Math.max(0, state.receipts - r.receipts),
            categories: Object.fromEntries(
                Object.entries(state.categories).map(([category, n]) => [
                    category,
                    Math.max(0, n - (r.categories[category] ?? 0)),
                ]),
            ) as typeof state.categories,
            ...nonNegative({
                queued: state.queued - r.deliveries.queued,
                reserved: state.reserved - r.deliveries.reserved,
                failed: state.failed - r.deliveries.failed,
                uncertain: state.uncertain - r.deliveries.uncertain,
            }),
        })
    }
}
/** Removes a record and its attempts. Without releases its counters change at once, and a batch passes its releases to apply them together */
export async function removeMetadataRecord(
    ctx: MutationCtx,
    row: Doc<"metadataLogRecords">,
    releases?: Map<string, MetadataCounterRelease>,
) {
    const own = releases ?? new Map<string, MetadataCounterRelease>(),
        release = metadataRelease(own, row.serverId),
        category = row.event.category
    release.retained++
    release.categories[category] = (release.categories[category] ?? 0) + 1
    if (row.delivery && row.delivery.state in release.deliveries)
        release.deliveries[row.delivery.state as keyof MetadataCounterRelease["deliveries"]]++
    if (!releases) await applyMetadataReleases(ctx, own)
    const attempts = await ctx.db
        .query("metadataLogAttempts")
        .withIndex("by_binding", (q) => q.eq("serverId", row.serverId).eq("recordNo", row.recordNo))
        .take(3)
    for (const attempt of attempts) await ctx.db.delete(attempt._id)
    const authors = await ctx.db
        .query("metadataLogAuthors")
        .withIndex("by_record", (q) => q.eq("serverId", row.serverId).eq("recordNo", row.recordNo))
        .take(20)
    for (const author of authors) await ctx.db.delete(author._id)
    await ctx.db.delete(row._id)
}
/** Removes a member from the bulk deletion record that counts them, which keeps the other authors. The post already in the
 * log channel stays, as with other messages NeonFlux sent. A post being sent keeps the record until it finishes */
export async function removeMetadataAuthor(ctx: MutationCtx, link: Doc<"metadataLogAuthors">) {
    const row = await ctx.db
        .query("metadataLogRecords")
        .withIndex("by_number", (q) => q.eq("serverId", link.serverId).eq("recordNo", link.recordNo))
        .unique()
    if (row?.delivery?.state === "reserved") return false
    if (row) {
        const { authors, ...details } = row.event.details ?? {}
        const rest = (authors ?? []).filter((author) => author.userId !== link.userId)
        const event = {
            ...row.event,
            details: rest.length ? { ...details, authors: rest } : undefined,
        } as MetadataLogsEvent
        if (!event.details) delete (event as { details?: unknown }).details
        await ctx.db.patch(row._id, { event, presentation: metadataPresentation(row.recordNo, event, row.serverId) })
    }
    await ctx.db.delete(link._id)
    return true
}
/** The member a record is about, whom member data rights find it by. An audit entry counts for the member it targets,
 * such as a kick, a ban or a nickname or role change, and never for whoever made the change, as with moderation cases.
 * Security alert records, such as a possible impersonation, are security records and stay out like the watchlist */
const recordMember = (event: MetadataLogsEvent) =>
    event.category === "messages"
        ? event.details?.authorId
        : event.category === "membership" ||
            (event.category === "audit" && event.auditAction! >= 20 && event.auditAction! <= 27)
          ? event.resourceIds[0]
          : undefined
/** Whether some channel's message events go to a log channel, by the module's channel choice and its message routes. What webhooks post counts only while its switch is on */
export const metadataMessagesRouted = (state: {
    allChannels?: boolean
    webhookPosts?: boolean
    messageChannelIds: readonly string[]
    routes: readonly { category: string; enabled: boolean }[]
    eventRoutes: readonly { eventType: string; enabled: boolean }[]
}) =>
    (state.allChannels || state.messageChannelIds.length > 0) &&
    // Each message event follows its own override, or the messages category without one
    metadataTypes.messages.some(
        (type) =>
            (type !== "webhook-message-create" || state.webhookPosts) &&
            (state.eventRoutes.find((r) => r.eventType === type) ?? state.routes.find((r) => r.category === "messages"))
                ?.enabled,
    )
export async function admitMetadata(
    ctx: MutationCtx,
    serverId: string,
    event: MetadataLogsEvent,
    forceEnabled = false,
): Promise<import("@neonflux/contracts/metadata-logs").MetadataLogsAdmitResult> {
    const old = await ctx.db
        .query("metadataLogRecords")
        .withIndex("by_source", (q) => q.eq("serverId", serverId).eq("sourceKey", metadataSourceKey(event)))
        .unique()
    if (old) return { admitted: false, duplicate: true, reason: "duplicate" }
    let state = await metadataState(ctx, serverId)
    const now = Date.now()
    if (!state.enabled && !forceEnabled) return { admitted: false, duplicate: false, reason: "disabled" }
    const eventRoute =
            (event.auditAction === undefined
                ? undefined
                : state.eventRoutes.find((r) => r.eventType === `audit-entry:${event.auditAction}`)) ??
            state.eventRoutes.find((r) => r.eventType === event.type),
        route = eventRoute ?? state.routes.find((r) => r.category === event.category)!
    // No channel logs messages, or no message event goes to a log channel, so the bot can stop asking for a while.
    // Message records hold member text, which is kept only when it is posted
    if (event.category === "messages" && !metadataMessagesRouted(state))
        return { admitted: false, duplicate: false, reason: "messages-off" }
    // A webhook post that the bot sent before its switch turned off
    if (event.type === "webhook-message-create" && !state.webhookPosts)
        return { admitted: false, duplicate: false, reason: "excluded" }
    if (event.category === "messages" && event.channelId) {
        // A message in a thread counts as in its parent channel too, so a ticket's or log destination's threads stay private
        const channels = event.parentChannelId ? [event.channelId, event.parentChannelId] : [event.channelId]
        const moderation = await ctx.db
            .query("moderationSettings")
            .withIndex("by_server", (q) => q.eq("serverId", serverId))
            .unique()
        let ticket = false,
            retainedDestination = false
        for (const channelId of channels) {
            ticket ||= !!(await ctx.db
                .query("tickets")
                .withIndex("by_channel", (q) => q.eq("serverId", serverId).eq("channelId", channelId))
                .first())
            retainedDestination ||= !!(await ctx.db
                .query("metadataLogRecords")
                .withIndex("by_destination", (q) => q.eq("serverId", serverId).eq("delivery.channelId", channelId))
                .first())
        }
        const listed = (list: readonly (string | null | undefined)[]) => channels.some((id) => list.includes(id))
        if (
            listed(state.excludedChannelIds) ||
            listed([...state.routes, ...state.eventRoutes].map((r) => r.channelId)) ||
            retainedDestination ||
            listed([moderation?.config.logChannelId]) ||
            ticket ||
            (!state.allChannels && !listed(state.messageChannelIds)) ||
            !route.enabled ||
            event.authorBot === true ||
            event.privateChannel !== false
        ) {
            await ctx.db.patch(state._id, { suppressed: state.suppressed + 1 })
            return { admitted: false, duplicate: false, reason: "excluded" }
        }
    }
    if (event.category === "operations" && state.operationNextAt > now) {
        await ctx.db.patch(state._id, { suppressed: state.suppressed + 1 })
        return { admitted: false, duplicate: false, reason: "rate-limited" }
    }
    // Storage stays bounded by evicting the oldest record, never by refusing new events
    if (state.retained >= METADATA_CAPACITY) {
        const oldest = await ctx.db
            .query("metadataLogRecords")
            .withIndex("by_number", (q) => q.eq("serverId", serverId))
            .first()
        if (oldest) await removeMetadataRecord(ctx, oldest)
        state = (await ctx.db.get(state._id))!
    }
    const recordNo = state.nextRecordNo
    if (!Number.isSafeInteger(recordNo + 1)) fail(503, "Metadata sequence exhausted")
    const delivery: MetadataLogsDelivery | null =
        route.enabled && route.channelId && route.ownerId
            ? {
                  recordNo,
                  routeRevision: route.revision,
                  moduleRevision: state.revision,
                  generation: 1,
                  channelId: route.channelId,
                  ownerId: route.ownerId,
                  ...(eventRoute ? { routeEventType: eventRoute.eventType } : {}),
                  state: "queued",
                  nextCheckAt: now,
              }
            : null
    const member = recordMember(event)
    const id = await ctx.db.insert("metadataLogRecords", {
        serverId,
        recordNo,
        sourceKey: metadataSourceKey(event),
        event,
        ...(member ? { authorId: member } : {}),
        admittedAt: now,
        expiresAt: now + METADATA_RETENTION,
        presentation: metadataPresentation(recordNo, event, serverId),
        ...(delivery ? {} : { cleanupAt: now + METADATA_RETENTION }),
        delivery,
        actionable: delivery !== null,
        nextCheckAt: now,
    })
    for (const author of event.details?.authors ?? [])
        await ctx.db.insert("metadataLogAuthors", { serverId, recordNo, userId: author.userId, count: author.count })
    await ctx.db.patch(state._id, {
        retained: state.retained + 1,
        nextRecordNo: recordNo + 1,
        categories: { ...state.categories, [event.category]: state.categories[event.category] + 1 },
        queued: state.queued + (delivery ? 1 : 0),
        ...(event.category === "operations" ? { operationNextAt: now + 60000 } : {}),
    })
    return { admitted: true, duplicate: false, record: publicMetadataRecord((await ctx.db.get(id))!) }
}
// Reads the settings rows' counts instead of counting tickets and cases
export async function metadataCounters(ctx: MetadataRead, serverId: string): Promise<MetadataLogsCounters> {
    const [state, tickets, moderation] = await Promise.all([
        readMetadataSettings(ctx, serverId),
        ctx.db
            .query("ticketSettings")
            .withIndex("by_server", (q) => q.eq("serverId", serverId))
            .unique(),
        ctx.db
            .query("moderationSettings")
            .withIndex("by_server", (q) => q.eq("serverId", serverId))
            .unique(),
    ])
    const activeTicketSlots = tickets?.activeTickets ?? 0
    const retainedModerationCases = moderation
        ? Math.max(0, moderation.nextCaseNo - 1 - (moderation.casesRemoved ?? 0))
        : 0
    return {
        activeTicketSlots,
        retainedModerationCases,
        retainedMetadataRecords: state?.retained ?? 0,
        categories: state?.categories ?? emptyMetadataCategories(),
        queued: state?.queued ?? 0,
        reserved: state?.reserved ?? 0,
        failed: state?.failed ?? 0,
        uncertain: state?.uncertain ?? 0,
        suppressed: state?.suppressed ?? 0,
        definitions: {
            tickets: "Active slots including reserved and recovery work",
            moderation: "Retained manual, event and critical cases",
            metadata: "Retained admitted records, not unique causal actions",
            deliveries: "Current delivery states, independent of event admission",
        },
    }
}
export const metadataOperationKey = (operation: unknown) =>
    JSON.stringify(operation, (key, value) => (key === "recipientOwner" ? undefined : value))
export async function metadataReceipt(
    ctx: MutationCtx,
    identity: { serverId: string; messageId: string; createdAt: number },
    actorId: string,
    operation: unknown,
) {
    const state = await metadataState(ctx, identity.serverId),
        old = await ctx.db
            .query("metadataLogReceipts")
            .withIndex("by_source", (q) => q.eq("serverId", identity.serverId).eq("messageId", identity.messageId))
            .unique(),
        operationKey = metadataOperationKey(operation)
    if (old) {
        if (old.actorId !== actorId || old.operationKey !== operationKey) fail(409, "Metadata source receipt changed")
        return false
    }
    if (
        state.acceptedCreatedAt !== undefined &&
        (identity.createdAt < state.acceptedCreatedAt || BigInt(identity.messageId) <= BigInt(state.acceptedMessageId!))
    )
        fail(409, "Stale metadata source")
    if (state.receipts >= 1000) fail(429, "Metadata configuration receipt capacity reached")
    await ctx.db.insert("metadataLogReceipts", {
        serverId: identity.serverId,
        messageId: identity.messageId,
        actorId,
        operationKey,
        expiresAt: Date.now() + METADATA_DAY,
    })
    await ctx.db.patch(state._id, {
        receipts: state.receipts + 1,
        acceptedCreatedAt: identity.createdAt,
        acceptedMessageId: identity.messageId,
    })
    return true
}
export async function metadataSettingsEvent(
    ctx: MutationCtx,
    identity: { serverId: string; messageId: string },
    actorId: string | null,
    scope: "moderation" | "metadata" | "security",
    changedFields: string[],
    forceEnabled = false,
) {
    const event: MetadataLogsEvent = {
        category: "settings",
        type: "settings-change",
        source: { kind: "settings", messageId: identity.messageId, scope },
        observedAt: Date.now(),
        actor: actorId ? { kind: "configuration", userId: actorId } : { kind: "unknown" },
        resourceIds: [],
        changedFields,
        count: 1,
        outcome: "accepted",
    }
    return admitMetadata(ctx, identity.serverId, metadataEvent(event, true), forceEnabled)
}
export async function metadataCoreReceipt(
    ctx: MutationCtx,
    identity: { serverId: string; messageId: string; createdAt: number },
    actorId: string,
    patch: unknown,
    duplicate: boolean,
) {
    const key = `moderation:${identity.messageId}`,
        operationKey = metadataOperationKey(patch)
    const existing = await ctx.db
        .query("metadataLogReceipts")
        .withIndex("by_source", (q) => q.eq("serverId", identity.serverId).eq("messageId", key))
        .unique()
    if (existing) {
        if (existing.actorId !== actorId || existing.operationKey !== operationKey)
            fail(409, "Core settings source receipt changed")
        return false
    }
    const fence = await ctx.db
        .query("metadataLogCoreFences")
        .withIndex("by_scope", (q) => q.eq("serverId", identity.serverId).eq("scope", "moderation"))
        .unique()
    if (fence && (identity.createdAt < fence.createdAt || BigInt(identity.messageId) <= BigInt(fence.messageId)))
        fail(409, "Stale core settings source")
    if (duplicate) fail(409, "Core settings source has no matching accepted operation")
    const state = await metadataState(ctx, identity.serverId)
    if (state.receipts >= 1000) fail(429, "Core settings receipt capacity reached")
    await ctx.db.insert("metadataLogReceipts", {
        serverId: identity.serverId,
        messageId: key,
        actorId,
        operationKey,
        expiresAt: Date.now() + METADATA_DAY,
    })
    await ctx.db.patch(state._id, { receipts: state.receipts + 1 })
    const values = {
        serverId: identity.serverId,
        scope: "moderation" as const,
        createdAt: identity.createdAt,
        messageId: identity.messageId,
        actorId,
        operationKey,
    }
    if (fence) await ctx.db.patch(fence._id, values)
    else await ctx.db.insert("metadataLogCoreFences", values)
    return true
}
export const metadataCanonicalPayload = (row: Doc<"metadataLogRecords">) => ({
    content: "" as const,
    embed: row.presentation.embed,
})

/** The same finite settings operations serve chat and session-bound dashboard jobs */
export const metadataConfigurationOperation = (value: unknown): MetadataConfigurationOperation =>
    decode(MetadataConfigurationOperation, value)

export function metadataConfigurationCritical(op: MetadataConfigurationOperation) {
    return (
        op.type === "clear" ||
        op.type === "event-clear" ||
        ((op.type === "module" || op.type === "route" || op.type === "event-route" || op.type === "webhook-posts") &&
            !op.enabled)
    )
}

/** Chat and the website both change logging here, which records each change in the audit log */
export function applyMetadataConfiguration(
    ctx: MutationCtx,
    serverId: string,
    actor: AuditActor,
    operation: unknown,
    recipientOwner?: unknown,
) {
    return auditedChange(
        ctx,
        serverId,
        actor,
        "logs",
        operation,
        async () => publicMetadataSettings(await readMetadataSettings(ctx, serverId)),
        async () => {
            const result = await applyMetadata(ctx, serverId, operation, recipientOwner)
            const op = metadataConfigurationOperation(operation)
            if (op.type === "event-clear") {
                await deleteScopeFieldRevisions(ctx, serverId, "metadata", `event-route:${op.eventType}`)
            } else {
                const scopes = configurationScopes("metadata", op)
                const keys =
                    op.type === "channels"
                        ? ["allChannels", "messageChannelIds", "excludedChannelIds"]
                        : op.type === "route" || op.type === "clear"
                          ? ["enabled", "channelId", "ownerId"]
                          : op.type === "event-route"
                            ? ["mode", "channelId", "ownerId"]
                            : result.changedFields
                const fieldActor = {
                    actorId: actor.userId,
                    ...(actor.name ? { actorName: actor.name } : {}),
                    source: sourceFromAuditActor(actor),
                    at: Date.now(),
                }
                for (const scopeKey of scopes) {
                    await recordScopeFieldRevisions(
                        ctx,
                        serverId,
                        "metadata",
                        scopeKey,
                        result.settings.configRevision,
                        keys,
                        fieldActor,
                    )
                }
            }
            return result
        },
    )
}
/** Caller authorization is separate from the genuine native authority of a route owner */
async function applyMetadata(ctx: MutationCtx, serverId: string, operation: unknown, recipientOwner?: unknown) {
    const op = metadataConfigurationOperation(operation),
        state = await metadataState(ctx, serverId),
        configRevision = integer(state.configRevision + 1, 1, Number.MAX_SAFE_INTEGER)
    const changedFields: string[] = []
    if (op.type === "module" || op.type === "channels" || op.type === "webhook-posts") {
        if (state.revision !== op.expectedRevision) fail(409, "Metadata module revision changed")
        const revision = metadataNumber(state.revision + 1)
        if (op.type === "module") {
            await ctx.db.patch(state._id, { enabled: op.enabled, revision, configRevision })
            changedFields.push("enabled")
        } else if (op.type === "webhook-posts") {
            await ctx.db.patch(state._id, { webhookPosts: op.enabled, revision, configRevision })
            changedFields.push("webhookPosts")
        } else {
            await ctx.db.patch(state._id, {
                allChannels: op.allChannels ?? false,
                messageChannelIds: op.messageChannelIds,
                excludedChannelIds: op.excludedChannelIds,
                revision,
                configRevision,
            })
            changedFields.push("messageChannelIds", "excludedChannelIds")
        }
    } else if (op.type === "route" || op.type === "clear") {
        const routes = state.routes,
            route = routes.find((r) => r.category === op.category)!
        if (route.revision !== op.expectedRevision) fail(409, "Metadata route revision changed")
        let next: typeof route
        if (op.type === "clear")
            next = { category: op.category, enabled: false, revision: metadataNumber(route.revision + 1) }
        else {
            const recipient = metadataContext(recipientOwner)
            if (!op.enabled && route.channelId === op.channelId && route.ownerId === op.ownerId) {
                await metadataAdmin(ctx, serverId, recipient, true)
                if (recipient.actor.userId !== op.ownerId || recipient.channelId !== op.channelId)
                    fail(403, "Metadata recipient owner mismatch")
            } else await metadataAuthority(ctx, serverId, recipient, op.channelId, op.ownerId)
            next = {
                category: op.category,
                enabled: op.enabled,
                revision: metadataNumber(route.revision + 1),
                channelId: op.channelId,
                ownerId: op.ownerId,
            }
        }
        await ctx.db.patch(state._id, {
            routes: routes.map((r) => (r.category === op.category ? next : r)),
            configRevision,
        })
        changedFields.push("route")
    } else {
        // The shared revision fences removal and recreation without an ABA window
        if (state.configRevision !== op.expectedRevision) fail(409, "Metadata configuration revision changed")
        const routes = state.eventRoutes
        if (op.type === "event-clear")
            await ctx.db.patch(state._id, {
                eventRoutes: routes.filter((r) => r.eventType !== op.eventType),
                configRevision,
            })
        else {
            if (op.enabled)
                await metadataAuthority(ctx, serverId, metadataContext(recipientOwner), op.channelId!, op.ownerId!)
            else if (recipientOwner !== undefined) fail(400, "Disabled event route has no destination")
            const next = {
                eventType: op.eventType,
                enabled: op.enabled,
                revision: configRevision,
                ...(op.enabled ? { channelId: op.channelId!, ownerId: op.ownerId! } : {}),
            }
            await ctx.db.patch(state._id, {
                eventRoutes: [...routes.filter((r) => r.eventType !== op.eventType), next],
                configRevision,
            })
        }
        changedFields.push("route")
    }
    // Turning logging or a route on makes the posts that waited while it was off due again
    if ((op.type === "module" || op.type === "route" || op.type === "event-route") && op.enabled)
        await wakeMetadataDeliveries(ctx, serverId)
    return {
        settings: publicMetadataSettings((await ctx.db.get(state._id))!),
        changedFields,
        previouslyEnabled: state.enabled,
    }
}

/**
 * Replaces the logging switch, the routes, the event routes, the every-channel choice and the channel lists, as a backup restore does. A route that changes takes its
 * next revision, and turning logging or a route on wakes the posts that waited while it was off. The caller has checked who may receive the
 * logs of a route that turns on
 */
export async function replaceMetadataConfiguration(
    ctx: MutationCtx,
    serverId: string,
    next: Pick<
        Doc<"metadataLogSettings">,
        "enabled" | "allChannels" | "webhookPosts" | "messageChannelIds" | "excludedChannelIds"
    > & {
        routes: Omit<Doc<"metadataLogSettings">["routes"][number], "revision">[]
        eventRoutes: Omit<Doc<"metadataLogSettings">["eventRoutes"][number], "revision">[]
    },
) {
    const state = await metadataState(ctx, serverId),
        configRevision = integer(state.configRevision + 1, 1, Number.MAX_SAFE_INTEGER)
    const unchanged = (old: { revision: number }, want: object) => {
        const { revision: _revision, ...rest } = old
        return canonicalJson(rest) === canonicalJson(want)
    }
    const routes = state.routes.map((old) => {
        const want = next.routes.find((route) => route.category === old.category)
        return !want || unchanged(old, want) ? old : { ...want, revision: metadataNumber(old.revision + 1) }
    })
    const eventRoutes = next.eventRoutes.map((want) => {
        const old = state.eventRoutes.find((route) => route.eventType === want.eventType)
        return old && unchanged(old, want) ? old : { ...want, revision: configRevision }
    })
    // A backup made before the every-channel choice existed lists its channels
    const channelsChanged =
        canonicalJson([
            state.allChannels ?? false,
            state.webhookPosts ?? false,
            state.messageChannelIds,
            state.excludedChannelIds,
        ]) !==
        canonicalJson([
            next.allChannels ?? false,
            next.webhookPosts ?? false,
            next.messageChannelIds,
            next.excludedChannelIds,
        ])
    await ctx.db.patch(state._id, {
        enabled: next.enabled,
        revision:
            next.enabled !== state.enabled || channelsChanged ? metadataNumber(state.revision + 1) : state.revision,
        configRevision,
        routes,
        eventRoutes,
        // An archive from before the every-channel choice leaves the row without it, which reads as listed mode
        allChannels: next.allChannels,
        // An archive from before the webhook posts switch leaves it off
        webhookPosts: next.webhookPosts,
        messageChannelIds: next.messageChannelIds,
        excludedChannelIds: next.excludedChannelIds,
    })
    const turnsOn = (before: { enabled: boolean }[], after: { enabled: boolean }[]) =>
        after.some((route, i) => route.enabled && !before[i]?.enabled)
    if (
        (next.enabled && !state.enabled) ||
        turnsOn(state.routes, routes) ||
        eventRoutes.some(
            (route) =>
                route.enabled && !state.eventRoutes.some((old) => old.eventType === route.eventType && old.enabled),
        )
    )
        await wakeMetadataDeliveries(ctx, serverId)
}
