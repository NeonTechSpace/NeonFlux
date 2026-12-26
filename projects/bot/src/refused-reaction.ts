import { format, type Client } from "@neontechspace/fluxerly/effect"
import { Effect } from "effect"
import { contained, passingNote } from "./contained.ts"

/** How long the note that says why a reaction was taken back stays under its card */
export const refusedReactionNoteMs = 15000
/** Notes one channel shows at once, so a card that many people react to in the same moment never fills it */
const NOTES = 5
const shown = new WeakMap<Client, Map<string, Set<string>>>()

/** Tells a member under a card why their reaction was taken back. Someone who reacts again there while their note is still up gets no second one */
export function explainRefusedReaction(
    client: Client,
    serverId: string,
    channelId: string,
    userId: string,
    reason: string,
) {
    return Effect.suspend(() => {
        let channels = shown.get(client)
        if (!channels) shown.set(client, (channels = new Map()))
        const places = channels,
            key = `${serverId}:${channelId}`,
            notes = places.get(key) ?? new Set<string>()
        if (notes.has(userId) || notes.size >= NOTES) return Effect.void
        const gone = Effect.sync(() => {
            notes.delete(userId)
            if (!notes.size) places.delete(key)
        })
        notes.add(userId)
        places.set(key, notes)
        return contained(
            passingNote(
                client,
                channelId,
                {
                    content: `${format.userMention(userId)} ${reason}`,
                    allowedMentions: { users: [userId], roles: [], everyone: false },
                },
                refusedReactionNoteMs,
                undefined,
                undefined,
                gone,
            ).pipe(Effect.onError(() => gone)),
            "A member could not be told why a reaction was taken back",
        )
    })
}
