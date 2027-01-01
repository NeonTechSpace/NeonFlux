import {
    MetadataConfigurationOperation,
    auditActionCategory,
    metadataGroupCategories,
    metadataJoinMentions,
    metadataTypes,
    sameMetadataLogBinding,
    type MetadataLogsBinding,
    type MetadataLogsCategory,
    type MetadataLogsContext,
    type MetadataLogsCounters,
    type MetadataLogsDelivery,
    type MetadataLogsEvent,
    type MetadataLogsEventRoute,
    type MetadataLogsEventSelector,
    type MetadataLogsRecord,
    type MetadataLogsRoute,
    type MetadataLogsSettings,
} from "@neonflux/contracts/metadata-logs"
import type { Doc } from "./_generated/dataModel.js"
import type { MutationCtx, QueryCtx } from "./_generated/server.js"
import { cleanupAdmin, cleanupAuthority, cleanupAutomation } from "./cleanupStore.ts"
import {
    metadataAbout,
    metadataAwaitsAudit,
    metadataContext,
    metadataCovers,
    metadataNumber,
    metadataPresentation,
    metadataSourceKey,
    METADATA_AUDIT_WAIT_MS,
    METADATA_CAPACITY,
    METADATA_DAY,
    METADATA_RETENTION,
    METADATA_SAME_CHANGE_MS,
} from "./metadataLogsDomain.ts"
import { canonicalJson, decode, fail, integer, type AuditActor } from "./validation.ts"
import { auditedChange, type RecordAuditOptions } from "./auditLog.ts"
import { configurationScopes } from "./configurationScope.ts"
import {
    deleteScopeFieldRevisions,
    recordScopeFieldRevisions,
    sourceFromAuditActor,
} from "./configurationScopeRevisions.ts"
import { defaultSettings as defaultModerationSettings } from "./moderationDomain.ts"
import { wakeMetadataDeliveries } from "./metadataLogsWork.ts"

export type { MetadataConfigurationOperation } from "@neonflux/contracts/metadata-logs"

export type MetadataFallbackDestination = {
    channelId: string
    ownerId: string
    routeRevision: number
}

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
    moderation: 0,
    voice: 0,
})
export function normalizeMetadataCategories(
    counts?: Partial<Record<MetadataLogsCategory, number>> | null,
): MetadataLogsCounters["categories"] {
    return {
        membership: counts?.membership ?? 0,
        resources: counts?.resources ?? 0,
        messages: counts?.messages ?? 0,
        audit: counts?.audit ?? 0,
        settings: counts?.settings ?? 0,
        operations: counts?.operations ?? 0,
        security: counts?.security ?? 0,
        moderation: counts?.moderation ?? 0,
        voice: counts?.voice ?? 0,
    }
}
export const defaultMetadataRoutes = (): MetadataLogsRoute[] =>
    metadataGroupCategories.map((category) => ({ category, enabled: false, revision: 1 }))

/**
 * Normalizes stored routes into the 8 grouped categories. If a legacy row or backup archive has an enabled "audit"
 * route without an explicit "audit-entry" override, synthesizes an "audit-entry" catchall override losslessly
 */
export function normalizeMetadataRoutes(
    rawRoutes: readonly MetadataLogsRoute[] | undefined,
    rawEventRoutes: readonly MetadataLogsEventRoute[] | undefined,
): { routes: MetadataLogsRoute[]; eventRoutes: MetadataLogsEventRoute[] } {
    const byCategory = new Map((rawRoutes ?? []).map((route) => [route.category, route]))
    const routes: MetadataLogsRoute[] = metadataGroupCategories.map(
        (category) => byCategory.get(category) ?? { category, enabled: false, revision: 1 },
    )
    const eventRoutes: MetadataLogsEventRoute[] = [...(rawEventRoutes ?? [])]
    const legacyAudit = byCategory.get("audit")
    if (
        legacyAudit?.enabled &&
        legacyAudit.channelId &&
        legacyAudit.ownerId &&
        !eventRoutes.some((route) => route.eventType === "audit-entry")
    ) {
        eventRoutes.push({
            eventType: "audit-entry",
            revision: legacyAudit.revision,
            enabled: true,
            channelId: legacyAudit.channelId,
            ownerId: legacyAudit.ownerId,
        })
    }
    return { routes, eventRoutes }
}

/**
 * Resolves the effective route for an event using 4-step precedence:
 * 1. Specific override (audit-entry:<N>)
 * 2. Event override (event.type, including audit-entry catchall and synthesized legacy audit)
 * 3. Natural grouped category (auditActionCategory for audit entries, event.category otherwise)
 */
export function resolveMetadataRoute(
    settings: Pick<MetadataLogsSettings, "routes" | "eventRoutes">,
    event: Pick<MetadataLogsEvent, "category" | "type" | "auditAction">,
): { route: MetadataLogsRoute | MetadataLogsEventRoute | undefined; routeEventType?: MetadataLogsEventSelector } {
    const specific =
        event.auditAction === undefined
            ? undefined
            : settings.eventRoutes.find((r) => r.eventType === `audit-entry:${event.auditAction}`)
    if (specific) return { route: specific, routeEventType: specific.eventType }
    const typed = settings.eventRoutes.find((r) => r.eventType === event.type)
    if (typed) return { route: typed, routeEventType: typed.eventType }
    const groupCategory =
        event.category === "audit" && event.auditAction !== undefined
            ? auditActionCategory(event.auditAction)
            : event.category
    const route = settings.routes.find((r) => r.category === groupCategory)
    return { route }
}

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
/** The channels the security events reach, which alerts are among */
export function securityLogChannels(logs: MetadataLogsSettings | null): string[] {
    if (!logs?.enabled) return []
    const types: readonly string[] = metadataTypes.security
    const channels = [
        ...logs.routes.filter((route) => route.category === "security"),
        ...logs.eventRoutes.filter((route) => types.includes(route.eventType)),
    ].flatMap((route) => (route.enabled && route.channelId ? [route.channelId] : []))
    return [...new Set(channels)]
}
export function publicMetadataSettings(row: Doc<"metadataLogSettings"> | null): MetadataLogsSettings {
    const { routes, eventRoutes } = normalizeMetadataRoutes(row?.routes, row?.eventRoutes)
    return {
        enabled: row?.enabled ?? false,
        revision: row?.revision ?? 1,
        configRevision: row?.configRevision ?? 0,
        routes,
        eventRoutes,
        // A new server starts with every channel, and an older row without the choice keeps its list
        allChannels: row ? (row.allChannels ?? false) : true,
        webhookPosts: row?.webhookPosts ?? false,
        ...(row?.joinPings ? { joinPings: row.joinPings } : {}),
        messageChannelIds: row?.messageChannelIds ?? [],
        excludedChannelIds: row?.excludedChannelIds ?? [],
        retained: row?.retained ?? 0,
        capacity: METADATA_CAPACITY,
        retentionMs: METADATA_RETENTION,
        suppressed: row?.suppressed ?? 0,
    }
}

/** Whether a given category (or specific eventType override) currently routes to an active channel */
export async function isMetadataRouteActive(
    ctx: MetadataRead,
    serverId: string,
    category: MetadataLogsCategory,
    eventType?: MetadataLogsEventSelector,
): Promise<boolean> {
    const row = await readMetadataSettings(ctx, serverId)
    if (!row?.enabled) return false
    const settings = publicMetadataSettings(row)
    if (eventType) {
        const override = settings.eventRoutes.find((r) => r.eventType === eventType)
        if (override) return Boolean(override.enabled && override.channelId && override.ownerId)
    }
    const route = settings.routes.find((r) => r.category === category)
    return Boolean(route?.enabled && route.channelId && route.ownerId)
}

/**
 * Resolves where moderation cases should be delivered:
 * - "bus" when metadata logs are enabled and the Moderation route (or mod-case override) is active
 * - "legacy" fallback when moderationSettings.config.logChannelId is set and mod-case was not explicitly disabled
 * - null when unrouted or explicitly disabled
 */
export async function resolveModerationLogChannel(
    ctx: MetadataRead,
    serverId: string,
): Promise<
    | {
          mode: "bus"
          channelId: string
          ownerId: string
          routeRevision: number
          routeEventType?: MetadataLogsEventSelector
      }
    | { mode: "legacy"; channelId: string }
    | null
> {
    const [metaRow, modRow] = await Promise.all([
        readMetadataSettings(ctx, serverId),
        ctx.db
            .query("moderationSettings")
            .withIndex("by_server", (q) => q.eq("serverId", serverId))
            .unique(),
    ])
    if (metaRow?.enabled) {
        const settings = publicMetadataSettings(metaRow)
        const eventRoute = settings.eventRoutes.find((r) => r.eventType === "mod-case")
        if (eventRoute) {
            if (eventRoute.enabled && eventRoute.channelId && eventRoute.ownerId) {
                return {
                    mode: "bus",
                    channelId: eventRoute.channelId,
                    ownerId: eventRoute.ownerId,
                    routeRevision: eventRoute.revision,
                    routeEventType: "mod-case",
                }
            }
            return null
        }
        const modRoute = settings.routes.find((r) => r.category === "moderation")
        if (modRoute?.enabled && modRoute.channelId && modRoute.ownerId) {
            return {
                mode: "bus",
                channelId: modRoute.channelId,
                ownerId: modRoute.ownerId,
                routeRevision: modRoute.revision,
            }
        }
    }
    const legacy = modRow?.config.logChannelId ?? null
    return legacy ? { mode: "legacy", channelId: legacy } : null
}

async function syncModerationLogChannel(ctx: MutationCtx, serverId: string, channelId: string | null) {
    const modRow = await ctx.db
        .query("moderationSettings")
        .withIndex("by_server", (q) => q.eq("serverId", serverId))
        .unique()
    if (modRow) {
        if (modRow.config.logChannelId !== channelId) {
            await ctx.db.patch(modRow._id, { config: { ...modRow.config, logChannelId: channelId } })
        }
    } else if (channelId !== null) {
        await ctx.db.insert("moderationSettings", {
            serverId,
            config: { ...defaultModerationSettings(), logChannelId: channelId },
            nextCaseNo: 1,
            nextAppealNo: 1,
        })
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
        const baseCategories = normalizeMetadataCategories(state.categories)
        await ctx.db.patch(state._id, {
            retained: Math.max(0, state.retained - r.retained),
            receipts: Math.max(0, state.receipts - r.receipts),
            categories: Object.fromEntries(
                Object.entries(baseCategories).map(([category, n]) => [
                    category,
                    Math.max(0, n - (r.categories[category] ?? 0)),
                ]),
            ) as MetadataLogsCounters["categories"],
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
        const presentation = metadataPresentation(row.recordNo, event, row.serverId),
            // The stored posts show what the record shows, so they leave the member out too
            shown = <D extends NonNullable<typeof row.delivery>>(delivery: D): D =>
                delivery.grant ? { ...delivery, grant: { ...delivery.grant, embed: presentation.embed } } : delivery
        await ctx.db.patch(row._id, {
            event,
            presentation,
            ...(row.delivery ? { delivery: shown(row.delivery) } : {}),
        })
        const attempts = await ctx.db
            .query("metadataLogAttempts")
            .withIndex("by_binding", (q) => q.eq("serverId", row.serverId).eq("recordNo", row.recordNo))
            .take(3)
        for (const attempt of attempts) await ctx.db.patch(attempt._id, { delivery: shown(attempt.delivery) })
    }
    await ctx.db.delete(link._id)
    return true
}
/** The member a record is about, whom member data rights find it by. An audit entry counts for the member it targets,
 * such as a kick, a ban or a nickname or role change, and never for whoever made the change, as with moderation cases.
 * Voice activity records count for the member. Security alerts and moderation records stay out of member-driven deletion */
const recordMember = (event: MetadataLogsEvent) =>
    event.category === "messages"
        ? event.details?.authorId
        : event.category === "membership" ||
            event.category === "voice" ||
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
/**
 * Pairs a new record with one about the same change in the same log channel, so the change posts once, with who did it. Records are
 * paired one for one, and only with a stored record that shows everything the other does, so a change without its audit entry, or
 * whose entry comes late, still posts
 */
async function coverMetadata(ctx: MutationCtx, row: Doc<"metadataLogRecords">, own: boolean) {
    if (!row.aboutId || !row.delivery) return
    const event = row.event as MetadataLogsEvent,
        delivery = row.delivery as MetadataLogsDelivery
    const others = await ctx.db
        .query("metadataLogRecords")
        .withIndex("by_about", (q) =>
            q
                .eq("serverId", row.serverId)
                .eq("aboutId", row.aboutId)
                .gte("admittedAt", row.admittedAt - METADATA_SAME_CHANGE_MS),
        )
        .take(20)
    const now = Date.now(),
        cover = async (covered: Doc<"metadataLogRecords">, by: number) => {
            const d = covered.delivery as MetadataLogsDelivery
            await metadataDelivery(ctx, covered, {
                ...d,
                coveredBy: by,
                ...(d.state === "queued" && d.claimedAt === undefined
                    ? { state: "cancelled" as const, noDispatch: true as const, nextCheckAt: now, finishedAt: now }
                    : {}),
            })
        }
    let covers = false,
        coveredBy = false
    for (const other of others) {
        if (other._id === row._id || other.delivery?.channelId !== delivery.channelId) continue
        const otherEvent = other.event as MetadataLogsEvent
        if (
            !covers &&
            other.delivery.coveredBy === undefined &&
            metadataCovers(event, otherEvent, other.own === true)
        ) {
            covers = true
            await ctx.db.patch(row._id, { covers: other.recordNo })
            await cover(other, row.recordNo)
        } else if (!coveredBy && other.covers === undefined && metadataCovers(otherEvent, event, own)) {
            coveredBy = true
            await ctx.db.patch(other._id, { covers: row.recordNo })
            await cover((await ctx.db.get(row._id))!, other.recordNo)
        }
    }
}
export async function admitMetadata(
    ctx: MutationCtx,
    serverId: string,
    event: MetadataLogsEvent,
    forceEnabled = false,
    fallbackDestination?: MetadataFallbackDestination,
    own = false,
): Promise<import("@neonflux/contracts/metadata-logs").MetadataLogsAdmitResult> {
    const old = await ctx.db
        .query("metadataLogRecords")
        .withIndex("by_source", (q) => q.eq("serverId", serverId).eq("sourceKey", metadataSourceKey(event)))
        .unique()
    if (old) return { admitted: false, duplicate: true, reason: "duplicate" }
    const existingRow = await readMetadataSettings(ctx, serverId)
    if (!existingRow && (!forceEnabled || !fallbackDestination))
        return { admitted: false, duplicate: false, reason: "disabled" }
    const normalized = publicMetadataSettings(existingRow)
    const now = Date.now()
    if (!normalized.enabled && !forceEnabled) return { admitted: false, duplicate: false, reason: "disabled" }
    // No channel logs messages, or no message event goes to a log channel, so the bot can stop asking for a while.
    // Message records hold member text, which is kept only when it is posted
    if (event.category === "messages" && !metadataMessagesRouted(normalized))
        return { admitted: false, duplicate: false, reason: "messages-off" }
    // A webhook post that the bot sent before its switch turned off
    if (event.type === "webhook-message-create" && !normalized.webhookPosts)
        return { admitted: false, duplicate: false, reason: "excluded" }
    const { route, routeEventType } = resolveMetadataRoute(normalized, event)
    const destination =
        route?.enabled && route.channelId && route.ownerId
            ? {
                  channelId: route.channelId,
                  ownerId: route.ownerId,
                  routeRevision: route.revision,
                  routeEventType,
              }
            : forceEnabled && fallbackDestination
              ? {
                    channelId: fallbackDestination.channelId,
                    ownerId: fallbackDestination.ownerId,
                    routeRevision: fallbackDestination.routeRevision,
                    routeEventType: undefined,
                }
              : null
    // Hard backend gate: unrouted events drop immediately with zero database writes and without patching suppressed
    if (!destination) {
        return {
            admitted: false,
            duplicate: false,
            reason: "unrouted",
        }
    }
    let state = existingRow ?? (await metadataState(ctx, serverId))
    if (event.category === "messages" && event.channelId) {
        // A message in a thread counts as in its parent channel too, so a ticket's or log destination's threads stay private
        const channels = event.parentChannelId ? [event.channelId, event.parentChannelId] : [event.channelId]
        const listed = (list: readonly (string | null | undefined)[]) => channels.some((id) => list.includes(id))
        const suppress = async () => {
            await ctx.db.patch(state._id, { suppressed: state.suppressed + 1 })
            return { admitted: false as const, duplicate: false as const, reason: "excluded" as const }
        }
        if (
            event.authorBot === true ||
            event.privateChannel !== false ||
            listed(normalized.excludedChannelIds) ||
            listed([...normalized.routes, ...normalized.eventRoutes].map((r) => r.channelId)) ||
            (!normalized.allChannels && !listed(normalized.messageChannelIds))
        )
            return suppress()
        const moderation = await ctx.db
            .query("moderationSettings")
            .withIndex("by_server", (q) => q.eq("serverId", serverId))
            .unique()
        if (listed([moderation?.config.logChannelId])) return suppress()
        for (const channelId of channels) {
            if (
                (await ctx.db
                    .query("tickets")
                    .withIndex("by_channel", (q) => q.eq("serverId", serverId).eq("channelId", channelId))
                    .first()) ||
                (await ctx.db
                    .query("metadataLogRecords")
                    .withIndex("by_destination", (q) => q.eq("serverId", serverId).eq("delivery.channelId", channelId))
                    .first())
            )
                return suppress()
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
    const postAt = metadataAwaitsAudit(event) ? now + METADATA_AUDIT_WAIT_MS : now
    const delivery: MetadataLogsDelivery = {
        recordNo,
        routeRevision: destination.routeRevision,
        moduleRevision: state.revision,
        generation: 1,
        channelId: destination.channelId,
        ownerId: destination.ownerId,
        ...(destination.routeEventType ? { routeEventType: destination.routeEventType } : {}),
        state: "queued",
        nextCheckAt: postAt,
    }
    const member = recordMember(event),
        aboutId = metadataAbout(event)
    const id = await ctx.db.insert("metadataLogRecords", {
        serverId,
        recordNo,
        sourceKey: metadataSourceKey(event),
        event,
        ...(member ? { authorId: member } : {}),
        admittedAt: now,
        expiresAt: now + METADATA_RETENTION,
        presentation: metadataPresentation(recordNo, event, serverId),
        delivery,
        actionable: true,
        nextCheckAt: postAt,
        ...(aboutId ? { aboutId } : {}),
        ...(own ? { own } : {}),
    })
    for (const author of event.details?.authors ?? [])
        await ctx.db.insert("metadataLogAuthors", { serverId, recordNo, userId: author.userId, count: author.count })
    const counts = normalizeMetadataCategories(state.categories)
    await ctx.db.patch(state._id, {
        retained: state.retained + 1,
        nextRecordNo: recordNo + 1,
        categories: { ...counts, [event.category]: counts[event.category] + 1 },
        queued: state.queued + 1,
        ...(event.category === "operations" ? { operationNextAt: now + 60000 } : {}),
    })
    await coverMetadata(ctx, (await ctx.db.get(id))!, own)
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
        categories: normalizeMetadataCategories(state?.categories),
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
/** How long a post about a new member notifies nobody after the last one that did, so a flood of joins is one notification a minute */
export const METADATA_JOIN_PING_WAIT = 60000
/** The mentions above a post with these records, and the time from which the next post may notify again */
export async function metadataPostContent(
    ctx: MutationCtx,
    settings: Doc<"metadataLogSettings">,
    rows: readonly Doc<"metadataLogRecords">[],
    now: number,
) {
    if (!rows.some((row) => row.event.type === "member-add") || (settings.joinPingAt ?? 0) > now) return ""
    const content = metadataJoinMentions(settings.joinPings)
    if (content) {
        settings.joinPingAt = now + METADATA_JOIN_PING_WAIT
        await ctx.db.patch(settings._id, { joinPingAt: settings.joinPingAt })
    }
    return content
}

/** The same finite settings operations serve chat and session-bound dashboard jobs */
export const metadataConfigurationOperation = (value: unknown): MetadataConfigurationOperation =>
    decode(MetadataConfigurationOperation, value)

export function metadataConfigurationCritical(op: MetadataConfigurationOperation) {
    if (op.type === "routes-batch") return op.enabled !== true && op.routes.every((route) => !route.enabled)
    if (op.type === "join-pings") return !op.userIds.length && !op.roleIds.length
    return (
        op.type === "clear" ||
        op.type === "event-clear" ||
        ((op.type === "module" || op.type === "route" || op.type === "event-route" || op.type === "webhook-posts") &&
            !op.enabled)
    )
}

export type MetadataApplyExtras = {
    recipientOwners?: Record<string, MetadataLogsContext> | undefined
    resolvedOwnerId?: string | undefined
}

/** Chat and the website both change logging here, which records each change in the audit log */
export async function applyMetadataConfiguration(
    ctx: MutationCtx,
    serverId: string,
    actor: AuditActor,
    operation: unknown,
    recipientOwner?: unknown,
    extras?: MetadataApplyExtras,
) {
    const before = publicMetadataSettings(await readMetadataSettings(ctx, serverId))
    const beforeSettingsRoute = before.routes.find((route) => route.category === "settings")
    const auditOptions: RecordAuditOptions | undefined =
        before.enabled && beforeSettingsRoute?.enabled && beforeSettingsRoute.channelId && beforeSettingsRoute.ownerId
            ? {
                  forceEnabled: true,
                  fallbackDestination: {
                      channelId: beforeSettingsRoute.channelId,
                      ownerId: beforeSettingsRoute.ownerId,
                      routeRevision: beforeSettingsRoute.revision,
                  },
              }
            : undefined
    return auditedChange(
        ctx,
        serverId,
        actor,
        "logs",
        operation,
        async () => publicMetadataSettings(await readMetadataSettings(ctx, serverId)),
        async () => {
            const result = await applyMetadata(ctx, serverId, operation, recipientOwner, extras)
            const op = metadataConfigurationOperation(operation)
            if (op.type === "event-clear") {
                await deleteScopeFieldRevisions(ctx, serverId, "metadata", `event-route:${op.eventType}`)
            } else {
                const scopes = configurationScopes("metadata", op)
                const fieldActor = {
                    actorId: actor.userId,
                    ...(actor.name ? { actorName: actor.name } : {}),
                    source: sourceFromAuditActor(actor),
                    at: Date.now(),
                }
                for (const scopeKey of scopes) {
                    const keys =
                        op.type === "channels"
                            ? ["allChannels", "messageChannelIds", "excludedChannelIds"]
                            : op.type === "route" || op.type === "clear"
                              ? ["enabled", "channelId", "ownerId"]
                              : op.type === "event-route"
                                ? ["mode", "channelId", "ownerId"]
                                : op.type === "routes-batch"
                                  ? scopeKey === "settings"
                                      ? ["enabled"]
                                      : ["enabled", "channelId", "ownerId"]
                                  : result.changedFields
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
        auditOptions,
    )
}
/** Caller authorization is separate from the genuine native authority of a route owner */
async function applyMetadata(
    ctx: MutationCtx,
    serverId: string,
    operation: unknown,
    recipientOwner?: unknown,
    extras?: MetadataApplyExtras,
) {
    const op = metadataConfigurationOperation(operation),
        state = await metadataState(ctx, serverId),
        { routes: normalizedRoutes, eventRoutes: normalizedEventRoutes } = normalizeMetadataRoutes(
            state.routes,
            state.eventRoutes,
        ),
        configRevision = integer(state.configRevision + 1, 1, Number.MAX_SAFE_INTEGER)
    const changedFields: string[] = []
    let woke = false
    if (op.type === "module" || op.type === "channels" || op.type === "webhook-posts" || op.type === "join-pings") {
        if (state.revision !== op.expectedRevision) fail(409, "Metadata module revision changed")
        const revision = metadataNumber(state.revision + 1)
        if (op.type === "module") {
            await ctx.db.patch(state._id, {
                enabled: op.enabled,
                revision,
                configRevision,
                routes: normalizedRoutes,
                eventRoutes: normalizedEventRoutes,
            })
            changedFields.push("enabled")
            woke = op.enabled
        } else if (op.type === "webhook-posts") {
            await ctx.db.patch(state._id, {
                webhookPosts: op.enabled,
                revision,
                configRevision,
                routes: normalizedRoutes,
                eventRoutes: normalizedEventRoutes,
            })
            changedFields.push("webhookPosts")
        } else if (op.type === "join-pings") {
            await ctx.db.patch(state._id, {
                joinPings:
                    op.userIds.length || op.roleIds.length ? { userIds: op.userIds, roleIds: op.roleIds } : undefined,
                revision,
                configRevision,
                routes: normalizedRoutes,
                eventRoutes: normalizedEventRoutes,
            })
            changedFields.push("joinPings")
        } else {
            await ctx.db.patch(state._id, {
                allChannels: op.allChannels ?? false,
                messageChannelIds: op.messageChannelIds,
                excludedChannelIds: op.excludedChannelIds,
                revision,
                configRevision,
                routes: normalizedRoutes,
                eventRoutes: normalizedEventRoutes,
            })
            changedFields.push("messageChannelIds", "excludedChannelIds")
        }
    } else if (op.type === "routes-batch") {
        if (state.configRevision !== op.expectedRevision) fail(409, "Metadata configuration revision changed")
        const verified = new Set<string>()
        const nextRoutes = normalizedRoutes.map((route) => {
            const want = op.routes.find((item) => item.category === route.category)
            if (!want) return route
            if (want.enabled) {
                const ownerId = want.ownerId ?? extras?.resolvedOwnerId
                if (!ownerId) fail(400, "Metadata route owner required")
                const same = route.enabled === true && route.channelId === want.channelId && route.ownerId === ownerId
                return same
                    ? route
                    : {
                          category: route.category,
                          enabled: true,
                          revision: metadataNumber(route.revision + 1),
                          channelId: want.channelId!,
                          ownerId,
                      }
            }
            const same = !route.enabled && route.channelId === undefined && route.ownerId === undefined
            return same
                ? route
                : { category: route.category, enabled: false, revision: metadataNumber(route.revision + 1) }
        })
        for (const want of op.routes) {
            if (!want.enabled) continue
            const ownerId = want.ownerId ?? extras?.resolvedOwnerId
            if (!ownerId) fail(400, "Metadata route owner required")
            const key = `${want.channelId!}:${ownerId}`
            if (verified.has(key)) continue
            const evidence = extras?.recipientOwners?.[want.channelId!] ?? recipientOwner
            await metadataAuthority(ctx, serverId, metadataContext(evidence), want.channelId!, ownerId)
            verified.add(key)
        }
        const moduleChanged = op.enabled !== undefined && op.enabled !== state.enabled
        const nextEnabled = op.enabled ?? state.enabled
        await ctx.db.patch(state._id, {
            enabled: nextEnabled,
            revision: moduleChanged ? metadataNumber(state.revision + 1) : state.revision,
            configRevision,
            routes: nextRoutes,
            eventRoutes: normalizedEventRoutes,
        })
        if (op.syncModerationLogChannel !== false) {
            const modWant = op.routes.find((item) => item.category === "moderation")
            if (modWant) await syncModerationLogChannel(ctx, serverId, modWant.enabled ? modWant.channelId! : null)
        }
        if (op.enabled !== undefined) changedFields.push("enabled")
        changedFields.push("route")
        woke = op.enabled === true || op.routes.some((route) => route.enabled)
    } else if (op.type === "route" || op.type === "clear") {
        // Backward compatibility for legacy "audit" category writes -> routes to the "audit-entry" catchall override
        if (op.category === "audit") {
            const legacyAudit = state.routes.find((r) => r.category === "audit")
            const existingOverride = normalizedEventRoutes.find((r) => r.eventType === "audit-entry")
            const currentRev = legacyAudit?.revision ?? existingOverride?.revision ?? 1
            if (currentRev !== op.expectedRevision && state.configRevision !== op.expectedRevision)
                fail(409, "Metadata route revision changed")
            if (op.type === "clear") {
                await ctx.db.patch(state._id, {
                    routes: normalizedRoutes,
                    eventRoutes: normalizedEventRoutes.filter((r) => r.eventType !== "audit-entry"),
                    configRevision,
                })
            } else {
                const ownerId = op.ownerId ?? extras?.resolvedOwnerId
                if (!ownerId) fail(400, "Metadata route owner required")
                const recipient = metadataContext(recipientOwner)
                if (op.enabled) await metadataAuthority(ctx, serverId, recipient, op.channelId, ownerId)
                else {
                    await metadataAdmin(ctx, serverId, recipient, true)
                    if (recipient.actor.userId !== ownerId || recipient.channelId !== op.channelId)
                        fail(403, "Metadata recipient owner mismatch")
                }
                const nextOverride: MetadataLogsEventRoute = op.enabled
                    ? {
                          eventType: "audit-entry",
                          enabled: true,
                          revision: metadataNumber(currentRev + 1),
                          channelId: op.channelId,
                          ownerId,
                      }
                    : { eventType: "audit-entry", enabled: false, revision: metadataNumber(currentRev + 1) }
                await ctx.db.patch(state._id, {
                    routes: normalizedRoutes,
                    eventRoutes: [...normalizedEventRoutes.filter((r) => r.eventType !== "audit-entry"), nextOverride],
                    configRevision,
                })
                woke = op.enabled
            }
            changedFields.push("route")
        } else {
            const route = normalizedRoutes.find((r) => r.category === op.category)!
            if (route.revision !== op.expectedRevision) fail(409, "Metadata route revision changed")
            let next: MetadataLogsRoute
            if (op.type === "clear")
                next = { category: op.category, enabled: false, revision: metadataNumber(route.revision + 1) }
            else {
                const ownerId = op.ownerId ?? extras?.resolvedOwnerId
                if (!ownerId) fail(400, "Metadata route owner required")
                const recipient = metadataContext(recipientOwner)
                if (!op.enabled && route.channelId === op.channelId && route.ownerId === ownerId) {
                    await metadataAdmin(ctx, serverId, recipient, true)
                    if (recipient.actor.userId !== ownerId || recipient.channelId !== op.channelId)
                        fail(403, "Metadata recipient owner mismatch")
                } else await metadataAuthority(ctx, serverId, recipient, op.channelId, ownerId)
                next = {
                    category: op.category,
                    enabled: op.enabled,
                    revision: metadataNumber(route.revision + 1),
                    channelId: op.channelId,
                    ownerId,
                }
                woke = op.enabled
            }
            await ctx.db.patch(state._id, {
                routes: normalizedRoutes.map((r) => (r.category === op.category ? next : r)),
                eventRoutes: normalizedEventRoutes,
                configRevision,
            })
            if (op.category === "moderation") {
                await syncModerationLogChannel(ctx, serverId, next.enabled && next.channelId ? next.channelId : null)
            }
            changedFields.push("route")
        }
    } else {
        // The shared revision fences removal and recreation without an ABA window
        if (state.configRevision !== op.expectedRevision) fail(409, "Metadata configuration revision changed")
        if (op.type === "event-clear")
            await ctx.db.patch(state._id, {
                routes: normalizedRoutes,
                eventRoutes: normalizedEventRoutes.filter((r) => r.eventType !== op.eventType),
                configRevision,
            })
        else {
            const ownerId = op.ownerId ?? extras?.resolvedOwnerId
            if (op.enabled) {
                if (!ownerId) fail(400, "Metadata route owner required")
                await metadataAuthority(ctx, serverId, metadataContext(recipientOwner), op.channelId!, ownerId)
            } else if (recipientOwner !== undefined) fail(400, "Disabled event route has no destination")
            const next: MetadataLogsEventRoute = {
                eventType: op.eventType,
                enabled: op.enabled,
                revision: configRevision,
                ...(op.enabled ? { channelId: op.channelId!, ownerId: ownerId! } : {}),
            }
            await ctx.db.patch(state._id, {
                routes: normalizedRoutes,
                eventRoutes: [...normalizedEventRoutes.filter((r) => r.eventType !== op.eventType), next],
                configRevision,
            })
            woke = op.enabled
        }
        changedFields.push("route")
    }
    // Turning logging or a route on makes the posts that waited while it was off due again
    if (woke) await wakeMetadataDeliveries(ctx, serverId)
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
        "enabled" | "allChannels" | "webhookPosts" | "joinPings" | "messageChannelIds" | "excludedChannelIds"
    > & {
        routes: Omit<Doc<"metadataLogSettings">["routes"][number], "revision">[]
        eventRoutes: Omit<Doc<"metadataLogSettings">["eventRoutes"][number], "revision">[]
    },
) {
    const state = await metadataState(ctx, serverId),
        configRevision = integer(state.configRevision + 1, 1, Number.MAX_SAFE_INTEGER),
        current = normalizeMetadataRoutes(state.routes, state.eventRoutes),
        desired = normalizeMetadataRoutes(
            next.routes.map((route) => ({ ...route, revision: 1 })),
            next.eventRoutes.map((route) => ({ ...route, revision: 1 })),
        )
    const unchanged = (old: { revision: number }, want: { revision?: number }) => {
        const { revision: _oldRev, ...a } = old
        const { revision: _wantRev, ...b } = want
        return canonicalJson(a) === canonicalJson(b)
    }
    const routes = current.routes.map((old) => {
        const want = desired.routes.find((route) => route.category === old.category)
        return !want || unchanged(old, want) ? old : { ...want, revision: metadataNumber(old.revision + 1) }
    })
    const eventRoutes = desired.eventRoutes.map((want) => {
        const old = current.eventRoutes.find((route) => route.eventType === want.eventType)
        return old && unchanged(old, want) ? old : { ...want, revision: configRevision }
    })
    // A backup made before the every-channel choice existed lists its channels
    const channelsChanged =
        canonicalJson([
            state.allChannels ?? false,
            state.webhookPosts ?? false,
            state.joinPings ?? null,
            state.messageChannelIds,
            state.excludedChannelIds,
        ]) !==
        canonicalJson([
            next.allChannels ?? false,
            next.webhookPosts ?? false,
            next.joinPings ?? null,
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
        joinPings: next.joinPings,
        messageChannelIds: next.messageChannelIds,
        excludedChannelIds: next.excludedChannelIds,
    })
    const turnsOn = (before: { enabled: boolean }[], after: { enabled: boolean }[]) =>
        after.some((route, i) => route.enabled && !before[i]?.enabled)
    if (
        (next.enabled && !state.enabled) ||
        turnsOn(current.routes, routes) ||
        eventRoutes.some(
            (route) =>
                route.enabled && !current.eventRoutes.some((old) => old.eventType === route.eventType && old.enabled),
        )
    )
        await wakeMetadataDeliveries(ctx, serverId)
}
