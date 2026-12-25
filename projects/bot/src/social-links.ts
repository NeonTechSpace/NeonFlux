import { linkPlatformOf, type LinkHosts, type LinkPlatform } from "@neonflux/contracts/link-previews"
import { parseFluxerMarkdown, type Embed, type FluxerMarkdownNode } from "@neontechspace/fluxerly/core"

/** One post a message links to. path is where its preview host serves the same post, and short marks a short link on its own subdomain */
export interface SocialLink {
    readonly platform: LinkPlatform
    /** The part of the address that names the post, which tells its preview from another link's */
    readonly id: string
    readonly path: string
    readonly subdomain?: string
}
/** A message gets one answer with at most this many links */
export const LINKS_PER_MESSAGE = 3
// Only a text that names one of the platforms is parsed, so ordinary messages cost one search
const quick = /\b(?:x|twitter|tiktok|instagram|reddit|bsky)\.(?:com|app)\/|\bredd\.it\//i

const post = (platform: LinkPlatform, id: string, path: string, subdomain?: string): SocialLink => ({
    platform,
    id,
    path,
    ...(subdomain ? { subdomain } : {}),
})
/** The post a link names, or undefined for a profile, a search and every other page, which previews say nothing useful about */
export function socialLink(href: string): SocialLink | undefined {
    let url: URL
    try {
        url = new URL(href)
    } catch {
        return
    }
    if (url.protocol !== "https:" || url.port || url.username || url.password) return
    const platform = linkPlatformOf(url.hostname),
        path = url.pathname
    const match = (pattern: RegExp) => pattern.exec(path)
    switch (platform) {
        case "x": {
            const found = match(/^\/(\w{1,20}|i\/web)\/status\/(\d{1,20})(?:\/|$)/)
            return found ? post(platform, found[2]!, `/${found[1]}/status/${found[2]}`) : undefined
        }
        case "tiktok": {
            const video = match(/^\/@([\w.]{1,40})\/(video|photo)\/(\d{1,25})(?:\/|$)/)
            if (video) return post(platform, video[3]!, `/@${video[1]}/${video[2]}/${video[3]}`)
            const shared = match(/^\/t\/(\w{5,20})(?:\/|$)/)
            if (shared) return post(platform, shared[1]!, `/t/${shared[1]}`)
            const short = /^(vm|vt)\./.exec(url.hostname),
                code = short && match(/^\/(\w{5,20})(?:\/|$)/)
            return code ? post(platform, code[1]!, `/${code[1]}`, short[1]) : undefined
        }
        case "instagram": {
            const found = match(/^\/(?:[\w.]{1,40}\/)?(p|reel|reels|tv)\/([\w-]{5,40})(?:\/|$)/)
            return found ? post(platform, found[2]!, `/${found[1]}/${found[2]}/`) : undefined
        }
        case "reddit": {
            if (url.hostname === "redd.it") {
                const short = match(/^\/(\w{4,12})\/?$/)
                return short ? post(platform, short[1]!, `/comments/${short[1]}`) : undefined
            }
            const shared = match(/^\/((?:r|u|user)\/[\w-]{1,40})\/s\/(\w{5,20})(?:\/|$)/)
            if (shared) return post(platform, shared[2]!, `/${shared[1]}/s/${shared[2]}`)
            const found = match(
                /^\/(?:((?:r|u|user)\/[\w-]{1,40})\/)?comments\/(\w{4,12})(\/[^/]{0,120}(?:\/\w{4,12})?)?\/?$/,
            )
            return found
                ? post(platform, found[2]!, `/${found[1] ? `${found[1]}/` : ""}comments/${found[2]}${found[3] ?? ""}`)
                : undefined
        }
        case "bluesky": {
            const found = match(/^\/profile\/([\w.:-]{3,100})\/post\/(\w{5,20})(?:\/|$)/)
            return found ? post(platform, found[2]!, `/profile/${found[1]}/post/${found[2]}`) : undefined
        }
        default:
            return
    }
}

/**
 * The posts a message's text links to in the open, and whether these are all of its links. Links in code, in spoilers and in angle
 * brackets, which is how a member asks for no preview, are left out
 */
export function findSocialLinks(content: string): { links: SocialLink[]; only: boolean } {
    if (!quick.test(content)) return { links: [], only: false }
    const found = new Map<string, SocialLink>()
    let others = 0
    const walk = (nodes: readonly FluxerMarkdownNode[]) => {
        for (const node of nodes) {
            if (node.type === "spoiler" || node.type === "inlineCode" || node.type === "codeBlock") continue
            if (node.type === "link") {
                const link = socialLink(node.href)
                if (link) found.set(`${link.platform}:${link.id}`, link)
                else others++
            } else if ("children" in node && node.children) walk(node.children)
        }
    }
    walk(parseFluxerMarkdown(content.replace(/<https?:\/\/[^\s<>]*>/gi, " ")))
    return { links: [...found.values()], only: others === 0 }
}

/** Where a post's preview is, or undefined while the server leaves its platform alone */
export function previewUrl(link: SocialLink, hosts: LinkHosts) {
    const host = hosts[link.platform]
    return host === null ? undefined : `https://${link.subdomain ? `${link.subdomain}.` : ""}${host}${link.path}`
}

// What the platforms show a visitor who is not signed in, instead of the post
const placeholder =
    /^(?:instagram|login\b.*|log in\b.*|tiktok\b.{0,30}make your day.*|tiktok|x|x\. it.s what.s happening.*|twitter|reddit\b.{0,40}|bluesky(?: social)?|just a moment.*|.{0,40}please wait for verification.*)$/i
/** Whether a preview shows something of the post: A picture, a video or text that is not the platform's sign-in page */
export const usefulEmbed = (embed: Embed) =>
    !placeholder.test((embed.title ?? "").trim()) &&
    Boolean(embed.image || embed.video || embed.description?.trim() || embed.children?.length)
/** Whether an embed previews this post. One without an address belongs to the message's only link */
export function embedOf(embed: Embed, link: SocialLink, count: number) {
    if (!embed.url) return count === 1
    try {
        const url = new URL(embed.url)
        return linkPlatformOf(url.hostname) === link.platform && (count === 1 || url.pathname.includes(link.id))
    } catch {
        return count === 1
    }
}
