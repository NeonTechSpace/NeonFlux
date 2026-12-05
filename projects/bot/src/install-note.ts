import { ChannelType, Permissions, type Client, type GuildChannel } from "@neontechspace/fluxerly/effect"
import { Effect } from "effect"
import { code } from "./reply-style.ts"
import { readAuthenticatedBotId, readSafetyAuthority } from "./safety-permissions.ts"

/** The server's dashboard address, or one section of it, or undefined while the bot knows no website */
export function dashboardUrl(
    websiteUrl: string | undefined,
    serverId: string,
    multi = false,
    section?: string,
): string | undefined {
    if (!websiteUrl) return undefined
    const origin = new URL(websiteUrl).origin
    if (multi) return section ? `${origin}/servers/${serverId}/${section}` : `${origin}/servers/${serverId}`
    return section ? `${origin}/${section}` : origin
}

/** The note the bot posts once when it is added to a server */
export function installNote(serverId: string, prefix: string, websiteUrl: string | undefined, multi = false) {
    const page = dashboardUrl(websiteUrl, serverId, multi)
    return [
        "Thanks for adding NeonFlux, a free bot for moderation, roles, tickets, welcome messages, leveling, events and more",
        `Send ${code(`${prefix}help`)} to see the commands you can use, and ${code(`${prefix}setup`)} to see what to set up next`,
        ...(page ? [`Configure it on the dashboard: ${page}`] : []),
    ].join("\n")
}

/** Post the note in the system channel if the bot may send there, otherwise in the first text channel it can send in, otherwise nowhere */
export const postInstallNote = (
    client: Client,
    serverId: string,
    prefix: string,
    websiteUrl: string | undefined,
    multi = false,
) => postServerNote(client, serverId, installNote(serverId, prefix, websiteUrl, multi))
/** A note for the server's staff, posted where the install note goes */
export function postServerNote(client: Client, serverId: string, content: string) {
    return Effect.gen(function* () {
        const { guild, roles, bot } = yield* readSafetyAuthority(
            client,
            serverId,
            yield* readAuthenticatedBotId(client),
        )
        const channels = yield* client.channels.fetchAll(serverId, { timeoutMs: 5000 })
        const needed = Permissions.ViewChannel | Permissions.SendMessages
        const writable = (channel: GuildChannel) =>
            channel.type === ChannelType.Text &&
            (client.permissions.calculate({ guild, member: bot, roles, channel }) & needed) === needed
        const system = channels.find((channel) => channel.id === guild.systemChannelId)
        const target =
            system && writable(system)
                ? system
                : channels
                      .filter(writable)
                      .sort(
                          (a, b) => (a.position ?? 0) - (b.position ?? 0) || (BigInt(a.id) < BigInt(b.id) ? -1 : 1),
                      )[0]
        if (target) yield* client.messages.send(target.id, { content }, { timeoutMs: 5000 })
    })
}
