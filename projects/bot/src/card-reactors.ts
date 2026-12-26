import { reactions, type Client, type MessageReference } from "@neontechspace/fluxerly/effect"
import { Effect } from "effect"

/** Pages of 100 people read for one emoji of one card */
const REACTOR_PAGES = 5
/** Members whose missed reaction one check follows, over all cards of a kind, so a long outage never fills the start with requests */
export const MISSED_REACTORS = 100

export interface CardReactors {
    /** The people who hold the emoji, without bots */
    readonly users: ReadonlySet<string>
    /** Everyone was read, and the bot's own reaction is still there. Without that one, someone cleared the emoji, which says nothing about a single member */
    readonly complete: boolean
}

/** Reads who holds each of a card's emojis now. An emoji that only the bot holds costs no request beyond the message itself */
export function readCardReactors(client: Client, message: MessageReference, emojis: readonly string[]) {
    return Effect.gen(function* () {
        const card = yield* client.messages.fetch(message, { timeoutMs: 5000 })
        const found = new Map<string, CardReactors>()
        for (const emoji of emojis) {
            const row = card.reactions?.find((entry) => reactions.matches(entry.emoji, emoji)),
                users = new Set<string>()
            let after: string | undefined,
                more = (row?.count ?? 0) > (row?.me ? 1 : 0)
            for (let page = 0; more && page < REACTOR_PAGES; page++) {
                const read = yield* client.messages.fetchReactionUsers(
                    message,
                    emoji,
                    { limit: 100, ...(after ? { after } : {}) },
                    { timeoutMs: 5000 },
                )
                for (const user of read.items) if (!user.isBot) users.add(user.id)
                after = read.nextAfter ?? undefined
                more = read.hasMore && after !== undefined
            }
            found.set(emoji, { users, complete: row?.me === true && !more })
        }
        return found
    })
}
