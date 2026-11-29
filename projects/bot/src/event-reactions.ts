import type { EventsCardIndexEntry } from "@neonflux/contracts/events"
import type { Client, MessageReference, ReactionEmoji } from "@neontechspace/fluxerly/effect"
import { Clock, Effect } from "effect"
import { EventsStoreError, type EventsStore } from "./event-store.ts"
import { ComposerPermissionError, readEventsContext } from "./publishing-permissions.ts"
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
    emoji.id !== undefined
        ? undefined
        : emoji.name === eventRsvpEmojis.going
          ? "going"
          : emoji.name === eventRsvpEmojis.maybe
            ? "maybe"
            : emoji.name === eventRsvpEmojis["not-going"]
              ? "not-going"
              : undefined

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
function findEventCard(store: EventsStore, client: Client, serverId: string, messageId: string, channelId: string) {
    return Effect.gen(function* () {
        const index = cardIndex(client, serverId)
        const known = index.cards?.get(messageId)
        if (known) return known.cardChannelId === channelId ? known : undefined
        const now = yield* Clock.currentTimeMillis
        if (index.loaded && now - index.learnedAt < panelIndexTtlMs) return undefined
        const started = index.generation
        const cards = new Map<string, EventsCardIndexEntry>()
        let cursor: string | undefined
        do {
            const found = yield* store.work({
                serverId,
                operation: { type: "card-index", ...(cursor ? { cursor } : {}) },
            })
            if (found.type !== "card-index") return undefined
            for (const card of found.cards) cards.set(card.messageId, card)
            cursor = found.cursor
        } while (cursor)
        if (started === index.generation) {
            index.cards = cards
            index.loaded = true
            index.learnedAt = now
        }
        const entry = index.cards?.get(messageId) ?? cards.get(messageId)
        return entry && entry.cardChannelId === channelId ? entry : undefined
    })
}

/** Adds the bot's ✅, ❔ and ❌ to a published event card. Missing AddReactions never fails publication */
export function seedEventReactions(client: Client, message: MessageReference) {
    return Effect.forEach(
        eventRsvpChoices,
        (choice) =>
            client.messages
                .addReaction(message, eventRsvpEmojis[choice], { timeoutMs: 5000 })
                .pipe(Effect.catch(() => Effect.void)),
        { discard: true },
    )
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
    worker?: { notify: () => Effect.Effect<void> },
) {
    return withRoleMember(
        client,
        userId,
        Effect.gen(function* () {
            if (userId === (yield* readAuthenticatedBotId(client))) return false
            const message = { id: card.messageId, channelId: card.cardChannelId }
            const present: Record<EventReactionChoice, boolean> = {
                going: yield* targetedReactionPresent(client, message, eventRsvpEmojis.going, userId),
                maybe: yield* targetedReactionPresent(client, message, eventRsvpEmojis.maybe, userId),
                "not-going": yield* targetedReactionPresent(client, message, eventRsvpEmojis["not-going"], userId),
            }
            const held = eventRsvpChoices.filter((choice) => present[choice])
            if (added) {
                if (!present[emojiChoice]) return false
            } else if (held.length > 0) {
                // Member still holds another RSVP emoji (for example after switching ✅ -> ❌), so nothing clears
                return false
            }
            const refuse = added
                ? client.messages
                      .removeUserReaction(message, eventRsvpEmojis[emojiChoice], userId, { timeoutMs: 5000 })
                      .pipe(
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
                            return refuse
                        }
                        if (
                            error instanceof EventsStoreError &&
                            (error.status === 403 || error.status === 409 || error.status === 429)
                        )
                            return refuse
                        return Effect.fail(error)
                    }),
                )
            if (typeof result === "boolean") return false
            if (result.accepted && worker) yield* worker.notify()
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
    worker?: { notify: () => Effect.Effect<void> },
) {
    return Effect.gen(function* () {
        const choice = choiceOf(event.emoji)
        if (!choice || (event.guildId !== undefined && event.guildId !== serverId)) return
        if (event.userId === (yield* readAuthenticatedBotId(client))) return
        const card = yield* findEventCard(store, client, serverId, event.id, event.channelId)
        if (!card) return
        yield* applyEventCardReaction(store, serverId, client, card, event.userId, choice, added, worker)
    })
}
