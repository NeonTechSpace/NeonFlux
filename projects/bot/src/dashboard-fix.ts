import { format, type Client } from "@neontechspace/fluxerly/effect"
import { Effect } from "effect"
import { fixSentence, labelList, permissionNames } from "./permission-fix.ts"
import { postChannel } from "./publishing-permissions.ts"
import { channelPermissionInput, readSafetyAuthority } from "./safety-permissions.ts"

/** What a feature needs in the channel a form names. Without it, NeonFlux only has to see the channel */
export interface ChannelNeeds {
    readonly permissions: bigint
    /** The member whose permissions the feature checks as well */
    readonly member?: "actor" | "admin"
    /** A forum or media channel works too */
    readonly forum?: boolean
}

/**
 * Says what is wrong with the channel a dashboard form names, read again after its request failed without a reason. Without it the
 * website could only say to try again, which never helps against a missing permission. Undefined when the channel is not the problem
 */
export function channelFix(client: Client, serverId: string, userId: string, channelId: string, needs?: ChannelNeeds) {
    const channel = format.channelMention(channelId)
    return readSafetyAuthority(client, serverId, userId, { channelId }).pipe(
        Effect.map((authority) => {
            if (!needs) return undefined
            if (!postChannel(authority.channel, needs.forum ? "forum" : false))
                return `${channel} does not work for this. Choose a text or announcement channel${needs.forum ? ", or a forum" : ""}`
            const lacking = (member: typeof authority.bot) =>
                permissionNames(
                    needs.permissions &
                        ~client.permissions.calculate({
                            guild: authority.guild,
                            member,
                            roles: authority.roles,
                            ...channelPermissionInput(authority),
                        }),
                )
            const missing = lacking(authority.bot)
            if (missing.length) return fixSentence({ permissions: missing, channelId })
            if (!needs.member) return undefined
            if (needs.member === "admin" && !authority.isOwner && !authority.isAdmin)
                return "The admin named in the form must be the server owner or an Administrator"
            const theirs = lacking(authority.actor)
            return theirs.length
                ? `${needs.member === "admin" ? "The admin named in the form needs" : "You need"} ${labelList(theirs)} in ${channel}`
                : undefined
        }),
        Effect.catch((error) =>
            Effect.succeed(
                error.operation === "channel" && (error.notFound || error.status === 403)
                    ? `NeonFlux cannot see ${channel}. If the channel still exists, allow View channel for the NeonFlux role in it`
                    : undefined,
            ),
        ),
        // A pause or an outage while looking for the reason must not hold up the answer
        Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.succeed(undefined) }),
    )
}
