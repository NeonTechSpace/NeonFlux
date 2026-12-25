import { STRUCTURE_CHANNELS } from "@neonflux/contracts/common"
import {
    isLinkHost,
    LINK_PLATFORM_NAMES,
    LINK_PLATFORMS,
    type LinkPlatform,
    type LinkPreviewSettingsPatch,
} from "@neonflux/contracts/link-previews"
import { commands } from "@neontechspace/fluxerly/effect"
import { argument } from "./command-arguments.ts"

export type PreviewsCommand =
    { type: "help" } | { type: "status" } | { type: "change"; patch: LinkPreviewSettingsPatch; platform?: LinkPlatform }

export const previewsHelp = [
    "!previews on|off: Answer X, TikTok, Instagram, Reddit and Bluesky links that show no preview with a link that does",
    "!previews: What is on, the preview hosts and the ignored channels",
    `!previews host ${LINK_PLATFORMS.join("|")} <host>|default|off: Choose the preview host of one platform, or leave its links alone`,
    "!previews ignore <#channels...>|none: Channels whose links get no answer, with their threads",
].join("\n")

export function parsePreviewsCommand(args: readonly string[]): PreviewsCommand | { error: string } {
    const verb = args[0]?.toLowerCase()
    if (!verb || (verb === "status" && args.length === 1)) return { type: "status" }
    if (verb === "help" && args.length === 1) return { type: "help" }
    if ((verb === "on" || verb === "off") && args.length === 1)
        return { type: "change", patch: { enabled: verb === "on" } }
    if (verb === "host" && args.length === 3) {
        const platform = LINK_PLATFORMS.find((name) => name === args[1]!.toLowerCase()),
            value = args[2]!.toLowerCase()
        if (!platform) return { error: `Name one of ${LINK_PLATFORMS.join(", ")}. Use !previews help` }
        if (value !== "default" && value !== "off" && !isLinkHost(value))
            return {
                error: `A preview host is a plain domain such as example.com, without https:// or a path, and not ${LINK_PLATFORM_NAMES[platform]}'s own`,
            }
        return { type: "change", platform, patch: { hosts: { [platform]: value === "off" ? null : value } } }
    }
    if (verb === "ignore" && args.length >= 2) {
        const values = args.slice(1),
            ids = values.map((value) => commands.parseArgument(value, argument.channel))
        if (values.length === 1 && values[0]!.toLowerCase() === "none")
            return { type: "change", patch: { ignoredChannelIds: [] } }
        if (ids.length <= STRUCTURE_CHANNELS && ids.every((id) => id !== undefined))
            return { type: "change", patch: { ignoredChannelIds: [...new Set(ids as string[])] } }
    }
    return { error: "Check the previews command. Use !previews help" }
}
