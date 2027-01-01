import {
    METADATA_CHANNEL_LIMIT,
    METADATA_JOIN_PINGS,
    type MetadataLogsCategory,
    type MetadataLogsConfigurationOperation,
    type MetadataLogsQueryOperation,
    type MetadataLogsManageOperation,
    metadataCategories as metadataLogCategories,
    metadataGroupCategories as metadataLogGroupCategories,
    metadataEventSelectors as metadataLogEventSelectors,
    metadataEventLabel,
} from "@neonflux/contracts/metadata-logs"
import { commands } from "@neontechspace/fluxerly/effect"
import { argument } from "./command-arguments.ts"

export { metadataLogCategories, metadataLogGroupCategories, metadataLogEventSelectors, metadataEventLabel }
const categoryAliases: Record<string, MetadataLogsCategory> = {
    "bot-config": "settings",
    settings: "settings",
    moderation: "moderation",
    security: "security",
    "bot-health": "operations",
    operations: "operations",
    messages: "messages",
    members: "membership",
    membership: "membership",
    server: "resources",
    resources: "resources",
    voice: "voice",
}
function parseCategoryAlias(word: string | undefined): MetadataLogsCategory | undefined {
    if (!word) return undefined
    return categoryAliases[word.toLowerCase()]
}
// Case, spacing and a name's colon aside, so audit member kicked is Audit: Member kicked. Codes keep theirs, as in audit-entry:20.
// No name or code holds a mention or a channel ID, so a channel or owner never joins one
const selectorKey = (text: string) =>
    text
        .toLowerCase()
        .replace(/:(?!\d)/g, " ")
        .replace(/\s+/g, " ")
        .trim()
const selectorNames = new Map(
    metadataLogEventSelectors.flatMap(
        (selector) =>
            [
                [selectorKey(selector), selector],
                [selectorKey(metadataEventLabel(selector)), selector],
            ] as const,
    ),
)
/** The event typed as its code or its plain name, which may span several words */
const selectorOf = (words: readonly string[]) =>
    words.length ? selectorNames.get(selectorKey(words.join(" "))) : undefined
/** A configuration change as typed in chat. The bot reads its revision right before the write */
type Unrevised<T> = T extends { type: "routes-batch" }
    ? never
    : T extends unknown
      ? Omit<T, "expectedRevision" | "recipientOwner">
      : never
// A route's owner may be left out, and the sender owns it then
type Owned<T> = T extends { type: "route" | "event-route" } ? Omit<T, "ownerId"> & { ownerId?: string } : T
export type MetadataLogChange = Owned<Unrevised<MetadataLogsConfigurationOperation>>
/** Channels added to or removed from the listed or the excluded channels, applied to the lists read right before the write */
export type MetadataLogChannelEdit = {
    type: "channel-list"
    list: "listed" | "excluded"
    add: boolean
    channelIds: string[]
}
/** A private report. Status, categories and overrides all read the settings */
export type MetadataLogCommand =
    | { type: "query"; operation: MetadataLogsQueryOperation; next?: true; view?: "categories" | "overrides" }
    | {
          type: "manage"
          operation:
              MetadataLogChange | MetadataLogChannelEdit | Extract<MetadataLogsManageOperation, { type: "forget" }>
      }
    | { type: "reconcile"; recordNo: number }
    | { type: "help" }
export type MetadataLogParse = MetadataLogCommand | { error: string }
const ids = (v: string | undefined) =>
    v?.toLowerCase() === "none" ? [] : v?.split(",").map((id) => commands.parseArgument(id, argument.channel))
export const isMetadataLogCommand = (args: readonly string[]) =>
    ["metadata", "events", "delivery", "counters"].includes(args[0]?.toLowerCase() ?? "")
export function parseMetadataLogCommand(args: readonly string[]): MetadataLogParse {
    const error = { error: "Check values. Use !logs metadata help" }
    const subcommand = args[0]?.toLowerCase(),
        verb = args[1]?.toLowerCase(),
        third = args[2]?.toLowerCase(),
        last = args.at(-1)?.toLowerCase()
    const recordNo = commands.parseArgument(args[2], argument.positive)
    if (subcommand === "counters") return args.length === 1 ? { type: "query", operation: { type: "counters" } } : error
    if (subcommand === "events") {
        if ((verb ?? "list") === "list" && (args.length <= 2 || (args.length === 3 && third === "next")))
            return { type: "query", operation: { type: "list" }, ...(args[2] ? { next: true as const } : {}) }
        if (verb === "show" && args.length === 3 && recordNo)
            return { type: "query", operation: { type: "show", recordNo } }
        return error
    }
    if (subcommand === "delivery")
        return verb === "show" && args.length === 3 && recordNo
            ? { type: "query", operation: { type: "show", recordNo } }
            : verb === "reconcile" && args.length === 3 && recordNo
              ? { type: "reconcile", recordNo }
              : error
    if (subcommand !== "metadata") return error
    if ((verb === undefined || verb === "help") && args.length <= 2) return { type: "help" }
    if (verb === "status" && args.length === 2) return { type: "query", operation: { type: "settings" } }
    if (verb === "categories" && args.length === 2)
        return { type: "query", operation: { type: "settings" }, view: "categories" }
    if (verb === "overrides" && (args.length === 2 || (args.length === 3 && third === "next")))
        return {
            type: "query",
            operation: { type: "settings" },
            view: "overrides",
            ...(args[2] ? { next: true as const } : {}),
        }
    if (verb === "module" && args.length === 3 && ["on", "off"].includes(third!))
        return { type: "manage", operation: { type: "module", enabled: third === "on" } }
    if (verb === "webhook-posts" && args.length === 3 && ["on", "off"].includes(third!))
        return { type: "manage", operation: { type: "webhook-posts", enabled: third === "on" } }
    if (verb === "join-pings" && args.length >= 3) {
        if (args.length === 3 && (third === "none" || third === "off"))
            return { type: "manage", operation: { type: "join-pings", userIds: [], roleIds: [] } }
        const userIds: string[] = [],
            roleIds: string[] = []
        for (const word of args.slice(2)) {
            const roleId = word.startsWith("<@&") ? commands.parseArgument(word, argument.role) : undefined,
                userId = roleId ? undefined : commands.parseArgument(word, argument.user)
            if (roleId) roleIds.push(roleId)
            else if (userId) userIds.push(userId)
            else
                return {
                    error: "Mention each member and role to notify, such as !logs metadata join-pings @Jo @Staff, or use none",
                }
        }
        if (Math.max(userIds.length, roleIds.length) > METADATA_JOIN_PINGS)
            return {
                error: `A new member can notify up to ${METADATA_JOIN_PINGS} members and ${METADATA_JOIN_PINGS} roles`,
            }
        return {
            type: "manage",
            operation: { type: "join-pings", userIds: [...new Set(userIds)], roleIds: [...new Set(roleIds)] },
        }
    }
    const rawCategory = third
    const category = parseCategoryAlias(rawCategory)
    // Legacy "audit" category maps to the audit-entry catchall event route
    if (verb === "clear" && args.length === 3 && rawCategory === "audit")
        return { type: "manage", operation: { type: "event-clear", eventType: "audit-entry" } }
    // The event is every word between the verb and the fixed words after it
    const inherited = verb === "inherit" ? selectorOf(args.slice(2)) : undefined
    if (inherited) return { type: "manage", operation: { type: "event-clear", eventType: inherited } }
    const silenced = verb === "event" && last === "off" ? selectorOf(args.slice(2, -1)) : undefined
    if (silenced) return { type: "manage", operation: { type: "event-route", eventType: silenced, enabled: false } }
    // The owner form comes first. An event name never holds an ID or a mention, so both forms cannot match
    if (verb === "event" && last === "on")
        for (const owned of [true, false]) {
            const end = owned ? -3 : -2,
                routed = args.length >= (owned ? 6 : 5) ? selectorOf(args.slice(2, end)) : undefined,
                channelId = commands.parseArgument(args.at(end), argument.channel),
                ownerId = owned ? commands.parseArgument(args.at(-2), argument.user) : undefined
            if (routed && channelId && (!owned || ownerId))
                return {
                    type: "manage",
                    operation: {
                        type: "event-route",
                        eventType: routed,
                        enabled: true,
                        channelId,
                        ...(ownerId ? { ownerId } : {}),
                    },
                }
        }
    const routeChannelId = commands.parseArgument(args[3], argument.channel),
        routeOwnerId = args.length === 6 ? commands.parseArgument(args[4], argument.user) : undefined
    if (
        verb === "route" &&
        rawCategory === "audit" &&
        (args.length === 5 || (args.length === 6 && routeOwnerId)) &&
        routeChannelId &&
        ["on", "off"].includes(last!)
    ) {
        const enabled = last === "on"
        return {
            type: "manage",
            operation: enabled
                ? {
                      type: "event-route",
                      eventType: "audit-entry",
                      enabled: true,
                      channelId: routeChannelId,
                      ...(routeOwnerId ? { ownerId: routeOwnerId } : {}),
                  }
                : { type: "event-route", eventType: "audit-entry", enabled: false },
        }
    }
    if (verb === "clear" && args.length === 3 && category)
        return { type: "manage", operation: { type: "clear", category } }
    if (
        verb === "route" &&
        (args.length === 5 || (args.length === 6 && routeOwnerId)) &&
        category &&
        routeChannelId &&
        ["on", "off"].includes(last!)
    )
        return {
            type: "manage",
            operation: {
                type: "route",
                category,
                channelId: routeChannelId,
                ...(routeOwnerId ? { ownerId: routeOwnerId } : {}),
                enabled: last === "on",
            },
        }
    // add and remove change one list without retyping the rest. The channels may be split by commas, spaces or both
    if ((verb === "channels" || verb === "exclude") && args.length >= 4 && ["add", "remove"].includes(third!)) {
        const channelIds = args
            .slice(3)
            .flatMap((word) => word.split(","))
            .filter(Boolean)
            .map((id) => commands.parseArgument(id, argument.channel))
        if (
            channelIds?.length &&
            channelIds.length <= METADATA_CHANNEL_LIMIT &&
            channelIds.every((v) => v !== undefined) &&
            new Set(channelIds).size === channelIds.length
        )
            return {
                type: "manage",
                operation: {
                    type: "channel-list",
                    list: verb === "channels" ? "listed" : "excluded",
                    add: third === "add",
                    channelIds: channelIds as string[],
                },
            }
        return error
    }
    if (verb === "channels" && (third === "all" ? args.length >= 3 : args.length === 4)) {
        // all takes message events from every channel except the excluded ones, which may be left out or split by
        // commas, spaces or both
        const all = third === "all",
            channels = all ? [] : ids(args[2]),
            exclusions =
                all && !(args.length === 4 && args[3]?.toLowerCase() === "none")
                    ? args
                          .slice(3)
                          .flatMap((word) => word.split(","))
                          .filter(Boolean)
                          .map((id) => commands.parseArgument(id, argument.channel))
                    : ids(args[3])
        if (
            channels &&
            exclusions &&
            channels.length <= METADATA_CHANNEL_LIMIT &&
            exclusions.length <= METADATA_CHANNEL_LIMIT &&
            channels.every((v) => v !== undefined) &&
            exclusions.every((v) => v !== undefined) &&
            new Set(channels).size === channels.length &&
            new Set(exclusions).size === exclusions.length
        )
            return {
                type: "manage",
                operation: {
                    type: "channels",
                    ...(all ? { allChannels: true } : {}),
                    messageChannelIds: channels as string[],
                    excludedChannelIds: exclusions as string[],
                },
            }
    }
    if (verb === "forget" && args.length === 4 && recordNo && args[3]?.toLowerCase() === "confirm")
        return { type: "manage", operation: { type: "forget", recordNo, confirm: true } }
    return error
}
export const metadataLogHelp = [
    "!logs metadata status: Whether metadata logs are on, and any channel NeonFlux cannot post in",
    "!logs metadata categories: Where each category posts",
    "!logs metadata route <category> <channel> [owner] on|off: Send a category to a channel. The owner is you unless you name one",
    "Categories: bot-config (settings), moderation, security, bot-health (operations), messages, members (membership), server (resources), voice",
    "!logs metadata channels all [excluded IDs]: Log message edits and deletions from every channel except the excluded ones",
    "!logs metadata channels <channel IDs|none> <excluded IDs|none>: Log message edits and deletions from only these channels",
    "!logs metadata channels|exclude add|remove <channel IDs>: Add channels to the listed or excluded channels, or remove them",
    "!logs events list [next], or events show <record>: Recent logged events, or one of them",
    "!logs metadata module on|off: Turn metadata logs on or off",
    "Send !logs metadata help all for the other commands",
].join("\n")
/** The forms !logs metadata help leaves out, listed by !logs metadata help all */
export const metadataLogHelpAll = [
    "!logs metadata join-pings <@members and @roles>|none: Who the post about a new member notifies, at most once a minute",
    "!logs metadata webhook-posts on|off: Also log what webhooks post, off by default. Their edits and deletions are logged anyway, at most 30 at once, then one a minute",
    "!logs metadata overrides [next]: Events that do not follow their category",
    "!logs metadata clear <category>: Stop sending a category",
    "!logs metadata event <event> <channel> [owner] on, or event <event> off: Send one event to its own channel, or never log it",
    "!logs metadata inherit <event>: Let an event follow its category again",
    "!logs delivery show|reconcile <record>: A log post's delivery, or check one that was not confirmed",
    "!logs metadata forget <record> confirm: Remove a stored record",
    "!logs counters: Open tickets, stored records and waiting log posts",
    "An <event> is its name as the logs show it, such as Member joined or Audit: Member kicked, or its code, such as member-add",
]
