import { Schema } from "effect"
import { Id, Ids, Millis, STRUCTURE_CHANNELS, origin } from "./common.ts"
import { ModerationActor } from "./shared.ts"

// Link previews, see docs/BOT.md#link-previews

export const LINK_PLATFORMS = ["x", "tiktok", "instagram", "reddit", "bluesky"] as const
export type LinkPlatform = (typeof LINK_PLATFORMS)[number]
/** Each platform as members know it */
export const LINK_PLATFORM_NAMES: Record<LinkPlatform, string> = {
    x: "X",
    tiktok: "TikTok",
    instagram: "Instagram",
    reddit: "Reddit",
    bluesky: "Bluesky",
}
/**
 * The hosts that repost a platform's pages with a preview, run by volunteers outside NeonFlux. They come and go, so a server can choose
 * another host for each platform, and a server that chose none follows this list in the next release
 */
export const LINK_HOST_DEFAULTS: Record<LinkPlatform, string> = {
    x: "fxtwitter.com",
    tiktok: "tnktok.com",
    instagram: "kkinstagram.com",
    reddit: "rxddit.com",
    bluesky: "fxbsky.app",
}
/** The platforms' own domains, whose subdomains count too. A preview host cannot be one of them, which would answer with the same link */
export const LINK_SOURCE_DOMAINS: Record<LinkPlatform, readonly string[]> = {
    x: ["x.com", "twitter.com"],
    tiktok: ["tiktok.com"],
    instagram: ["instagram.com"],
    reddit: ["reddit.com", "redd.it"],
    bluesky: ["bsky.app"],
}
export const LINK_HOST_LENGTH = 100
const onDomain = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`)
/** A lowercase domain name without a scheme, port or path, that is not one of the platforms' own */
export const isLinkHost = (value: string) =>
    value.length <= LINK_HOST_LENGTH &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(value) &&
    !Object.values(LINK_SOURCE_DOMAINS)
        .flat()
        .some((domain) => onDomain(value, domain))
/** The platform a host belongs to, or undefined */
export const linkPlatformOf = (host: string) =>
    LINK_PLATFORMS.find((platform) => LINK_SOURCE_DOMAINS[platform].some((domain) => onDomain(host, domain)))

const host = Schema.String.check(Schema.makeFilter(isLinkHost)),
    ignoredChannelIds = Ids(STRUCTURE_CHANNELS).check(Schema.isUnique())
/** The host each platform's links use, or null for a platform NeonFlux leaves alone */
export const LinkHosts = Schema.Struct({
    x: Schema.NullOr(host),
    tiktok: Schema.NullOr(host),
    instagram: Schema.NullOr(host),
    reddit: Schema.NullOr(host),
    bluesky: Schema.NullOr(host),
})
export type LinkHosts = typeof LinkHosts.Type
/** Links in ignoredChannelIds, and in their threads, get no answer */
export const LinkPreviewSettings = Schema.Struct({ enabled: Schema.Boolean, hosts: LinkHosts, ignoredChannelIds })
export type LinkPreviewSettings = typeof LinkPreviewSettings.Type
const change = Schema.optionalKey(Schema.NullOr(Schema.Union([host, Schema.Literal("default")])))
/** hosts changes only the platforms it names. default goes back to NeonFlux's own choice, and null turns a platform off */
export const LinkPreviewSettingsPatch = Schema.Struct({
    enabled: Schema.optionalKey(Schema.Boolean),
    hosts: Schema.optionalKey(
        Schema.Struct({ x: change, tiktok: change, instagram: change, reddit: change, bluesky: change }),
    ),
    ignoredChannelIds: Schema.optionalKey(ignoredChannelIds),
}).check(Schema.makeFilter((value) => Object.keys(value).length > 0))
export type LinkPreviewSettingsPatch = typeof LinkPreviewSettingsPatch.Type
export const LinkPreviewOperation = Schema.Struct({ type: Schema.Literal("settings"), patch: LinkPreviewSettingsPatch })
export type LinkPreviewOperation = typeof LinkPreviewOperation.Type
/** Chat changes carry the server manager's fresh native authority, like the prefix */
export const LinkPreviewManageRequest = Schema.Struct({
    ...origin,
    serverId: Id,
    messageId: Id,
    createdAt: Millis,
    actor: ModerationActor,
    managerAuthorized: Schema.Literal(true),
    operation: LinkPreviewOperation,
})
export type LinkPreviewManageRequest = typeof LinkPreviewManageRequest.Type
export const LinkPreviewGetRequest = Schema.Struct({ serverId: Id })
export type LinkPreviewGetRequest = typeof LinkPreviewGetRequest.Type
export const LinkPreviewResult = Schema.Struct({ settings: LinkPreviewSettings })
export type LinkPreviewResult = typeof LinkPreviewResult.Type
/** The dashboard view. defaults are the hosts a platform uses until the server chooses one */
export type LinkPreviewView = { settings: LinkPreviewSettings; defaults: Record<LinkPlatform, string> }
