import { dashboardUrl } from "@neonflux/contracts/service"
import { ChannelType, Permissions, sortChannels, type Client, type GuildChannel } from "@neontechspace/fluxerly/effect"
import { Effect } from "effect"
import { code, postCard, type Card } from "./reply-style.ts"
import { readAuthenticatedBotId, readSafetyAuthority } from "./safety-permissions.ts"

export { dashboardUrl }

/** The note the bot posts once when it is added to a server */
export function installNote(serverId: string, prefix: string, websiteUrl: string | undefined, multi = false): Card {
    const page = dashboardUrl(websiteUrl, serverId, multi)
    return {
        title: "Thanks for adding NeonFlux",
        description: "A free bot for moderation, roles, tickets, welcome messages, leveling, events and more",
        fields: [
            ["Set it up", `${code(`${prefix}setup`)} shows what to do first`],
            ["Commands", `${code(`${prefix}help`)} lists them`],
            ...(page ? [["Dashboard", page] as const] : []),
        ],
    }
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
export function postServerNote(client: Client, serverId: string, note: Card | string) {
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
        const target = system && writable(system) ? system : sortChannels(channels.filter(writable))[0]
        if (!target) return
        if (typeof note === "string") yield* client.messages.send(target.id, { content: note }, { timeoutMs: 5000 })
        else yield* postCard(client, serverId, target.id, note)
    })
}
