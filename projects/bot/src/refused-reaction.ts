import { format, type Client } from "@neontechspace/fluxerly/effect"
import { Effect } from "effect"
import { contained, passingNote } from "./contained.ts"

/** How long the note that says why a reaction was taken back stays under its card */
export const refusedReactionNoteMs = 15000
/** Notes one server shows at once, so a card that many people react to in the same moment never fills its channel */
const NOTES = 5
const shown = new WeakMap<Client, Map<string, Set<string>>>()

/** Tells a member under a card why their reaction was taken back. Someone who reacts again while their note is still there gets no second one */
export function explainRefusedReaction(
    client: Client,
    serverId: string,
    channelId: string,
    userId: string,
    reason: string,
) {
    return Effect.suspend(() => {
        let servers = shown.get(client)
        if (!servers) shown.set(client, (servers = new Map()))
        let found = servers.get(serverId)
        if (!found) servers.set(serverId, (found = new Set()))
        const notes = found
        if (notes.has(userId) || notes.size >= NOTES) return Effect.void
        const gone = Effect.sync(() => void notes.delete(userId))
        notes.add(userId)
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
