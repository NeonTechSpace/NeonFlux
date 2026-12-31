import { isName, isToken } from "@neonflux/contracts/common"
import {
    ROLES_AUTOROLES,
    ROLES_MAPPING_SCOPE,
    ROLES_PANEL_MAPPINGS,
    VERIFICATION_KICK_HOURS_MAX,
} from "@neonflux/contracts/roles"
import { commands } from "@neontechspace/fluxerly/effect"
import { argument, durationSeconds, switchedOn, typedText, wholeNumber } from "./command-arguments.ts"

export type RoleCommandName = "roles" | "verify" | "autorole"
export type RoleCommand =
    | { type: "help" }
    | { type: "status" }
    | { type: "jobs" }
    | { type: "reactions"; name: string }
    | { type: "resume"; name: string }
    | { type: "module"; enabled: boolean }
    | { type: "cloudflare"; enabled: boolean }
    /** Whether newcomers who do not verify in time are kicked, or a new time, which turns it on */
    | { type: "kick"; enabled: boolean; hours?: number }
    | { type: "humans"; humansOnly: boolean }
    | { type: "mode"; name: string; exclusive: boolean }
    | { type: "withdrawal"; name?: string }
    | { type: "retire"; name?: string }
    | { type: "history"; name?: string; next?: true }
    | { type: "create"; name: string; mode: "toggle" | "exclusive" }
    | { type: "list"; next?: true }
    | { type: "show" | "enable" | "disable" | "delete"; name: string }
    | { type: "mapping"; name: string; emoji: string; roleId: string }
    | { type: "unmap"; name: string; emoji: string }
    | { type: "scope"; name: string; emoji: string; field: "prerequisites" | "exclusions"; roleIds: string[] }
    | { type: "publish"; name?: string; channelId: string; draftName: string }
    /** Creates a reaction panel, posts it and turns it on in one step */
    | {
          type: "post"
          channelId: string
          exclusive: boolean
          text: string
          mappings: { emoji: string; roleId: string }[]
      }
    /** Sets the rules panel up, posts it and turns rules verification on in one step */
    | { type: "set"; channelId: string; roleId: string; emoji: string; text: string; confirmed: boolean }
    | { type: "choose"; name: string; emoji: string | null }
    | { type: "configure"; roleId: string; emoji: string }
    | { type: "verify" }
    | { type: "verification-review"; challengeId: string }
    | { type: "autorole"; operation: "add" | "remove"; roleIds: string[] }
    /** Gives the autoroles to members who are already in and lack them, or shows how far that is while it runs */
    | { type: "catchup"; action: "start" | "status" | "stop" }
    | { type: "reservation"; userId: string; roleIds: string[] }
    | { type: "reservations"; next?: true }
    | { type: "member"; operation: "reconcile" | "withdraw"; name?: string; userId?: string; next?: true }

/** Whole hours, written as a time such as 12h or 3d, or as a bare number */
const kickHours = (value: string | undefined) => {
    const seconds = durationSeconds(value, 3600, VERIFICATION_KICK_HOURS_MAX * 3600)
    return seconds === undefined
        ? wholeNumber(value, 1, VERIFICATION_KICK_HOURS_MAX)
        : seconds % 3600
          ? undefined
          : seconds / 3600
}
const nameValue = (value: string | undefined) =>
    value && isName(value.toLowerCase()) ? value.toLowerCase() : undefined
/** An optional member and then an optional next, which continues the last page of that member's claims. A withdrawal walks every page */
const memberPage = (rest: readonly string[], verb: string | undefined) => {
    const next = rest.at(-1) === "next",
        user = rest.slice(0, next ? -1 : undefined),
        userId = commands.parseArgument(user[0], argument.user)
    return user.length > 1 || (user[0] && !userId) || (next && verb === "withdraw")
        ? undefined
        : { ...(userId ? { userId } : {}), ...(next ? { next: true as const } : {}) }
}
const scopes = (args: readonly string[], max = 20) => {
    if (args.length === 1 && args[0] === "none") return []
    const ids = args.map((value) => commands.parseArgument(value, argument.role))
    return ids.length > 0 && ids.length <= max && ids.every((id) => id !== undefined)
        ? [...new Set(ids as string[])]
        : undefined
}

/** The one command that sets each feature up, as its help and its mistakes show it */
export const rolePostExample = '!roles post #channel "Pick a color" 🔵 @Blue 🟢 @Green'
export const verifySetExample = '!verify set #channel @Member ✅ "Read the rules and react"'
const POST_LENGTH = 2000
/** !roles post #channel [exclusive] "text" <emoji> @role ... reads its emojis and roles from the end, so the text may also go without quotes */
function parseRolePost(args: readonly string[]): RoleCommand | { error: string } {
    const usage = (problem: string) => ({ error: `${problem}, such as ${rolePostExample}` })
    const channelId = commands.parseArgument(args[0], argument.channel)
    if (!channelId) return usage("Name the channel first, then the text and each emoji with its role")
    const mode = args[1]?.toLowerCase(),
        named = mode === "exclusive" || mode === "toggle"
    // An emoji typed right before its role mention is still an emoji and a role
    const rest = args.slice(named ? 2 : 1).flatMap((value) => {
        const joined = /^([^\s<]+|<a?:\w+:\d+>)(<@&\d+>)$/.exec(value)
        return joined ? [joined[1]!, joined[2]!] : [value]
    })
    const isRole = (value: string | undefined) => value !== undefined && /^<@&\d+>$/.test(value)
    const mappings: { emoji: string; roleId: string }[] = []
    while (isRole(rest.at(-1)) && rest.length > 1 && !isRole(rest.at(-2))) {
        const [emoji, role] = rest.splice(-2)
        mappings.unshift({ emoji: emoji!, roleId: commands.parseArgument(role, argument.role)! })
    }
    const text = rest.join(" ").trim()
    if (!mappings.length || rest.some(isRole)) return usage("End with each emoji and the role it gives")
    if (!text) return usage("Write the text before the emojis")
    if (mappings.length > ROLES_PANEL_MAPPINGS)
        return { error: `A role panel holds up to ${ROLES_PANEL_MAPPINGS} emojis. Post the others as a second panel` }
    if (
        new Set(mappings.map((row) => row.emoji)).size !== mappings.length ||
        new Set(mappings.map((row) => row.roleId)).size !== mappings.length
    )
        return usage("Use each emoji and each role once")
    if (text.length > POST_LENGTH) return { error: `The text holds up to ${POST_LENGTH} characters` }
    return { type: "post", channelId, exclusive: mode === "exclusive", text, mappings }
}
/**
 * !verify set [confirm] #channel @role <emoji> "text" [confirm], with the channel and the role in either order. confirm posts a new panel
 * in place of the one members accepted. At the end it counts only after a text in quotes, since rules often end with that word
 */
function parseVerifySet(args: readonly string[], source?: string): RoleCommand | { error: string } {
    const first = args[1]?.toLowerCase() === "confirm" ? 2 : 1,
        isRole = /^<@&\d+>$/.test(args[first] ?? ""),
        [channel, role] = isRole ? [args[first + 1], args[first]] : [args[first], args[first + 1]]
    const channelId = commands.parseArgument(channel, argument.channel),
        roleId = commands.parseArgument(role, argument.role),
        emoji = args[first + 2],
        last =
            args.length === first + 5 &&
            args.at(-1)!.toLowerCase() === "confirm" &&
            (source === undefined || /["']\s+confirm\s*$/i.test(source)),
        confirmed = first === 2 || last,
        text = last
            ? typedText(args.slice(0, -1), first + 3, source?.trimEnd().slice(0, -"confirm".length))
            : typedText(args, first + 3, source)
    if (!channelId || !roleId || !emoji || !text.trim())
        return { error: `Name the channel, the access role, the emoji and the text, such as ${verifySetExample}` }
    if (text.length > POST_LENGTH) return { error: `The text holds up to ${POST_LENGTH} characters` }
    return { type: "set", channelId, roleId, emoji, text, confirmed }
}
export function roleHelp(name: RoleCommandName) {
    if (name === "verify")
        return [
            "!verify: Accept the server rules to get access",
            "!verify status: Whether your acceptance was saved and you have the access role",
            `${verifySetExample}: Post the rules and turn them on, or change the text of the posted ones. Members react, pass a short web check and get the role`,
            "!verify module on|off: Turn rules verification on or off",
            "!verify cloudflare on|off: Ask Cloudflare in the web check too, which is recommended where the bot's host set that up",
            "!verify kick on|off|<time>: Kick newcomers who do not verify in time, 24 hours unless you name another, such as 12h or 3d",
            "Send !verify help all for the other commands",
        ].join("\n")
    if (name === "autorole")
        return [
            "!autorole add|remove @roles: Give new members one or more roles, or stop",
            "!autorole list: The roles new members get",
            "!autorole catchup: Give the roles to members who are already in and lack them",
            "!autorole humans on|off: Give the roles to people only, or to bots too",
            "!autorole reserve <user-id> @roles: Roles a user gets when they join or rejoin",
            "!autorole reservations [next]: The users with reserved roles",
            "!autorole module on|off: Turn autorole on or off",
            "Send !autorole help all for the other commands",
        ].join("\n")
    return [
        `${rolePostExample}: Post a panel and turn it on. Write exclusive before the text to allow one choice`,
        "!roles map <name> <emoji> @role: Add a reaction and its role, or change its role",
        "!roles unmap <name> <emoji>: Remove a reaction's role",
        "!roles list [next]: The panels",
        "!roles choose <name> <emoji>|none: Pick a role without reacting, or none to clear it",
        "!roles module on|off: Turn reaction roles on or off",
        "Send !roles help all for the other commands",
    ].join("\n")
}
/** The forms !roles help, !verify help and !autorole help leave out, listed by help all */
export const roleHelpAll = {
    roles: [
        "!roles show|enable|disable|delete <name>: Show a panel, turn it on or off, or delete it",
        "!roles create <name> toggle|exclusive: Start a panel without posting it. Exclusive allows one choice",
        "!roles publish <name> #channel <draft-name>: Post a panel with a draft written with !publish, or post it again",
        "!roles requires|excludes <name> <emoji> @roles|none: Roles a member must have, or must not have",
        "!roles mode <name> toggle|exclusive: Allow any combination or one choice",
        "!roles status: Whether reaction roles are on and how the panels are doing",
        "!roles retire|next <name>: Retire a published panel and take back its roles, or continue if that stopped",
        "!roles history <name> [next]: Who got or lost a role through a panel",
        "!roles reactions|resume <name> | jobs: Recheck or finish updating a panel's reactions",
        "!roles reconcile <name> [@user] [next] | withdraw <name> [@user]: Check members' panel roles a page at a time, or take a member's back, for Administrators",
    ],
    verify: [
        "!verify configure @role <emoji>: The access role and the rules panel's reaction, without posting",
        "!verify publish #channel <draft-name>: Post the rules panel with a draft written with !publish",
        "!verify review <reference>: Help a member who cannot finish the web check, for Administrators",
        "!verify reconcile [@user] [next] | withdraw [@user]: Check members' access roles a page at a time, or take a member's back, for Administrators",
        "!verify retire | next: Retire the rules panel and take back its roles, or continue if that stopped",
    ],
    autorole: [
        "!autorole unreserve <user-id>: Remove a user's reserved roles",
        "!autorole status: Whether autorole is on and its settings",
        "!autorole history [next]: Who got a role on joining, or lost it again",
        "!autorole catchup status|stop: How far that is, or stop it",
        "!autorole retire | next: Take back the roles autorole gave, or continue if that stopped",
        "!autorole reconcile @user [next] | withdraw @user: Check a member's autorole roles a page at a time, or take them all back, for Administrators",
    ],
} as const

/** source is the command after the prefix, so the text of a rules panel keeps its line breaks without quotes */
export function parseRoleCommand(
    name: RoleCommandName,
    args: readonly string[],
    source?: string,
): RoleCommand | { error: string } {
    const verb = args[0]?.toLowerCase()
    const error = { error: `Check quoting and values. Use !${name} help for examples` }
    if (!verb) return name === "verify" ? { type: "verify" } : { type: "help" }
    if (verb === "help" && args.length === 1) return { type: "help" }
    if (verb === "status" && args.length === 1) return { type: "status" }
    if (verb === "jobs" && args.length === 1) return { type: "jobs" }
    if (verb === "resume" && args.length === 2 && nameValue(args[1]))
        return { type: "resume", name: nameValue(args[1])! }
    const switched = args.length === 1 ? switchedOn(verb) : verb === "module" ? switchedOn(args[1]) : undefined
    if (switched !== undefined && args.length <= 2) return { type: "module", enabled: switched }
    if (verb === "list" && (args.length === 1 || (args.length === 2 && args[1] === "next")))
        return { type: "list", ...(args[1] ? { next: true } : {}) }
    if (name === "autorole") {
        if (verb === "reservations" && (args.length === 1 || (args.length === 2 && args[1] === "next")))
            return { type: "reservations", ...(args[1] ? { next: true } : {}) }
        // next continues the newest unfinished role removal of autorole or the rules panel, or of the reaction panel it names
        if (verb === "next" && args.length === 1) return { type: "withdrawal" }
        const reservedUserId = commands.parseArgument(args[1], argument.user)
        if (verb === "unreserve" && args.length === 2 && reservedUserId)
            return { type: "reservation", userId: reservedUserId, roleIds: [] }
        if (verb === "reserve" && args.length >= 3 && reservedUserId) {
            const roleIds = scopes(args.slice(2))
            if (roleIds?.length) return { type: "reservation", userId: reservedUserId, roleIds }
        }
        if (verb === "history" && (args.length === 1 || (args.length === 2 && args[1] === "next")))
            return { type: "history", ...(args[1] ? { next: true } : {}) }
        const humansOnly = verb === "humans" && args.length === 2 ? switchedOn(args[1]) : undefined
        if (humansOnly !== undefined) return { type: "humans", humansOnly }
        if (verb === "retire" && args.length === 1) return { type: "retire" }
        const action = args.length === 1 ? "start" : args[1]!.toLowerCase()
        if (verb === "catchup" && args.length <= 2 && (action === "start" || action === "status" || action === "stop"))
            return { type: "catchup", action }
        const roleIds = verb === "add" || verb === "remove" ? scopes(args.slice(1), ROLES_AUTOROLES) : undefined,
            member = memberPage(args.slice(1), verb)
        if ((verb === "add" || verb === "remove") && roleIds?.length)
            return { type: "autorole", operation: verb, roleIds }
        if ((verb === "reconcile" || verb === "withdraw") && member?.userId)
            return { type: "member", operation: verb, ...member }
        return error
    }
    if (name === "verify") {
        if (verb === "set") return parseVerifySet(args, source)
        const member = memberPage(args.slice(1), verb)
        const cloudflare = verb === "cloudflare" && args.length === 2 ? switchedOn(args[1]) : undefined
        if (cloudflare !== undefined) return { type: "cloudflare", enabled: cloudflare }
        if (verb === "kick" && args.length === 2) {
            const enabled = switchedOn(args[1]),
                hours = kickHours(args[1])
            return enabled !== undefined
                ? { type: "kick", enabled }
                : hours !== undefined
                  ? { type: "kick", enabled: true, hours }
                  : {
                        error: `Name a time from 1h to ${VERIFICATION_KICK_HOURS_MAX / 24}d in whole hours, such as !verify kick 24h`,
                    }
        }
        if (verb === "review" && args.length === 2 && isToken(args[1]))
            return { type: "verification-review", challengeId: args[1]! }
        if (verb === "retire" && args.length === 1) return { type: "retire" }
        if (verb === "next" && args.length === 1) return { type: "withdrawal" }
        const roleId = commands.parseArgument(args[1], argument.role),
            channelId = commands.parseArgument(args[1], argument.channel)
        if (verb === "configure" && args.length === 3 && roleId) return { type: "configure", roleId, emoji: args[2]! }
        if (verb === "publish" && args.length === 3 && channelId && nameValue(args[2]))
            return { type: "publish", channelId, draftName: nameValue(args[2])! }
        if ((verb === "reconcile" || verb === "withdraw") && member)
            return { type: "member", operation: verb, ...member }
        return error
    }
    if (verb === "post") return parseRolePost(args.slice(1))
    const panel = nameValue(args[1]),
        member = memberPage(args.slice(2), verb)
    if (!panel) return error
    if (verb === "reactions" && args.length === 2) return { type: "reactions", name: panel }
    if (verb === "history" && (args.length === 2 || (args.length === 3 && args[2] === "next")))
        return { type: "history", name: panel, ...(args[2] ? { next: true } : {}) }
    if (verb === "create" && args.length === 3 && ["toggle", "exclusive"].includes(args[2]!))
        return { type: "create", name: panel, mode: args[2] as "toggle" | "exclusive" }
    if (verb === "mode" && args.length === 3 && ["toggle", "exclusive"].includes(args[2]!))
        return { type: "mode", name: panel, exclusive: args[2] === "exclusive" }
    if (verb === "retire" && args.length === 2) return { type: "retire", name: panel }
    if (verb === "next" && args.length === 2) return { type: "withdrawal", name: panel }
    if (["show", "enable", "disable", "delete"].includes(verb) && args.length === 2)
        return { type: verb as "show" | "enable" | "disable" | "delete", name: panel }
    const mappedRoleId = commands.parseArgument(args[3], argument.role)
    if (verb === "map" && args.length === 4 && mappedRoleId)
        return { type: "mapping", name: panel, emoji: args[2]!, roleId: mappedRoleId }
    if (verb === "unmap" && args.length === 3) return { type: "unmap", name: panel, emoji: args[2]! }
    if ((verb === "requires" || verb === "excludes") && args.length >= 4) {
        const roleIds = scopes(args.slice(3), ROLES_MAPPING_SCOPE)
        if (roleIds)
            return {
                type: "scope",
                name: panel,
                emoji: args[2]!,
                field: verb === "requires" ? "prerequisites" : "exclusions",
                roleIds,
            }
    }
    const channelId = commands.parseArgument(args[2], argument.channel)
    if (verb === "publish" && args.length === 4 && channelId && nameValue(args[3]))
        return { type: "publish", name: panel, channelId, draftName: nameValue(args[3])! }
    if (verb === "choose" && args.length === 3)
        return { type: "choose", name: panel, emoji: args[2] === "none" ? null : args[2]! }
    if ((verb === "reconcile" || verb === "withdraw") && member)
        return { type: "member", operation: verb, name: panel, ...member }
    return error
}
