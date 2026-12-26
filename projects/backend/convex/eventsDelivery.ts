import {
    EVENTS_REMINDER_MENTIONS,
    EventsDeliveryRequest,
    type EventsDeliveryBinding,
    type EventsDeliveryGrant,
    type EventsDeliveryResult,
    type EventsThreadWork,
} from "@neonflux/contracts/events"
import { v } from "convex/values"
import { serviceMutation } from "./serviceGuard.ts"
import type { MutationCtx } from "./_generated/server.js"
import type { Doc } from "./_generated/dataModel.js"
import { renderEvent } from "./eventsDomain.ts"
import { serverPrefix } from "./generalSettings.ts"
import { defconHoldsAutomation } from "./schedulesStore.ts"
import { age, publicAttempt, reservePublishing } from "./publishing.ts"
import {
    eventAutomation,
    eventAutomationContext,
    eventCardChannel,
    eventRemindersOpen,
    eventRepeats,
    eventRow,
    eventSettings,
    lifecycle,
    mentionMembers,
    occurrenceRow,
    publicDelivery,
    publicEvent,
} from "./eventsStore.ts"
import { decode, fail, failedWith } from "./validation.ts"
async function bound(ctx: MutationCtx, serverId: string, b: EventsDeliveryBinding) {
    const id = ctx.db.normalizeId("eventDeliveries", b.deliveryId),
        row = id ? await ctx.db.get(id) : null
    if (
        !row ||
        row.serverId !== serverId ||
        row.eventNo !== b.eventNo ||
        row.occurrenceNo !== b.occurrenceNo ||
        row.revision !== b.revision ||
        row.offsetMinutes !== b.offsetMinutes
    )
        fail(409, "Event delivery binding changed")
    return row
}
const THREAD_BATCH = 10
// A repeat that still adds dates has not ended, even while its stored dates have
const eventOver = (event: Doc<"events">, now: number) =>
    event.state === "cancelled" || event.forgetting === true || (now >= (event.endsAt ?? 0) && !eventRepeats(event))
// An open discussion is looked at again when the stored dates end, or a minute later when they ended while the repeat goes on,
// by which time the retention chain has added the next date
const threadCheckAt = (event: Doc<"events">, now: number) => Math.max(event.endsAt ?? 0, now + 60000)
// Discussion threads follow the event. One starts on the card once it is sent, and the thread, or a forum post published with
// threads on, closes once the event ends or is cancelled. Rows with nothing left to do leave the due index here
async function dueThreads(ctx: MutationCtx, serverId: string, now: number) {
    const settings = await eventSettings(ctx, serverId)
    if (!settings?.enabled || (await defconHoldsAutomation(ctx, serverId))) return []
    const rows = await ctx.db
        .query("events")
        .withIndex("by_thread_due", (q) => q.eq("serverId", serverId).gte("threadDueAt", 0).lte("threadDueAt", now))
        .take(THREAD_BATCH)
    const work: EventsThreadWork[] = []
    for (const event of rows) {
        const base = { eventNo: event.eventNo, channelId: event.channelId, title: event.title },
            target = event.threadId ?? event.postId
        if (eventOver(event, now)) {
            if (target) work.push({ ...base, action: "close", threadId: target })
            else await ctx.db.patch(event._id, { threadDueAt: undefined })
        } else if (event.postId || event.threadId)
            await ctx.db.patch(event._id, { threadDueAt: threadCheckAt(event, now) })
        else {
            const post =
                event.cardPostNo !== undefined
                    ? await ctx.db
                          .query("publishingPosts")
                          .withIndex("by_server_post", (q) =>
                              q.eq("serverId", serverId).eq("postNo", event.cardPostNo!),
                          )
                          .unique()
                    : null
            if (settings.threads && post?.messageId && post.channelId === event.channelId)
                work.push({ ...base, action: "open", messageId: post.messageId })
            else await ctx.db.patch(event._id, { threadDueAt: undefined })
        }
    }
    return work
}
async function recordThread(
    ctx: MutationCtx,
    serverId: string,
    op: Extract<EventsDeliveryRequest["operation"], { type: "thread" }>,
    now: number,
) {
    const event = await eventRow(ctx, serverId, op.eventNo)
    if (op.outcome === "opened") {
        // A thread started on a message takes the message's ID
        const post =
            event.cardPostNo !== undefined
                ? await ctx.db
                      .query("publishingPosts")
                      .withIndex("by_server_post", (q) => q.eq("serverId", serverId).eq("postNo", event.cardPostNo!))
                      .unique()
                : null
        if (event.postId || event.threadId || !post?.messageId || op.threadId !== post.messageId)
            fail(409, "Event discussion changed")
        await ctx.db.patch(event._id, {
            threadId: post.messageId,
            threadDueAt: eventOver(event, now) ? now : threadCheckAt(event, now),
        })
    } else if (op.outcome === "closed") {
        if (!eventOver(event, now)) fail(409, "Event discussion still open")
        await ctx.db.patch(event._id, { threadDueAt: undefined })
    } else if (op.outcome === "deferred") {
        if (event.threadDueAt === undefined) return { type: "progress" as const, recorded: false }
        await ctx.db.patch(event._id, { threadDueAt: now + 60000 })
    } else fail(400, "Invalid event discussion outcome")
    return { type: "progress" as const, recorded: true }
}
/** The members a reminder mentions, those with a seat on its date, while the server wants reminders to mention them */
async function reminderMentions(ctx: MutationCtx, { serverId, eventNo, occurrenceNo }: Doc<"eventOccurrences">) {
    if ((await eventSettings(ctx, serverId))?.mentions === false) return []
    const going = await ctx.db
        .query("eventRsvps")
        .withIndex("by_queue", (q) =>
            q.eq("serverId", serverId).eq("eventNo", eventNo).eq("occurrenceNo", occurrenceNo).eq("allocation", "seat"),
        )
        .take(EVENTS_REMINDER_MENTIONS)
    return going.map((row) => row.userId)
}
const STATUS_PAGE = 10,
    WAITING_STATES = ["queued", "blocked", "reserved"] as const,
    ENDED_STATES = ["sent", "uncertain", "failed", "skipped"] as const
/**
 * One page of an event's reminders: First the ones still to come, soonest first, then the ones that are done, newest first. A change replaces
 * every waiting reminder, so the cancelled ones only repeat what it replaced and are left out
 */
async function reminderPage(
    ctx: MutationCtx,
    serverId: string,
    eventNo: number,
    cursor: Doc<"eventDeliveries"> | null,
): Promise<Doc<"eventDeliveries">[]> {
    const read = async (
        states: readonly Doc<"eventDeliveries">["state"][],
        order: "asc" | "desc",
        after: Doc<"eventDeliveries"> | null,
    ) => {
        const rows = []
        for (const state of states) {
            const reminders = () => ctx.db.query("eventDeliveries")
            // Reminders due at the same time follow in the order they were stored
            const tied = after
                ? await reminders()
                      .withIndex("by_event_due", (q) => {
                          const at = q
                              .eq("serverId", serverId)
                              .eq("eventNo", eventNo)
                              .eq("state", state)
                              .eq("dueAt", after.dueAt)
                          return order === "asc"
                              ? at.gt("_creationTime", after._creationTime)
                              : at.lt("_creationTime", after._creationTime)
                      })
                      .order(order)
                      .take(STATUS_PAGE + 1)
                : []
            const later = await reminders()
                .withIndex("by_event_due", (q) => {
                    const all = q.eq("serverId", serverId).eq("eventNo", eventNo).eq("state", state)
                    if (!after) return all
                    return order === "asc" ? all.gt("dueAt", after.dueAt) : all.lt("dueAt", after.dueAt)
                })
                .order(order)
                .take(STATUS_PAGE + 1)
            rows.push(...tied, ...later)
        }
        const sign = order === "asc" ? 1 : -1
        return rows.sort((a, b) => sign * (a.dueAt - b.dueAt || a._creationTime - b._creationTime))
    }
    const ended = cursor !== null && !WAITING_STATES.some((state) => state === cursor.state),
        waiting = ended ? [] : await read(WAITING_STATES, "asc", cursor)
    return waiting.length > STATUS_PAGE
        ? waiting
        : [...waiting, ...(await read(ENDED_STATES, "desc", ended ? cursor : null))]
}
export const delivery = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<EventsDeliveryResult> => {
        const input = decode(EventsDeliveryRequest, request),
            serverId = input.serverId
        const op = input.operation,
            now = Date.now()
        if (op.type === "thread") return recordThread(ctx, serverId, op, now)
        if (op.type === "list") {
            const queued = await ctx.db
                .query("eventDeliveries")
                .withIndex("by_due", (q) => q.eq("serverId", serverId).eq("state", "queued").lte("nextCheckAt", now))
                .take(20)
            const blocked = await ctx.db
                .query("eventDeliveries")
                .withIndex("by_due", (q) => q.eq("serverId", serverId).eq("state", "blocked").lte("nextCheckAt", now))
                .take(20)
            const reserved = await ctx.db
                .query("eventDeliveries")
                .withIndex("by_due_unclaimed", (q) =>
                    q
                        .eq("serverId", serverId)
                        .eq("state", "reserved")
                        .eq("claimedAt", undefined)
                        .lte("nextCheckAt", now),
                )
                .take(20)
            const selected = [...queued, ...blocked, ...reserved]
                    .sort((a, b) => a.nextCheckAt - b.nextCheckAt || a.dueAt - b.dueAt || a.eventNo - b.eventNo)
                    .slice(0, 20),
                active = []
            let open: boolean | undefined
            for (const row of selected) {
                if (row.claimedAt !== undefined) continue
                const attempt = row.attemptId ? await ctx.db.get(row.attemptId) : null
                if (attempt && (attempt.outcome !== "pending" || attempt.dispatchedAt !== undefined)) continue
                if (attempt && now >= attempt.dispatchExpiresAt) {
                    await age(ctx, attempt, now)
                    continue
                }
                if (now >= Math.min(row.dueAt + 300000, row.startsAt)) {
                    await ctx.db.patch(row._id, { state: "skipped" })
                    continue
                }
                if (row.dueAt > now) continue
                // Reminders wait while events are off or DEFCON is below 3, without any request. They stay due until
                // they may go out or their window ends, and the work dispatcher lists them only then
                open ??= await eventRemindersOpen(ctx, serverId)
                if (!open) continue
                active.push(publicDelivery(row))
            }
            // The same pass starts or closes due discussion threads
            const threads = await dueThreads(ctx, serverId, now)
            return { type: "deliveries", deliveries: active, ...(threads.length ? { threads } : {}) }
        }
        if (op.type === "status") {
            await eventRow(ctx, serverId, op.eventNo)
            const after =
                op.afterDeliveryId === undefined ? null : ctx.db.normalizeId("eventDeliveries", op.afterDeliveryId)
            if (op.afterDeliveryId !== undefined && !after) fail(400, "Invalid delivery cursor")
            const cursor = after && (await ctx.db.get(after))
            if (after && (!cursor || cursor.serverId !== serverId || cursor.eventNo !== op.eventNo))
                fail(400, "Invalid delivery cursor")
            const selected = await reminderPage(ctx, serverId, op.eventNo, cursor)
            const deliveries = []
            for (const row of selected.slice(0, STATUS_PAGE)) {
                const attempt = row.attemptId ? await ctx.db.get(row.attemptId) : null
                // One read back after an unknown outcome was sent after all
                const outcome = attempt?.resolution?.matched === "intended" ? "sent" : attempt?.outcome
                deliveries.push(publicDelivery(outcome && outcome !== "pending" ? { ...row, state: outcome } : row))
            }
            return {
                type: "deliveries",
                deliveries,
                ...(selected.length > STATUS_PAGE ? { nextAfterDeliveryId: selected[STATUS_PAGE - 1]!._id } : {}),
            }
        }
        if (op.type === "show") {
            return { type: "event", event: publicEvent(await eventRow(ctx, serverId, op.eventNo)) }
        }
        if (op.type !== "reserve" && op.type !== "defer") fail(400, "Invalid delivery operation")
        const b = op.binding,
            row = await bound(ctx, serverId, b)
        if (!["queued", "blocked", "reserved"].includes(row.state))
            return op.type === "defer"
                ? { type: "progress", recorded: false }
                : { type: "reservation", status: "terminal" }
        const event = await eventRow(ctx, serverId, row.eventNo)
        if (
            event.state === "cancelled" ||
            event.forgetting ||
            event.revision !== row.revision ||
            event.channelId !== row.channelId
        ) {
            await ctx.db.patch(row._id, { state: "cancelled" })
            return op.type === "defer"
                ? { type: "progress", recorded: true }
                : { type: "reservation", status: "cancelled" }
        }
        if (now >= Math.min(row.dueAt + 300000, row.startsAt)) {
            if (row.state !== "reserved") await ctx.db.patch(row._id, { state: "skipped" })
            return op.type === "defer"
                ? { type: "progress", recorded: true }
                : { type: "reservation", status: "skipped" }
        }
        if (op.type === "defer") {
            if (row.attemptId) return { type: "progress", recorded: false }
            await ctx.db.patch(row._id, { state: "blocked", nextCheckAt: now + 60000 })
            return { type: "progress", recorded: true }
        }
        const context = eventAutomationContext(op.context)
        if (row.attemptId) {
            const attempt = await ctx.db.get(row.attemptId)
            if (!attempt || attempt.consumer?.type !== "event" || attempt.consumer.deliveryId !== row._id)
                fail(503, "Reserved event attempt unavailable")
            if (attempt.outcome !== "pending" || attempt.dispatchedAt !== undefined)
                return { type: "reservation", status: "terminal" }
            const { outcome, createdAt, finishedAt, dispatchedAt, noDispatch, observation, resolution, ...grant } =
                publicAttempt(attempt)
            return { type: "reservation", status: "reserved", grant: grant as EventsDeliveryGrant }
        }
        if (now < row.dueAt || now < row.nextCheckAt) return { type: "reservation", status: "waiting" }
        const occurrence = await occurrenceRow(ctx, serverId, row.eventNo, row.occurrenceNo, row.revision)
        if (lifecycle({ ...occurrence.date, state: occurrence.state }) !== "open")
            return { type: "reservation", status: "cancelled" }
        try {
            await eventAutomation(ctx, serverId, context, eventCardChannel(event))
        } catch (error) {
            if (!failedWith(error, 403)) throw error
            await ctx.db.patch(row._id, { state: "blocked", nextCheckAt: now + 60000 })
            return { type: "reservation", status: "waiting" }
        }
        const reserved = await reservePublishing(ctx, {
            serverId,
            actorId: context.botId,
            botId: context.botId,
            channelId: eventCardChannel(event),
            sourceId: `event_timer_${row._id}`,
            source: { type: "event-timer", deliveryId: row._id, dueAt: row.dueAt },
            provenance: {
                type: "event",
                eventNo: event.eventNo,
                revision: event.revision,
                ...(event.template
                    ? { template: { name: event.template.name, revision: event.template.revision } }
                    : {}),
            },
            consumer: {
                type: "event",
                eventNo: event.eventNo,
                revision: event.revision,
                purpose: "reminder",
                occurrenceNo: occurrence.occurrenceNo,
                offsetMinutes: row.offsetMinutes,
                deliveryId: row._id,
            },
            content: mentionMembers(
                renderEvent(event, await serverPrefix(ctx, event.serverId), {
                    ...occurrence.date,
                    occurrenceNo: occurrence.occurrenceNo,
                }),
                await reminderMentions(ctx, occurrence),
            ),
            expiresAt: Math.min(now + 180000, row.dueAt + 300000, row.startsAt),
        })
        const attemptId = ctx.db.normalizeId("publishingAttempts", reserved.grant.attemptId)!
        await ctx.db.patch(row._id, { state: "reserved", postNo: reserved.post.postNo, attemptId })
        return { type: "reservation", status: "reserved", grant: reserved.grant as EventsDeliveryGrant }
    },
})
