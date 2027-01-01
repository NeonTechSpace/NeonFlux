import { v } from "convex/values"
import {
    METADATA_MAX_BATCH_CHARS,
    METADATA_WORK_PAGE,
    MetadataLogsWorkRequest,
    metadataEmbedCharCount,
    sameMetadataLogBinding,
    type MetadataLogsDelivery,
    type MetadataLogsGrant,
    type MetadataLogsRecord,
    type MetadataLogsWorkResult,
} from "@neonflux/contracts/metadata-logs"
import { serviceMutation } from "./serviceGuard.ts"
import { internalMutation, type MutationCtx } from "./_generated/server.js"
import type { Doc } from "./_generated/dataModel.js"
import { internal } from "./_generated/api.js"
import { cleanupContext } from "./cleanupDomain.ts"
import { metadataBinding, metadataNumber, METADATA_GRANT_MS, METADATA_SETTLE_MS } from "./metadataLogsDomain.ts"
import {
    metadataAutomation,
    metadataBoundRecord,
    metadataPostContent,
    metadataDelivery,
    metadataMessagesRouted,
    publicMetadataRecord,
    publicMetadataSettings,
    readMetadataSettings,
    resolveMetadataRoute,
} from "./metadataLogsStore.ts"
import { readSettings } from "./moderationStore.ts"
import { ringWork } from "./workSignal.ts"
import { decode, fail, requireId, integer } from "./validation.ts"

export const METADATA_ATTEMPTS = 3
function createBatchId(): string {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
}
async function saveAttempt(
    ctx: MutationCtx,
    row: Doc<"metadataLogRecords">,
    delivery: MetadataLogsDelivery,
    claimToken?: string,
) {
    const attempt = await ctx.db
        .query("metadataLogAttempts")
        .withIndex("by_binding", (q) =>
            q.eq("serverId", row.serverId).eq("recordNo", row.recordNo).eq("generation", delivery.generation),
        )
        .unique()
    if (attempt) {
        if (attempt.delivery.grant && JSON.stringify(attempt.delivery.grant) !== JSON.stringify(delivery.grant))
            fail(409, "Metadata immutable intent changed")
        if (
            attempt.delivery.finishedAt !== undefined &&
            (attempt.delivery.state !== delivery.state || attempt.delivery.finishedAt !== delivery.finishedAt)
        )
            fail(409, "Metadata immutable outcome changed")
        await ctx.db.patch(attempt._id, { delivery, ...(claimToken ? { claimToken } : {}) })
    } else
        await ctx.db.insert("metadataLogAttempts", {
            serverId: row.serverId,
            recordNo: row.recordNo,
            generation: delivery.generation,
            delivery,
            ...(claimToken ? { claimToken } : {}),
        })
}
async function deleteAttempt(ctx: MutationCtx, row: Doc<"metadataLogRecords">, generation: number) {
    const attempt = await ctx.db
        .query("metadataLogAttempts")
        .withIndex("by_binding", (q) =>
            q.eq("serverId", row.serverId).eq("recordNo", row.recordNo).eq("generation", generation),
        )
        .unique()
    if (attempt) await ctx.db.delete(attempt._id)
}
export async function settleMetadataReservation(ctx: MutationCtx, row: Doc<"metadataLogRecords">) {
    const d = row.delivery
    if (!d || d.state !== "reserved" || !d.grant || Date.now() <= d.grant.dispatchExpiresAt + METADATA_SETTLE_MS)
        return row
    const next: MetadataLogsDelivery = {
        ...d,
        state: d.claimedAt === undefined ? "failed" : "uncertain",
        finishedAt: Date.now(),
        nextCheckAt: Date.now() + 60000,
        ...(d.claimedAt === undefined ? { noDispatch: true } : {}),
    }
    await saveAttempt(ctx, row, next)
    await metadataDelivery(ctx, row, next)
    return (await ctx.db.get(row._id))!
}
/** Resolves the current active route for a record's event under live logging settings */
export function effectiveMetadataDeliveryRoute(
    settings: Doc<"metadataLogSettings"> | null,
    row: Pick<Doc<"metadataLogRecords">, "event" | "delivery">,
) {
    if (!settings?.enabled || !row.delivery) return null
    return resolveMetadataRoute(publicMetadataSettings(settings), row.event)
}
/** Whether logging and the exact route destination a post was queued for are still active, so the post may be delivered now */
function metadataDeliveryOpen(settings: Doc<"metadataLogSettings"> | null, row: Doc<"metadataLogRecords">) {
    const d = row.delivery
    if (!d) return false
    const resolved = effectiveMetadataDeliveryRoute(settings, row)
    if (!resolved?.route?.enabled) return false
    return (
        resolved.route.channelId === d.channelId &&
        resolved.route.ownerId === d.ownerId &&
        resolved.routeEventType === d.routeEventType
    )
}
/** Syncs moderationCases.logOutcome when a unified Moderation log bus delivery reaches a terminal state */
async function syncModerationCaseLogOutcome(
    ctx: MutationCtx,
    row: Doc<"metadataLogRecords">,
    outcome: "sent" | "failed" | "uncertain",
) {
    if (row.event.source.kind !== "mod-case") return
    const caseNo = row.event.source.caseNo
    const modCase = await ctx.db
        .query("moderationCases")
        .withIndex("by_server_case", (q) => q.eq("serverId", row.serverId).eq("caseNo", caseNo))
        .unique()
    if (modCase && modCase.logOutcome !== "sent") {
        await ctx.db.patch(modCase._id, { logOutcome: outcome })
    }
}
async function gateMetadataDelivery(ctx: MutationCtx, serverId: string, row: Doc<"metadataLogRecords">) {
    const settings = await readMetadataSettings(ctx, serverId)
    if (!settings || !metadataDeliveryOpen(settings, row)) fail(409, "Metadata delivery paused")
    return settings
}
/** The metadata settings posts are delivered under, or null while DEFCON 1 holds every post */
async function deliverySettings(ctx: MutationCtx, serverId: string) {
    if ((await readSettings(ctx, serverId))?.config.defcon === 1) return null
    return readMetadataSettings(ctx, serverId)
}
/** How long a channel NeonFlux may not post in waits for its next check, longer after each one */
export const METADATA_BLOCKED_WAITS = [60000, 5 * 60000, 15 * 60000, 30 * 60000]
/** How long posts wait after Fluxer did not answer the check of their channel, longer after each one */
const METADATA_UNAVAILABLE_WAITS = [60000, 2 * 60000, 5 * 60000]
const blockedChannel = (settings: Doc<"metadataLogSettings">, channelId: string) =>
    settings.blockedChannels?.find((entry) => entry.channelId === channelId)
/**
 * Decides per found post whether its channel is waiting, and until when the post waits. One post of the channel is due at the
 * channel's next check. The others wait like posts of a route that is off, so they are not found again until the channel works
 */
function blockedWait(ctx: MutationCtx, settings: Doc<"metadataLogSettings">, now: number) {
    const standing = new Map<string, number>()
    return async (row: Doc<"metadataLogRecords">) => {
        const channelId = row.delivery!.channelId,
            entry = blockedChannel(settings, channelId)
        if (!entry || entry.nextAt <= now) return undefined
        let recordNo = standing.get(channelId)
        if (recordNo === undefined) {
            const post =
                entry.recordNo === row.recordNo
                    ? row
                    : await ctx.db
                          .query("metadataLogRecords")
                          .withIndex("by_number", (q) => q.eq("serverId", row.serverId).eq("recordNo", entry.recordNo))
                          .unique()
            // The post that stood for the channel may be gone, and then this one takes its place
            recordNo = post?.actionable && post.delivery?.channelId === channelId ? entry.recordNo : row.recordNo
            standing.set(channelId, recordNo)
            if (recordNo !== entry.recordNo) {
                settings.blockedChannels = settings.blockedChannels!.map((other) =>
                    other.channelId === channelId ? { ...other, recordNo: row.recordNo } : other,
                )
                await ctx.db.patch(settings._id, { blockedChannels: settings.blockedChannels })
            }
        }
        return row.recordNo === recordNo ? entry.nextAt : row.expiresAt
    }
}
/** A channel that had to wait works again, or is gone, so its posts are due at once */
async function channelAnswered(
    ctx: MutationCtx,
    settings: Doc<"metadataLogSettings"> | null,
    serverId: string,
    channelId: string,
) {
    if (settings && blockedChannel(settings, channelId) && (await wakeMetadataDeliveries(ctx, serverId)))
        await ringWork(ctx)
}
/** Records one wake transaction reads */
export const METADATA_WAKE_BATCH = 100
// A post found while DEFCON 1 holds delivery, or while logging or its route is off, waits with its record's expiry as its next
// check, so it is neither discovered nor counted as due work until then
const parked = (row: Doc<"metadataLogRecords">, now: number) =>
    row.actionable && row.nextCheckAt === row.expiresAt && row.nextCheckAt > now
/**
 * Makes the posts that waited while DEFCON 1 held delivery, or while logging, their route or their channel did not work, due again
 * once DEFCON allows delivery and both are on. Channels that had to wait are checked anew. Each transaction reads one batch of
 * records in number order and schedules the next, so a full store stays within Convex's transaction limits
 */
export async function wakeMetadataDeliveries(ctx: MutationCtx, serverId: string, afterRecordNo = 0) {
    const settings = await deliverySettings(ctx, serverId),
        now = Date.now()
    if (!settings?.enabled) return 0
    if (afterRecordNo === 0 && settings.blockedChannels?.length)
        await ctx.db.patch(settings._id, { blockedChannels: undefined })
    const rows = await ctx.db
        .query("metadataLogRecords")
        .withIndex("by_number", (q) => q.eq("serverId", serverId).gt("recordNo", afterRecordNo))
        .take(METADATA_WAKE_BATCH)
    let woken = 0
    for (const row of rows)
        if (parked(row, now) && metadataDeliveryOpen(settings, row)) {
            await ctx.db.patch(row._id, { nextCheckAt: now })
            woken++
        }
    if (rows.length === METADATA_WAKE_BATCH)
        await ctx.scheduler.runAfter(0, internal.metadataLogsWork.wake, {
            serverId,
            afterRecordNo: rows.at(-1)!.recordNo,
        })
    return woken
}
// A scheduled batch is not part of a bot request whose answer reports new due work, so it rings the work signal itself
export const wake = internalMutation({
    args: { serverId: v.string(), afterRecordNo: v.number() },
    handler: async (ctx, { serverId, afterRecordNo }) => {
        if (await wakeMetadataDeliveries(ctx, serverId, afterRecordNo)) await ringWork(ctx)
    },
})
export const work = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<MetadataLogsWorkResult> => {
        const input = decode(MetadataLogsWorkRequest, request),
            serverId = input.serverId
        const op = input.operation,
            now = Date.now()
        if (op.type === "discover") {
            const settings = await deliverySettings(ctx, serverId)
            // Convex accepts a cursor only for the query that made it, so every page of a walk reads up to the time its first page
            // did. A record due later waits for the next walk. A cursor of another form starts a new walk
            const walk = /^(\d+):(.+)$/s.exec(op.cursor ?? ""),
                throughAt = walk ? Math.min(Number(walk[1]), now) : now
            const page = await ctx.db
                .query("metadataLogRecords")
                .withIndex("by_work", (q) =>
                    q.eq("serverId", serverId).eq("actionable", true).lte("nextCheckAt", throughAt),
                )
                .paginate({ numItems: METADATA_WORK_PAGE, cursor: walk ? walk[2]! : null })
            const records = [],
                channelWait = settings ? blockedWait(ctx, settings, now) : undefined
            for (const record of page.page) {
                const row = await settleMetadataReservation(ctx, record)
                if (
                    row.expiresAt <= now &&
                    row.delivery &&
                    row.delivery.claimedAt === undefined &&
                    row.delivery.state !== "reserved"
                ) {
                    const next: MetadataLogsDelivery = {
                        ...row.delivery,
                        state: "cancelled",
                        noDispatch: true,
                        nextCheckAt: now,
                        finishedAt: now,
                    }
                    await metadataDelivery(ctx, row, next)
                } else if (
                    row.actionable &&
                    (row.delivery?.state === "queued" || (row.delivery?.state === "failed" && row.delivery.noDispatch))
                ) {
                    const waitsUntil = metadataDeliveryOpen(settings, row) ? await channelWait?.(row) : row.expiresAt
                    if (waitsUntil === undefined) records.push(publicMetadataRecord(row))
                    else await ctx.db.patch(row._id, { nextCheckAt: waitsUntil })
                }
            }
            return {
                type: "work",
                records,
                ...(!page.isDone ? { nextCursor: `${throughAt}:${page.continueCursor}` } : {}),
            }
        }
        if (op.type === "messages") {
            const settings = publicMetadataSettings(await readMetadataSettings(ctx, serverId))
            return {
                type: "messages",
                logged: settings.enabled && metadataMessagesRouted(settings),
                webhookPosts: settings.webhookPosts,
                enabled: settings.enabled,
                configRevision: settings.configRevision,
                activeCategories: settings.routes
                    .filter((route) => route.enabled && route.channelId && route.ownerId)
                    .map((route) => route.category),
                enabledEvents: settings.eventRoutes
                    .filter((route) => route.enabled && route.channelId && route.ownerId)
                    .map((route) => route.eventType),
                disabledEvents: settings.eventRoutes.filter((route) => !route.enabled).map((route) => route.eventType),
            }
        }
        if (op.type === "channel-wait") {
            const channelId = requireId(op.channelId),
                settings = await readMetadataSettings(ctx, serverId),
                old = settings && blockedChannel(settings, channelId)
            if (!settings || (old && old.nextAt > now)) return { type: "channel-wait", first: false }
            // A check Fluxer did not answer says nothing new about a channel NeonFlux could not post in before
            const reason = old?.reason === "permission" ? old.reason : op.reason,
                tries = old && old.reason === reason ? old.tries + 1 : 1,
                waits = reason === "permission" ? METADATA_BLOCKED_WAITS : METADATA_UNAVAILABLE_WAITS,
                nextAt = now + waits[Math.min(tries, waits.length) - 1]!
            const routed = new Set(
                [...settings.routes, ...settings.eventRoutes].flatMap((route) => route.channelId ?? []),
            )
            settings.blockedChannels = [
                ...(settings.blockedChannels ?? []).filter(
                    (entry) => entry.channelId !== channelId && routed.has(entry.channelId),
                ),
                { channelId, reason, since: old?.since ?? now, tries, nextAt, recordNo: op.recordNo },
            ]
            await ctx.db.patch(settings._id, { blockedChannels: settings.blockedChannels })
            const waitsUntil = blockedWait(ctx, settings, now),
                due = await ctx.db
                    .query("metadataLogRecords")
                    .withIndex("by_work", (q) =>
                        q.eq("serverId", serverId).eq("actionable", true).lte("nextCheckAt", now),
                    )
                    .take(METADATA_WORK_PAGE)
            for (const row of due)
                if (row.delivery?.channelId === channelId && row.delivery.state !== "reserved")
                    await ctx.db.patch(row._id, { nextCheckAt: (await waitsUntil(row))! })
            return { type: "channel-wait", first: reason === "permission" && old?.reason !== "permission" }
        }
        if (op.type === "reserve-batch") {
            const context = cleanupContext(op.context),
                settings = await deliverySettings(ctx, serverId)
            if (!settings?.enabled) fail(409, "Metadata delivery paused")
            await metadataAutomation(ctx, serverId, context, op.channelId)
            await channelAnswered(ctx, settings, serverId, op.channelId)
            const batchId = createBatchId(),
                skipped: number[] = [],
                valid: Array<{
                    row: Doc<"metadataLogRecords">
                    binding: ReturnType<typeof metadataBinding>
                }> = []
            let totalChars = 0
            for (const rawBinding of op.bindings) {
                const b = metadataBinding(rawBinding)
                if (b.channelId !== op.channelId) fail(400, "Batch bindings must share one channel")
                const existing = await ctx.db
                    .query("metadataLogRecords")
                    .withIndex("by_number", (q) => q.eq("serverId", serverId).eq("recordNo", b.recordNo))
                    .unique()
                if (!existing?.delivery) {
                    skipped.push(b.recordNo)
                    continue
                }
                const settled = await settleMetadataReservation(ctx, existing),
                    d = settled.delivery
                if (
                    !d ||
                    settled.expiresAt <= now ||
                    !sameMetadataLogBinding(d, b) ||
                    d.batchDisabled ||
                    !metadataDeliveryOpen(settings, settled) ||
                    (d.state !== "queued" &&
                        !(d.state === "failed" && d.noDispatch && !d.problem && d.generation < METADATA_ATTEMPTS))
                ) {
                    skipped.push(b.recordNo)
                    continue
                }
                const chars = metadataEmbedCharCount(settled.presentation.embed)
                if (totalChars + chars > METADATA_MAX_BATCH_CHARS) {
                    skipped.push(b.recordNo)
                    continue
                }
                totalChars += chars
                valid.push({ row: settled, binding: b })
            }
            if (valid.length < 2) {
                return {
                    type: "reserved-batch",
                    batchId,
                    grants: [],
                    skipped: op.bindings.map((b) => b.recordNo),
                }
            }
            const grants: MetadataLogsGrant[] = [],
                batchSize = valid.length,
                // One message holds the whole batch, so every record of it carries the same text
                content = await metadataPostContent(
                    ctx,
                    settings,
                    valid.map((item) => item.row),
                    now,
                )
            for (const [embedIndex, item] of valid.entries()) {
                const d = item.row.delivery!
                const generation = d.state === "failed" ? metadataNumber(d.generation + 1) : d.generation
                const freshBinding = { ...item.binding, moduleRevision: settings.revision, generation }
                const grant: MetadataLogsGrant = {
                    ...freshBinding,
                    botId: context.botId,
                    dispatchExpiresAt: now + METADATA_GRANT_MS,
                    nativeDeadlineMs: 5000 as const,
                    content,
                    embed: item.row.presentation.embed,
                    batchId,
                    embedIndex,
                    batchSize,
                }
                const next: MetadataLogsDelivery = {
                    ...freshBinding,
                    state: "reserved",
                    nextCheckAt: grant.dispatchExpiresAt + METADATA_SETTLE_MS + 1,
                    grant,
                    batchId,
                    embedIndex,
                    batchSize,
                    ...(op.claimToken ? { claimedAt: now } : {}),
                }
                await saveAttempt(ctx, item.row, next, op.claimToken)
                await metadataDelivery(ctx, item.row, next, { claimToken: op.claimToken })
                grants.push(grant)
            }
            if (op.claimToken)
                return { type: "claimed-batch", claimed: true, batchId, grants, staleRecordNos: [], skipped }
            return { type: "reserved-batch", batchId, grants, skipped }
        }
        if (op.type === "claim-batch") {
            const context = cleanupContext(op.context),
                settings = await deliverySettings(ctx, serverId)
            await metadataAutomation(ctx, serverId, context, op.channelId)
            const loaded: Array<{ row: Doc<"metadataLogRecords">; valid: boolean; releasable: boolean }> = [],
                staleRecordNos: number[] = []
            for (const rawBinding of op.bindings) {
                const b = metadataBinding(rawBinding)
                if (b.channelId !== op.channelId) fail(400, "Batch bindings must share one channel")
                const row = await ctx.db
                    .query("metadataLogRecords")
                    .withIndex("by_number", (q) => q.eq("serverId", serverId).eq("recordNo", b.recordNo))
                    .unique()
                const d = row?.delivery
                const releasable =
                    !!row &&
                    !!d &&
                    sameMetadataLogBinding(d, b) &&
                    d.state === "reserved" &&
                    !!d.grant &&
                    d.batchId === op.batchId &&
                    d.grant.batchId === op.batchId &&
                    d.grant.botId === context.botId &&
                    d.claimedAt === undefined &&
                    row.claimToken === undefined
                const ok =
                    releasable &&
                    !!settings?.enabled &&
                    metadataDeliveryOpen(settings, row) &&
                    d.moduleRevision === settings.revision &&
                    !!d.grant &&
                    d.grant.dispatchExpiresAt > now
                if (!ok) staleRecordNos.push(b.recordNo)
                if (row) loaded.push({ row, valid: ok, releasable })
            }
            if (staleRecordNos.length > 0) {
                // Abort atomically before any Fluxer POST and release every unclaimed reservation in this batch back to queued
                // while preserving generation so generation-3 records survive pause/resume revision bumps or route toggles
                const releasedRecords: MetadataLogsRecord[] = []
                for (const item of loaded) {
                    if (!item.releasable || !item.row.delivery) continue
                    const d = item.row.delivery
                    const open =
                        !!settings?.enabled && metadataDeliveryOpen(settings, item.row) && item.row.expiresAt > now
                    const reset: MetadataLogsDelivery = {
                        recordNo: d.recordNo,
                        routeRevision: d.routeRevision,
                        moduleRevision: open ? settings.revision : d.moduleRevision,
                        generation: d.generation,
                        channelId: d.channelId,
                        ownerId: d.ownerId,
                        ...(d.routeEventType ? { routeEventType: d.routeEventType } : {}),
                        ...(d.batchDisabled ? { batchDisabled: true as const } : {}),
                        state: "queued",
                        nextCheckAt: open ? now : item.row.expiresAt,
                    }
                    await deleteAttempt(ctx, item.row, d.generation)
                    const saved = await metadataDelivery(ctx, item.row, reset, { claimToken: undefined })
                    if (open) releasedRecords.push(saved)
                }
                if (releasedRecords.length > 0) await ringWork(ctx)
                return {
                    type: "claimed-batch",
                    claimed: false,
                    batchId: op.batchId,
                    grants: [],
                    staleRecordNos,
                    records: releasedRecords,
                }
            }
            const grants: MetadataLogsGrant[] = []
            for (const item of loaded) {
                const d = item.row.delivery!
                const next: MetadataLogsDelivery = { ...d, claimedAt: now }
                await saveAttempt(ctx, item.row, next, op.claimToken)
                await metadataDelivery(ctx, item.row, next, { claimToken: op.claimToken })
                grants.push(d.grant!)
            }
            return { type: "claimed-batch", claimed: true, batchId: op.batchId, grants, staleRecordNos: [] }
        }
        if (op.type === "outcome-batch") {
            const messageId = op.messageId === undefined ? undefined : requireId(op.messageId)
            if (op.outcome === "sent" && !messageId) fail(400, "Known metadata message required for sent outcome")
            const records: MetadataLogsRecord[] = []
            let wokeBatchInvalid = false
            for (const rawBinding of op.bindings) {
                const b = metadataBinding(rawBinding)
                if (b.channelId !== op.channelId) fail(400, "Batch bindings must share one channel")
                const row = await metadataBoundRecord(ctx, serverId, b),
                    d = row.delivery
                if (
                    !d.grant ||
                    d.claimedAt === undefined ||
                    row.claimToken !== op.claimToken ||
                    d.batchId !== op.batchId
                )
                    fail(409, "Metadata batch claim capability required")
                integer(op.observedAt, Math.max(0, d.claimedAt - 1000), now + 1000)
                if (messageId && d.messageId && d.messageId !== messageId)
                    fail(409, "Metadata message identity changed")
                if (d.state !== "reserved") {
                    if (!messageId || d.messageId) {
                        records.push(publicMetadataRecord(row))
                        continue
                    }
                    const patched = { ...d, messageId }
                    await saveAttempt(ctx, row, patched)
                    records.push(await metadataDelivery(ctx, row, patched))
                    continue
                }
                const aged = now > d.grant.dispatchExpiresAt + METADATA_SETTLE_MS,
                    batchInvalid = !aged && op.outcome === "failed" && op.batchInvalid === true,
                    unsent = !aged && op.outcome === "failed" && (op.unsent === true || batchInvalid),
                    retryDelay = batchInvalid ? 0 : (op.retryAfterMs ?? 60000)
                if (batchInvalid) {
                    const reset: MetadataLogsDelivery = {
                        recordNo: d.recordNo,
                        routeRevision: d.routeRevision,
                        moduleRevision: d.moduleRevision,
                        generation: d.generation,
                        channelId: d.channelId,
                        ownerId: d.ownerId,
                        ...(d.routeEventType ? { routeEventType: d.routeEventType } : {}),
                        state: "queued",
                        batchDisabled: true as const,
                        nextCheckAt: now,
                    }
                    await deleteAttempt(ctx, row, d.generation)
                    records.push(await metadataDelivery(ctx, row, reset, { claimToken: undefined }))
                    wokeBatchInvalid = true
                    continue
                }
                const next: MetadataLogsDelivery = {
                    ...d,
                    state: aged ? "uncertain" : (op.outcome as "sent" | "failed" | "uncertain"),
                    ...(unsent ? { noDispatch: true as const } : {}),
                    finishedAt: now,
                    nextCheckAt: unsent ? now + retryDelay : now,
                    ...(messageId ? { messageId } : {}),
                }
                await saveAttempt(ctx, row, next)
                if (unsent) {
                    const { claimedAt: _claimed, ...open } = next
                    records.push(await metadataDelivery(ctx, row, open, { claimToken: undefined }))
                } else {
                    await syncModerationCaseLogOutcome(ctx, row, next.state as "sent" | "failed" | "uncertain")
                    records.push(await metadataDelivery(ctx, row, next))
                }
            }
            if (wokeBatchInvalid) await ringWork(ctx)
            return { type: "outcome-batch", batchId: op.batchId, records }
        }
        const binding = metadataBinding(op.binding),
            row = await metadataBoundRecord(ctx, serverId, binding),
            d = row.delivery
        if (op.type === "defer") {
            if (
                d.claimedAt !== undefined ||
                d.problem !== undefined ||
                !["queued", "failed"].includes(d.state) ||
                (d.state === "failed" && !d.noDispatch)
            )
                fail(409, "Metadata work cannot defer")
            return { type: "record", record: await metadataDelivery(ctx, row, { ...d, nextCheckAt: now + 60000 }) }
        }
        if (op.type === "destination-missing") {
            // Fluxer answered that the log channel does not exist. The post fails unsent for good, so it is not tried every minute,
            // and the failed count shows it to staff
            if (d.problem === "channel") return { type: "record", record: publicMetadataRecord(row) }
            if (
                d.claimedAt !== undefined ||
                row.claimToken !== undefined ||
                !(d.state === "queued" || d.state === "reserved" || (d.state === "failed" && d.noDispatch))
            )
                fail(409, "Metadata delivery cannot fail unsent")
            const next: MetadataLogsDelivery = {
                ...d,
                state: "failed",
                noDispatch: true,
                problem: "channel",
                finishedAt: d.finishedAt ?? now,
                nextCheckAt: now,
            }
            // A reservation keeps its attempt, which now records that nothing was sent
            if (d.state === "reserved") await saveAttempt(ctx, row, next)
            await syncModerationCaseLogOutcome(ctx, row, "failed")
            const record = await metadataDelivery(ctx, row, next)
            await channelAnswered(ctx, await deliverySettings(ctx, serverId), serverId, d.channelId)
            return { type: "record", record }
        }
        if (op.type === "reserve" || op.type === "claim") {
            // The post was dropped after the bot found it, since another record shows the same change
            if (d.state === "cancelled" && d.coveredBy !== undefined)
                return { type: "record", record: publicMetadataRecord(row) }
            const context = cleanupContext(op.context),
                settings = await gateMetadataDelivery(ctx, serverId, row)
            await metadataAutomation(ctx, serverId, context, d.channelId)
            if (op.type === "reserve") {
                await channelAnswered(ctx, settings, serverId, d.channelId)
                if (row.expiresAt <= now) fail(409, "Metadata observation expired")
                if (d.state === "reserved" && (d.batchId !== undefined || d.grant?.batchId !== undefined))
                    fail(409, "Metadata batch reservation cannot be reserved singly")
                if (
                    d.state === "reserved" &&
                    d.grant &&
                    d.claimedAt === undefined &&
                    d.grant.dispatchExpiresAt > now &&
                    d.moduleRevision === settings.revision
                ) {
                    if (!op.claimToken) return { type: "reserved", grant: d.grant }
                    const next = { ...d, claimedAt: now }
                    await saveAttempt(ctx, row, next, op.claimToken)
                    await metadataDelivery(ctx, row, next, { claimToken: op.claimToken })
                    return { type: "claimed", claimed: true, grant: d.grant }
                }
                if (
                    d.state !== "queued" &&
                    !(d.state === "failed" && d.noDispatch && !d.problem && d.generation < METADATA_ATTEMPTS)
                )
                    fail(409, "Metadata delivery cannot replay")
                const generation = d.state === "failed" ? metadataNumber(d.generation + 1) : d.generation
                const freshBinding = { ...binding, moduleRevision: settings.revision, generation }
                const grant = {
                    ...freshBinding,
                    botId: context.botId,
                    dispatchExpiresAt: now + METADATA_GRANT_MS,
                    nativeDeadlineMs: 5000 as const,
                    content: await metadataPostContent(ctx, settings, [row], now),
                    embed: row.presentation.embed,
                }
                const next: MetadataLogsDelivery = {
                    ...freshBinding,
                    state: "reserved",
                    nextCheckAt: grant.dispatchExpiresAt + METADATA_SETTLE_MS + 1,
                    grant,
                    ...(d.batchDisabled ? { batchDisabled: true as const } : {}),
                    ...(op.claimToken ? { claimedAt: now } : {}),
                }
                await saveAttempt(ctx, row, next, op.claimToken)
                await metadataDelivery(ctx, row, next, { claimToken: op.claimToken })
                return op.claimToken ? { type: "claimed", claimed: true, grant } : { type: "reserved", grant }
            }
            if (d.batchId !== undefined || d.grant?.batchId !== undefined)
                fail(409, "Metadata batch reservation cannot be claimed singly")
            if (
                d.state !== "reserved" ||
                !d.grant ||
                d.moduleRevision !== settings.revision ||
                d.grant.botId !== context.botId ||
                d.grant.dispatchExpiresAt <= now
            )
                fail(409, "Metadata grant expired or superseded")
            if (d.claimedAt !== undefined) return { type: "claimed", claimed: false, grant: d.grant }
            const next = { ...d, claimedAt: now }
            await saveAttempt(ctx, row, next, op.claimToken)
            await metadataDelivery(ctx, row, next, { claimToken: op.claimToken })
            return { type: "claimed", claimed: true, grant: d.grant }
        }
        if (op.type === "outcome") {
            if (
                !d.grant ||
                d.claimedAt === undefined ||
                row.claimToken !== op.claimToken ||
                typeof op.claimToken !== "string" ||
                !/^[a-f0-9]{32}$/.test(op.claimToken)
            )
                fail(409, "Metadata claim capability required")
            integer(op.observedAt, Math.max(0, d.claimedAt - 1000), now + 1000)
            const messageId = op.messageId === undefined ? undefined : requireId(op.messageId)
            if (op.outcome === "sent" && !messageId) fail(400, "Known metadata message required for sent outcome")
            if (messageId && d.messageId && d.messageId !== messageId) fail(409, "Metadata message identity changed")
            if (d.state !== "reserved") {
                if (!messageId || d.messageId) return { type: "record", record: publicMetadataRecord(row) }
                const next = { ...d, messageId }
                await saveAttempt(ctx, row, next)
                return { type: "record", record: await metadataDelivery(ctx, row, next) }
            }
            const aged = now > d.grant.dispatchExpiresAt + METADATA_SETTLE_MS,
                unsent = !aged && op.outcome === "failed" && op.unsent
            const next: MetadataLogsDelivery = {
                ...d,
                state: aged ? "uncertain" : (op.outcome as "sent" | "failed" | "uncertain"),
                ...(unsent ? { noDispatch: true as const } : {}),
                finishedAt: now,
                // A post stopped by a rate limit waits at least Retry-After (default 60s), so its tries do not all fall in one limit window
                nextCheckAt: unsent ? now + (op.retryAfterMs ?? 60000) : now,
                ...(messageId ? { messageId } : {}),
            }
            await saveAttempt(ctx, row, next)
            if (unsent) {
                // Nothing was sent, so the post goes back unclaimed. Its attempt keeps the claim, and the next try reserves a new generation
                const { claimedAt: _claimed, ...open } = next
                return { type: "record", record: await metadataDelivery(ctx, row, open, { claimToken: undefined }) }
            }
            await syncModerationCaseLogOutcome(ctx, row, next.state as "sent" | "failed" | "uncertain")
            return { type: "record", record: await metadataDelivery(ctx, row, next) }
        }
        fail(400, "Unknown metadata work operation")
    },
})
