import type { EventsCardWork, EventsWorkRequest } from "@neonflux/contracts/events"
import { AllowedMentions, errors, isThreadChannel, type Client } from "@neontechspace/fluxerly/effect"
import { Cause, Effect, Exit } from "effect"
import { warnFailure } from "./contained.ts"
import { EventsHandlingError } from "./event-management.ts"
import { clearEventReactions, forgetEventCard, seedEventReactions } from "./event-reactions.ts"
import type { EventsStore } from "./event-store.ts"
import { inputContent } from "./publishing.ts"

/** Cards one pass brings up to date. More follow with the next pass */
const CARDS_PER_PASS = 10

/**
 * Shows the next date on the card, or that the event was cancelled. With the next date the members' reactions go, since they answered the one
 * before. Without Manage messages they stay, and the card still moves on. Answers whether all of them are gone
 */
function changeCard(client: Client, card: EventsCardWork) {
    return Effect.gen(function* () {
        const message = { id: card.messageId, channelId: card.channelId },
            known = yield* client.channels.get(card.channelId)
        // An archived forum post takes no edits, so its creator reopens it first
        if (!known || isThreadChannel(known)) {
            const channel = yield* client.channels.fetch(card.channelId, { timeoutMs: 5000 })
            if (isThreadChannel(channel) && channel.archived)
                yield* client.threads.edit(channel.id, { archived: false }, { timeoutMs: 5000 })
        }
        const cleared = card.reset && (yield* clearEventReactions(client, message))
        yield* client.messages.edit(
            message,
            // Fluxer highlights every mention of an edit that leaves the setting out
            { ...inputContent(card.content), allowedMentions: AllowedMentions.none },
            { timeoutMs: 5000 },
        )
        if (cleared) yield* seedEventReactions(client, message)
        return cleared
    })
}

/**
 * Brings posted cards up to date: Those of repeats of which a date started, and those of cancelled events. Each is claimed before it is
 * changed, and doing it twice changes nothing, so one that failed is simply tried again later
 */
export function processEventCards(store: EventsStore, serverId: string, client: Client) {
    return Effect.gen(function* () {
        for (let changed = 0; changed < CARDS_PER_PASS; changed++) {
            const found = yield* store.work({ serverId, operation: { type: "card-claim" } })
            if (found.type !== "card-work") return yield* Effect.fail(new EventsHandlingError({ stage: "response" }))
            const card = found.card
            if (!card) return changed
            const done = (
                outcome: Extract<EventsWorkRequest["operation"], { type: "card-done" }>["outcome"],
                cleared = false,
            ) =>
                store.work({
                    serverId,
                    operation: {
                        type: "card-done",
                        eventNo: card.eventNo,
                        postNo: card.postNo,
                        generation: card.generation,
                        outcome,
                        cleared,
                    },
                })
            const result = yield* Effect.exit(changeCard(client, card))
            if (Exit.isSuccess(result)) {
                yield* done("shown", result.value)
                continue
            }
            if (Cause.hasInterrupts(result.cause)) return yield* Effect.failCause(result.cause)
            const gone = errors.isNotFound(Cause.squash(result.cause), "message")
            if (gone) forgetEventCard(client, serverId, card.eventNo)
            else
                yield* warnFailure(
                    "An event card could not be brought up to date. It is tried again later",
                    result.cause,
                )
            yield* done(gone ? "gone" : "failed")
        }
        return CARDS_PER_PASS
    })
}
