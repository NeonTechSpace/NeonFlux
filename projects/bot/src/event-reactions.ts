import { EVENTS_MISSED_PAGE, type EventsCardAnswer, type EventsCardIndexEntry } from "@neonflux/contracts/events"
import {
    errors,
    reactions,
    type Client,
    type MessageReference,
    type ReactionEmoji,
} from "@neontechspace/fluxerly/effect"
import { syncReactionsEffect } from "@neontechspace/fluxerly/panels"
import { Clock, Effect } from "effect"
import { refusedReason } from "./backend-http.ts"
import { tellWaiting } from "./event-seats.ts"
import { EventsStoreError, type EventsStore } from "./event-store.ts"
import { ComposerPermissionError, readEventsContext } from "./publishing-permissions.ts"
import { MISSED_REACTORS, readCardReactors } from "./card-reactors.ts"
import { contained } from "./contained.ts"
import { replyPrefix, withPrefix } from "./general-settings.ts"
import { explainRefusedReaction } from "./refused-reaction.ts"
import { panelIndexTtlMs } from "./role-panel-index.ts"
import { targetedReactionPresent } from "./role-permissions.ts"
import { withRoleMember } from "./roles.ts"
import { memberTimeout, readAuthenticatedBotId } from "./safety-permissions.ts"

/** The three reactions an event card offers: Going, Maybe and Not going */
export const eventRsvpEmojis = {
    going: "✅",
    maybe: "❔",
    "not-going": "❌",
} as const
export type EventReactionChoice = keyof typeof eventRsvpEmojis
const eventRsvpChoices: readonly EventReactionChoice[] = ["going", "maybe", "not-going"]
const choiceOf = (emoji: ReactionEmoji): EventReactionChoice | undefined =>
    eventRsvpChoices.find((choice) => reactions.matches(emoji, eventRsvpEmojis[choice]))

/** What reactions need of the events worker: To pass on that answers changed, and to read a card again later when one could not be recorded */
export interface EventReactionWorker {
    readonly notify: () => Effect.Effect<void>
    readonly later?: (cardMessageId: string, check: Effect.Effect<void, unknown>) => Effect.Effect<void>
}

// The posted cards of one server's open events, learned from publication and from the backend card-index.
// Reactions on any other message cost no member or backend read once loaded
type CardIndex = {
    cards?: Map<string, EventsCardIndexEntry>
    loaded: boolean
    learnedAt: number
    generation: number
}
const indexes = new WeakMap<Client, Map<string, CardIndex>>()
function cardIndex(client: Client, serverId: string) {
    let servers = indexes.get(client)
    if (!servers) indexes.set(client, (servers = new Map()))
    let index = servers.get(serverId)
    if (!index) servers.set(serverId, (index = { loaded: false, learnedAt: 0, generation: 0 }))
    return index
}
/** Remembers a newly published event card in memory so reactions on it work immediately */
export function rememberEventCard(client: Client, serverId: string, card: EventsCardIndexEntry) {
    const index = cardIndex(client, serverId)
    if (!index.cards) index.cards = new Map()
    index.cards.set(card.messageId, card)
    index.generation++
}
/** Removes one event's card entry from memory when the event is cancelled or forgotten */
export function forgetEventCard(client: Client, serverId: string, eventNo: number) {
    const index = cardIndex(client, serverId)
    if (index.cards)
        for (const [messageId, entry] of index.cards) if (entry.eventNo === eventNo) index.cards.delete(messageId)
    index.generation++
}
/** Forgets the learned event cards so the next RSVP reaction reads the card index again */
export function forgetEventCards(client: Client, serverId: string) {
    const index = cardIndex(client, serverId)
    delete index.cards
    index.loaded = false
    index.generation++
}
/** Reads every posted card of the server's open events and keeps them, unless one was posted or removed meanwhile */
function learnEventCards(store: EventsStore, client: Client, serverId: string) {
    return Effect.gen(function* () {
        const index = cardIndex(client, serverId),
            started = index.generation,
            now = yield* Clock.currentTimeMillis
        const cards = new Map<string, EventsCardIndexEntry>()
        let cursor: string | undefined
        do {
            const found = yield* store.work({
                serverId,
                operation: { type: "card-index", ...(cursor ? { cursor } : {}) },
            })
            if (found.type !== "card-index") break
            for (const card of found.cards) cards.set(card.messageId, card)
            cursor = found.cursor
        } while (cursor)
        if (started === index.generation) {
            index.cards = cards
            index.loaded = true
            index.learnedAt = now
        }
        return cards
    })
}
function findEventCard(store: EventsStore, client: Client, serverId: string, messageId: string, channelId: string) {
    return Effect.gen(function* () {
        const index = cardIndex(client, serverId)
        const known = index.cards?.get(messageId)
        if (known) return known.cardChannelId === channelId ? known : undefined
        const now = yield* Clock.currentTimeMillis
        if (index.loaded && now - index.learnedAt < panelIndexTtlMs) return undefined
        const cards = yield* learnEventCards(store, client, serverId)
        const entry = index.cards?.get(messageId) ?? cards.get(messageId)
        return entry && entry.cardChannelId === channelId ? entry : undefined
    })
}

/** Adds the bot's ✅, ❔ and ❌ to a published event card. Missing AddReactions never fails publication */
export function seedEventReactions(client: Client, message: MessageReference, choices = eventRsvpChoices) {
    return syncReactionsEffect(
        client,
        message.channelId,
        message.id,
        choices.map((choice) => eventRsvpEmojis[choice]),
        { existing: [], timeoutMs: 5000 },
    ).pipe(Effect.catch(() => Effect.void))
}

// When the bot itself last took the reactions off a card, so it does not answer its own clearing by putting them back
const cleared = new WeakMap<Client, Map<string, number>>(),
    OWN_CLEARING_MS = 30000
const clearedByBot = (client: Client, messageId: string, now: number) =>
    now - (cleared.get(client)?.get(messageId) ?? -Infinity) < OWN_CLEARING_MS
/**
 * Takes everyone's ✅, ❔ and ❌ off a card that moves on to its next date. Without Manage messages they stay, and only that is no failure.
 * Answers whether all of them are gone
 */
export function clearEventReactions(client: Client, message: MessageReference) {
    return Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        let cards = cleared.get(client)
        if (!cards) cleared.set(client, (cards = new Map()))
        for (const id of cards.keys()) if (!clearedByBot(client, id, now)) cards.delete(id)
        cards.set(message.id, now)
        for (const choice of eventRsvpChoices) {
            const kept = yield* client.messages
                .clearReaction(message, eventRsvpEmojis[choice], { timeoutMs: 5000 })
                .pipe(
                    Effect.as(false),
                    Effect.catch((error) =>
                        errors.inspect(error).status === 403
                            ? Effect.succeed(true)
                            : errors.isNotFound(error) && !errors.isNotFound(error, "message")
                              ? Effect.succeed(false)
                              : Effect.fail(error),
                    ),
                )
            if (kept) return false
        }
        return true
    })
}
/** Puts the bot's emojis back on an event card after someone cleared them. Only cards in memory are looked at */
export function restoreEventReactions(
    client: Client,
    serverId: string,
    message: MessageReference,
    emoji?: ReactionEmoji,
): Effect.Effect<void> {
    const choices = eventRsvpChoices.filter((choice) => !emoji || reactions.matches(emoji, eventRsvpEmojis[choice]))
    return Effect.gen(function* () {
        const card = cardIndex(client, serverId).cards?.get(message.id)
        if (!choices.length || card?.cardChannelId !== message.channelId) return
        if (clearedByBot(client, message.id, yield* Clock.currentTimeMillis)) return
        yield* seedEventReactions(client, message, choices)
    })
}

/**
 * Applies a member's reaction RSVP on a published event card. Uses read-only channel checks (ViewChannel and
 * ReadMessageHistory without SendMessages) so reactions work in read-only announcement channels while enforcing
 * timeout, quarantine, jail and verification rules
 */
function applyEventCardReaction(
    store: EventsStore,
    serverId: string,
    client: Client,
    card: EventsCardIndexEntry,
    userId: string,
    emojiChoice: EventReactionChoice,
    added: boolean,
    worker?: EventReactionWorker,
    /** The emojis the member holds, when they were just read. A member who reacted a while ago gets no note about a refusal */
    known?: readonly EventReactionChoice[],
) {
    return withRoleMember(
        client,
        userId,
        Effect.gen(function* () {
            if (userId === (yield* readAuthenticatedBotId(client))) return false
            const message = { id: card.messageId, channelId: card.cardChannelId }
            const held = known ? [...known] : []
            if (!known)
                for (const choice of eventRsvpChoices)
                    if (yield* targetedReactionPresent(client, message, eventRsvpEmojis[choice], userId))
                        held.push(choice)
            if (added) {
                if (!held.includes(emojiChoice)) return false
            } else if (held.length > 0) {
                // Member still holds another RSVP emoji (for example after switching ✅ -> ❌), so nothing clears
                return false
            }
            const refuse = (error?: EventsStoreError) =>
                added
                    ? client.messages
                          .removeUserReaction(message, eventRsvpEmojis[emojiChoice], userId, { timeoutMs: 5000 })
                          .pipe(
                              Effect.andThen(
                                  error && !known
                                      ? explainRefusedReaction(
                                            client,
                                            serverId,
                                            card.cardChannelId,
                                            userId,
                                            withPrefix(
                                                refusedReason(error) ?? "RSVPs do not count right now. Try again later",
                                                replyPrefix(serverId, serverId),
                                            ),
                                        )
                                      : Effect.void,
                              ),
                              Effect.catch(() => Effect.void),
                              Effect.as(false),
                          )
                    : Effect.succeed(false)
            // Read-only channel check (write: false) lets members RSVP in read-only announcement channels
            const context = yield* readEventsContext(client, serverId, userId, card.channelId, {
                staff: false,
                write: false,
                forum: "forum",
                cached: true,
            }).pipe(
                Effect.flatMap((value) =>
                    !value.member?.canView ||
                    !value.member.canReadHistory ||
                    !value.botAuthorized ||
                    memberTimeout(
                        client,
                        { communicationDisabledUntil: value.member.timeoutUntil },
                        value.observedAt,
                    ) !== "none"
                        ? Effect.fail(new ComposerPermissionError({ stage: "member" }))
                        : Effect.succeed(value),
                ),
            )
            const desired = added ? emojiChoice : "none"
            const result = yield* store
                .rsvp({
                    serverId,
                    context,
                    messageId: card.messageId,
                    createdAt: context.observedAt,
                    eventNo: card.eventNo,
                    choice: desired,
                    reaction: {
                        cardChannelId: card.cardChannelId,
                        ...(added ? {} : { removing: emojiChoice }),
                    },
                })
                .pipe(
                    Effect.catch((error) => {
                        if (error instanceof EventsStoreError && error.status === 404) {
                            forgetEventCards(client, serverId)
                            return refuse()
                        }
                        if (
                            error instanceof EventsStoreError &&
                            (error.status === 403 || error.status === 409 || error.status === 429)
                        )
                            return refuse(error)
                        return Effect.fail(error)
                    }),
                )
            if (typeof result === "boolean") return false
            if (result.accepted && worker) yield* worker.notify()
            if (result.accepted && result.rsvp?.allocation === "waitlist")
                yield* tellWaiting(store, client, serverId, userId, result.occurrence)
            if (added && (result.accepted || result.rsvp?.choice === emojiChoice)) {
                for (const other of held) {
                    if (other === emojiChoice) continue
                    yield* client.messages
                        .removeUserReaction(message, eventRsvpEmojis[other], userId, { timeoutMs: 5000 })
                        .pipe(Effect.catch(() => Effect.void))
                }
            }
            return result.accepted
        }).pipe(
            Effect.catchTag("ComposerPermissionError", () =>
                Effect.gen(function* () {
                    if (!added) return false
                    // Ignore other bots silently; remove an ineligible human member's added reaction
                    const cached = yield* client.members
                        .get({ guildId: serverId, userId })
                        .pipe(Effect.catch(() => Effect.succeed(undefined)))
                    if (cached?.isBot) return false
                    yield* client.messages
                        .removeUserReaction(
                            { id: card.messageId, channelId: card.cardChannelId },
                            eventRsvpEmojis[emojiChoice],
                            userId,
                            { timeoutMs: 5000 },
                        )
                        .pipe(Effect.catch(() => Effect.void))
                    return false
                }),
            ),
        ),
        `events:${serverId}`,
    )
}

/** A ✅, ❔ or ❌ added or removed on a message. Non-RSVP emojis and non-event messages cost no backend calls */
export function handleEventCardReaction(
    store: EventsStore,
    serverId: string,
    client: Client,
    event: MessageReference & { guildId?: string; userId: string; emoji: ReactionEmoji },
    added: boolean,
    worker?: EventReactionWorker,
) {
    return Effect.gen(function* () {
        const choice = choiceOf(event.emoji)
        if (!choice || (event.guildId !== undefined && event.guildId !== serverId)) return
        if (event.userId === (yield* readAuthenticatedBotId(client))) return
        const card = yield* findEventCard(store, client, serverId, event.id, event.channelId)
        if (!card) return
        yield* applyEventCardReaction(store, serverId, client, card, event.userId, choice, added, worker).pipe(
            // The reaction stays on the card, so the member would count on an answer nobody recorded
            Effect.tapError(
                () =>
                    worker?.later?.(
                        card.messageId,
                        followCard(store, serverId, client, card, { left: MISSED_REACTORS }, worker),
                    ) ?? Effect.void,
            ),
        )
    })
}

/** Follows the reactions on one card that the bot missed. budget is how many members it may still follow */
function followCard(
    store: EventsStore,
    serverId: string,
    client: Client,
    card: EventsCardIndexEntry,
    budget: { left: number },
    worker?: EventReactionWorker,
) {
    return Effect.gen(function* () {
        const readAt = yield* Clock.currentTimeMillis,
            message = { id: card.messageId, channelId: card.cardChannelId },
            reactors = yield* readCardReactors(client, message, Object.values(eventRsvpEmojis)),
            reactorsOf = (choice: EventReactionChoice) => reactors.get(eventRsvpEmojis[choice])!
        const held = new Map<string, EventReactionChoice[]>()
        for (const choice of eventRsvpChoices)
            for (const userId of reactorsOf(choice).users) held.set(userId, [...(held.get(userId) ?? []), choice])
        const single = [...held].flatMap(([userId, choices]): EventsCardAnswer[] =>
            choices.length === 1 ? [{ userId, choice: choices[0]! }] : [],
        )
        const bound = { eventNo: card.eventNo, messageId: card.messageId }
        for (let at = 0; at < single.length && budget.left > 0; at += EVENTS_MISSED_PAGE) {
            const page = single.slice(at, at + EVENTS_MISSED_PAGE),
                found = yield* store.work({
                    serverId,
                    operation: { type: "card-missed", ...bound, held: page, readAt },
                })
            if (found.type !== "card-missed") return
            for (const { userId, choice } of page) {
                if (!found.userIds.includes(userId) || budget.left-- <= 0) continue
                yield* contained(
                    applyEventCardReaction(store, serverId, client, card, userId, choice, true, worker, [choice]),
                    "A missed event reaction could not be recorded",
                )
            }
        }
        if (!eventRsvpChoices.some((choice) => reactorsOf(choice).complete)) return
        let cursor: string | undefined
        do {
            const found = yield* store.work({
                serverId,
                operation: { type: "card-answers", ...bound, ...(cursor ? { cursor } : {}) },
            })
            if (found.type !== "card-answers") return
            for (const { userId, choice } of found.answers) {
                if (held.has(userId) || !reactorsOf(choice).complete || budget.left-- <= 0) continue
                yield* contained(
                    applyEventCardReaction(store, serverId, client, card, userId, choice, false, worker),
                    "A missed event reaction could not be cleared",
                )
            }
            cursor = found.cursor
        } while (cursor && budget.left > 0)
    })
}

/**
 * Follows the reactions on event cards that changed while the bot could not see them, after a start or a lost connection. A member with one
 * emoji answers with it, and an answer whose reaction is gone is cleared. Someone with several emojis chooses again on their own
 */
export function followMissedEventReactions(
    store: EventsStore,
    serverId: string,
    client: Client,
    worker?: EventReactionWorker,
) {
    return Effect.gen(function* () {
        const budget = { left: MISSED_REACTORS }
        for (const card of (yield* learnEventCards(store, client, serverId)).values()) {
            if (budget.left <= 0) return
            yield* contained(
                followCard(store, serverId, client, card, budget, worker),
                "Missed reactions on an event card could not be read",
            )
        }
    })
}
