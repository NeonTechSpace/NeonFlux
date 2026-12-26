import { createContext, useContext } from "react"
import { resolveMentions } from "@neontechspace/fluxerly/core"

/** The names of the server's channels and roles by ID, so a change reads as a person knows it */
export const NamesContext = createContext<ReadonlyMap<string, string>>(new Map())
/** Shows the channels and roles in a reason the bot gave by the names of this page */
export function useNamed() {
    const names = useContext(NamesContext)
    return (text: string) =>
        text.replace(
            /<(#|@&)(\d+)>/g,
            (_, kind: string, id: string) => names.get(id) ?? (kind === "#" ? "#unknown-channel" : "@unknown-role"),
        )
}

type Named = readonly { id: string; name: string }[]
/** Lists that name channels and roles, such as the server's catalog */
export interface MentionNames {
    channels?: Named | undefined
    roles?: Named | undefined
}

/** Text from the bot or backend with its channel, role and member mentions shown as names, the way chat shows them. Channels and
 *  roles take their names from lists the dashboard already loaded, and a member, whose name the dashboard does not load, shows its ID */
export function mentionText(text: string, names: MentionNames = {}) {
    return resolveMentions(text, {
        channels: (id) => names.channels?.find((channel) => channel.id === id)?.name || "unknown-channel",
        roles: (id) => names.roles?.find((role) => role.id === id)?.name.replace(/^@/, "") || "unknown-role",
        users: (id) => id,
    })
}
