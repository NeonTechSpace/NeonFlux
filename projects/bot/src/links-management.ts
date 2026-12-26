import { LINK_PLATFORM_NAMES, LINK_PLATFORMS, type LinkPreviewSettings } from "@neonflux/contracts/link-previews"
import { ChannelType, format, type BotEventContext } from "@neontechspace/fluxerly/effect"
import { Effect } from "effect"
import type { BotConfig } from "./config.ts"
import { readServerManager, replyPrefix, withPrefix } from "./general-settings.ts"
import { parsePreviewsCommand, previewsHelp, type PreviewsCommand } from "./links-command.ts"
import { LinkPreviewStoreError, type LinkPreviewStore } from "./links-store.ts"
import type { LinkPreviewRuntime } from "./links-worker.ts"
import { clip, commandHelp, notSetUp, onOff, replyCard, replyText } from "./reply-style.ts"
import { sourceTimestamp } from "./responses.ts"
import { SafetyPermissionError } from "./safety-permissions.ts"

const managersOnly = "Only the server owner or members with Manage community can manage link previews"
function describe(error: unknown) {
    if (error instanceof LinkPreviewStoreError) {
        if (error.status === 403) return managersOnly
        if (error.status === 409)
            return "Link previews changed on the website while this command ran. Check !previews and try again"
        if (error.status === 400) return "Check the previews command. Use !previews help"
        return "Link previews are unavailable right now. Try again shortly"
    }
    if (error instanceof SafetyPermissionError) return "Current permissions could not be read. Try again shortly"
    return "The previews command could not be completed"
}
const answered = (settings: LinkPreviewSettings) =>
    LINK_PLATFORMS.filter((platform) => settings.hosts[platform] !== null)
        .map((platform) => LINK_PLATFORM_NAMES[platform])
        .join(", ")
/** The setting a command changed, with its new value */
function change(command: Extract<PreviewsCommand, { type: "change" }>, settings: LinkPreviewSettings) {
    if (command.platform) {
        const host = settings.hosts[command.platform],
            name = LINK_PLATFORM_NAMES[command.platform]
        return host === null
            ? `${name} links get no answer now`
            : `${name} links now use ${host}${settings.enabled ? "" : ". Link previews are off, so turn them on with !previews on"}`
    }
    if (command.patch.ignoredChannelIds)
        return settings.ignoredChannelIds.length
            ? `Links in ${clip(settings.ignoredChannelIds.map(format.channelMention).join(", "), 1500)} get no answer now`
            : "Links in every channel get an answer now"
    return settings.enabled
        ? `Link previews are on for ${answered(settings) || "no platform yet, so choose a host with !previews host"}. NeonFlux answers a link only when Fluxer shows no preview for it`
        : "Link previews are off"
}

export function handlePreviewsCommand(
    store: LinkPreviewStore | undefined,
    runtime: LinkPreviewRuntime | undefined,
    config: BotConfig,
    args: readonly string[],
    context: BotEventContext<"messageCreate">,
) {
    const prefix = replyPrefix(config.serverId, context.message.guildId)
    const reply = (content: string) => replyText(context, withPrefix(content, prefix))
    return Effect.gen(function* () {
        const { message, client } = context,
            { serverId } = config
        if (message.guildId !== serverId) return
        if (!store || !runtime) {
            yield* reply(notSetUp("Link previews"))
            return
        }
        const command = parsePreviewsCommand(args)
        if ("error" in command) {
            yield* reply(command.error)
            return
        }
        if (command.type === "help") {
            yield* replyCard(context, serverId, commandHelp(prefix, "previews", previewsHelp))
            return
        }
        const { actor, manager } = yield* readServerManager(client, serverId, message.author.id)
        if (!manager) {
            yield* reply(managersOnly)
            return
        }
        if (command.type === "status") {
            const { settings } = yield* store.get({ serverId })
            yield* runtime.saved(settings)
            yield* replyCard(context, serverId, {
                title: "Link previews",
                fields: [
                    ["Status", onOff(settings.enabled)],
                    ...LINK_PLATFORMS.map(
                        (platform) =>
                            [LINK_PLATFORM_NAMES[platform], settings.hosts[platform] ?? "Left alone"] as const,
                    ),
                    [
                        "Ignored channels",
                        clip(settings.ignoredChannelIds.map(format.channelMention).join(", "), 1000) || "None",
                    ],
                ],
                footer: "The hosts belong to other people and may stop working. Another one can be chosen for each platform",
            })
            return
        }
        const ignored = command.patch.ignoredChannelIds
        if (ignored?.length) {
            // A category holds no messages, and one listing of the server's channels finds any
            const categories = (yield* client.channels.fetchAll(serverId, { timeoutMs: 5000 })).filter(
                (channel) => channel.type === ChannelType.Category && ignored.includes(channel.id),
            )
            if (categories.length) {
                yield* reply(
                    `A category holds no messages, so name the channels in it instead of ${categories.map((channel) => format.channelMention(channel.id)).join(", ")}`,
                )
                return
            }
        }
        const { settings } = yield* store.manage({
            serverId,
            originServerId: serverId,
            messageId: message.id,
            createdAt: yield* sourceTimestamp(message),
            actor,
            managerAuthorized: true,
            operation: { type: "settings", patch: command.patch },
        })
        yield* runtime.saved(settings)
        yield* reply(change(command, settings))
    }).pipe(
        Effect.catch((error) => reply(describe(error))),
        Effect.asVoid,
    )
}
