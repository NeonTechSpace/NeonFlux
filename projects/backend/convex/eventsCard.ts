import type { EventsWorkRequest, EventsWorkResult } from "@neonflux/contracts/events"
import { canonicalPublishingContent } from "@neonflux/contracts/publishing-base"
import type { Doc } from "./_generated/dataModel.js"
import type { MutationCtx } from "./_generated/server.js"
import { renderEvent } from "./eventsDomain.ts"
import { eventCardDue, eventCardPost, eventRow, eventSettings, nextOpenOccurrence } from "./eventsStore.ts"
import { serverPrefix } from "./generalSettings.ts"
import { defconHoldsAutomation } from "./schedulesStore.ts"

/** How long the bot has for one card before it may be claimed again */
const CLAIM_MS = 60000
/** The longest wait between two tries of a card the bot could not change, such as one in a channel it lost access to */
const RETRY_MS = 6 * 3600000
/** Due cards one claim looks at, more than the events a server can have */
const DUE_CARDS = 60

/** Whether the bot is changing the event's card right now, so a second edit would find another text than it expects */
export const eventCardBusy = (event: Doc<"events">, now: number) => (event.cardWork?.claim?.expiresAt ?? 0) > now

/** What a due card has to show now, or when to look at it again, never without a time */
async function dueCard(ctx: MutationCtx, event: Doc<"events">, enabled: boolean, now: number) {
    const cancelled = event.state === "cancelled"
    if (event.forgetting || !event.calendar) return { at: undefined }
    // A card waits while events are off, except one of a cancelled event
    if (!enabled && !cancelled) return undefined
    if (eventCardBusy(event, now)) return { at: event.cardWork!.claim!.expiresAt }
    const post = await eventCardPost(ctx, event)
    if (!post) return { at: undefined }
    const attempt = post.attemptId ? await ctx.db.get(post.attemptId) : null
    if (attempt?.outcome === "pending") return { at: now + CLAIM_MS }
    if (attempt?.unresolved) return { at: now + 3600000 }
    if (!cancelled) {
        const at = await eventCardDue(ctx, event, now)
        if (at === undefined || at > now) return { at }
    }
    const next = cancelled ? undefined : await nextOpenOccurrence(ctx, event)
    return { post, next }
}

/**
 * Claims the next posted card that shows an earlier date of its repeat, or an event cancelled since. The reactions on a card answer the date it
 * shows, so with the next date they go, and the answers they gave stay
 */
export async function claimEventCard(ctx: MutationCtx, serverId: string, now: number): Promise<EventsWorkResult> {
    if (await defconHoldsAutomation(ctx, serverId)) return { type: "card-work" }
    const enabled = (await eventSettings(ctx, serverId))?.enabled === true
    const events = await ctx.db
        .query("events")
        .withIndex("by_card_due", (q) => q.eq("serverId", serverId).gte("cardDueAt", 0).lte("cardDueAt", now))
        .take(DUE_CARDS)
    for (const event of events) {
        const due = await dueCard(ctx, event, enabled, now)
        if (!due) continue
        if (!("post" in due) || !due.post) {
            await ctx.db.patch(event._id, { cardDueAt: due.at })
            continue
        }
        const { post, next } = due,
            { fresh, ...known } = event.cardWork ?? {},
            content = renderEvent(event, await serverPrefix(ctx, serverId), undefined, next?.date, !next)
        await ctx.db.patch(event._id, {
            cardDueAt: now + CLAIM_MS,
            cardWork: {
                ...known,
                // From now on a reaction can be gone without its member taking the answer back
                ...(next ? { clearedAt: now + CLAIM_MS } : fresh === undefined ? {} : { fresh }),
                claim: {
                    expiresAt: now + CLAIM_MS,
                    generation: post.generation,
                    content,
                    ...(next ? { occurrenceNo: next.occurrenceNo } : {}),
                },
            },
        })
        return {
            type: "card-work",
            card: {
                eventNo: event.eventNo,
                postNo: post.postNo,
                generation: post.generation,
                channelId: post.channelId,
                messageId: post.messageId!,
                content,
                reset: !!next,
            },
        }
    }
    return { type: "card-work" }
}

/** Records what became of a claimed card. The text it shows now is what a later change of the event expects to find */
export async function finishEventCard(
    ctx: MutationCtx,
    serverId: string,
    op: Extract<EventsWorkRequest["operation"], { type: "card-done" }>,
    now: number,
): Promise<EventsWorkResult> {
    const event = await eventRow(ctx, serverId, op.eventNo),
        { claim, ...work } = event.cardWork ?? {},
        post = await eventCardPost(ctx, event)
    if (!claim || event.cardPostNo !== op.postNo || claim.generation !== op.generation)
        return { type: "progress", recorded: false }
    if (op.outcome === "gone") {
        await ctx.db.patch(event._id, { cardDueAt: undefined, cardWork: { ...work, gone: true } })
        return { type: "progress", recorded: true }
    }
    if (op.outcome === "failed") {
        const tries = (work.tries ?? 0) + 1
        await ctx.db.patch(event._id, {
            cardDueAt: now + Math.min(RETRY_MS, CLAIM_MS * 2 ** Math.min(tries - 1, 10)),
            cardWork: { ...work, tries },
        })
        return { type: "progress", recorded: true }
    }
    if (post && post.generation === claim.generation)
        await ctx.db.patch(post._id, {
            confirmedContent: claim.content,
            confirmedCanonicalContent: canonicalPublishingContent(claim.content),
            updatedAt: now,
        })
    const { tries, ...kept } = work,
        cardWork =
            claim.occurrenceNo === undefined
                ? kept
                : {
                      occurrenceNo: claim.occurrenceNo,
                      clearedAt: now,
                      // Only a card without reactions from before says for sure which date the ones on it answer
                      ...(op.cleared ? { fresh: true } : {}),
                  }
    await ctx.db.patch(event._id, {
        cardWork,
        // An event cancelled while its card moved on still has to say so
        cardDueAt:
            event.state === "cancelled"
                ? claim.occurrenceNo === undefined
                    ? undefined
                    : now
                : await eventCardDue(ctx, { ...event, cardWork }, now),
    })
    return { type: "progress", recorded: true }
}
