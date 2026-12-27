import {
    FEED_ACCOUNT_HINTS,
    FEED_LIMIT,
    FEED_PROVIDERS,
    feedAccountKey,
    isGameStore,
    type FeedProvider,
} from "@neonflux/contracts/feeds"
import { followDestination } from "./follow-role.ts"

/** A followed account as a command names it: Its handle or display name, optionally after its service when two share a name */
export type FeedTarget = { name: string; provider?: FeedProvider }
export type FeedCommand =
    | { type: "help" }
    | { type: "status"; target?: FeedTarget }
    | { type: "remove"; target: FeedTarget }
    | { type: "test"; target: FeedTarget }
    | { type: "add"; provider: FeedProvider; accountId: string; channelId: string; roleId?: string | null }

export const feedHelp = [
    `!feed add bluesky <handle-or-link> #channel: Post a Bluesky account's new posts there, up to ${FEED_LIMIT} accounts. Run it again to move or restart its posts`,
    "!feed add epic|gog DE #free-games: Announce current and future free games for Germany. US is also available",
    "!feed add steam DE #free-games: Announce Steam games to keep. Optional trials and DLC are in Free games on the dashboard",
    "!feed add x <username-or-link> #channel: The same for an X account, where this NeonFlux has an X key",
    "!feed add <service> <name> #channel @role: The same, and each post mentions that role. Write none instead of a role to stop that",
    "!feed remove <name>: Stop following an account, named by its handle or display name. For a game store, name the store",
    "!feed status [name]: Which accounts this server follows, or one account's latest activity",
    "!feed test <name>: Post a test post now",
    "Own posts and quote posts go out. Reposts, replies and sensitive posts do not, and earlier social posts stay out",
].join("\n")

const isProvider = (value: string | undefined): value is FeedProvider =>
    (FEED_PROVIDERS as readonly string[]).includes(value ?? "")
const syntax = { error: "Check the feed command syntax. Use !feed help" }
function feedTarget(words: readonly string[]): FeedTarget | { error: string } {
    if (words.some((word) => /^<[@#]/.test(word))) return syntax
    const first = words[0]?.toLowerCase()
    if (isProvider(first) && words.length > 1) return { name: words.slice(1).join(" "), provider: first }
    // A server follows a game store for one country, so the store's name alone is enough
    return isProvider(first) && isGameStore(first) ? { name: "", provider: first } : { name: words.join(" ") }
}

export function parseFeedCommand(args: readonly string[]): FeedCommand | { error: string } {
    const verb = args[0]?.toLowerCase()
    if (verb === "help" && args.length === 1) return { type: "help" }
    if (!verb || (verb === "status" && args.length === 1)) return { type: "status" }
    if (verb === "add") {
        const provider = args[1]?.toLowerCase()
        if (!isProvider(provider))
            return { error: "Name the service first, such as !feed add bluesky <handle> #channel" }
        const destination = followDestination(args)
        if (args.length !== (destination?.count ?? 1) + 3) return syntax
        if (!destination) return { error: "Name the channel for the posts, such as !feed add bluesky <handle> #news" }
        const { channelId, roleId } = destination
        const accountId = feedAccountKey(provider, args[2]!)
        return accountId
            ? { type: "add", provider, accountId, channelId, ...(roleId !== undefined ? { roleId } : {}) }
            : { error: FEED_ACCOUNT_HINTS[provider] }
    }
    if ((verb !== "status" && verb !== "remove" && verb !== "test") || args.length < 2) return syntax
    const target = feedTarget(args.slice(1))
    return "error" in target ? target : { type: verb, target }
}
