import type { EventsOccurrence } from "@neonflux/contracts/events"
import { AllowedMentions, type Client } from "@neontechspace/fluxerly/effect"
import { Clock, Effect } from "effect"
import { contained } from "./contained.ts"
import { eventSeatText, eventWaitingText } from "./event-render.ts"
import type { EventsStore } from "./event-store.ts"
import { serverLabel } from "./server-scope.ts"

/** A member who takes an answer back and gives it again hears of the waiting list at most once in this time */
const AGAIN_MS = 3600000
const told = new WeakMap<Client, Map<string, number>>()

const tell = (client: Client, userId: string, content: string) =>
    client.directMessages.send(userId, { content, allowedMentions: AllowedMentions.none }, { timeoutMs: 5000 })
const untold = "A member could not be told about their place in an event"

/** Tells a member by DM that their ✅ put them on the waiting list, since a reaction has no reply that could say so */
export function tellWaiting(
    store: EventsStore,
    client: Client,
    serverId: string,
    userId: string,
    date: Pick<EventsOccurrence, "eventNo" | "occurrenceNo" | "startsAt">,
) {
    return Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        let known = told.get(client)
        if (!known) told.set(client, (known = new Map()))
        for (const [key, at] of known) if (now - at >= AGAIN_MS) known.delete(key)
        const key = `${serverId} ${date.occurrenceNo} ${userId}`
        if (known.has(key)) return
        known.set(key, now)
        const found = yield* store.delivery({ serverId, operation: { type: "show", eventNo: date.eventNo } })
        if (found.type !== "event") return
        yield* tell(
            client,
            userId,
            eventWaitingText(found.event.title, yield* serverLabel(client, serverId), date.startsAt),
        )
    }).pipe((told) => contained(told, untold))
}

/** Tells a member by DM that a seat became free for them */
export const tellSeat = (
    client: Client,
    serverId: string,
    userId: string,
    { title, startsAt }: { title: string; startsAt: number },
) =>
    contained(
        serverLabel(client, serverId).pipe(
            Effect.flatMap((server) => tell(client, userId, eventSeatText(title, server, startsAt))),
        ),
        untold,
    )
