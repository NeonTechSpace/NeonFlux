import { hasText, isName } from "@neonflux/contracts/common"
import type { GreetingsRoute } from "@neonflux/contracts/greetings"
import { commands } from "@neontechspace/fluxerly/effect"
import { argument, switchedOn, typedText } from "./command-arguments.ts"

export type GreetingsCommand =
    | { type: "help"; route: GreetingsRoute }
    | {
          type: "configure"
          route: GreetingsRoute
          templateName: string
          channelId?: string
          timing: "join" | "verified"
      }
    /** Saves the text, picks the channel and turns the greeting on in one step */
    | { type: "set"; route: GreetingsRoute; text: string; channelId?: string }
    | { type: "module"; route: GreetingsRoute; enabled: boolean }
    /** Whether members and roles the text mentions are notified */
    | { type: "mentions"; route: "welcome" | "goodbye"; enabled: boolean }
    | { type: "clear"; route: GreetingsRoute }
    | { type: "preview"; route: GreetingsRoute }
    | {
          type: "query"
          route: GreetingsRoute
          operation:
              { type: "settings" } | { type: "delivery"; deliveryNo: number } | { type: "member"; userId: string }
      }
    | { type: "history"; route: GreetingsRoute; next?: true }
    | { type: "settings"; route: GreetingsRoute; claimsPerMinute?: number; retentionDays?: number }

const GREETING_LENGTH = 2000
export function greetingsHelp(route: GreetingsRoute) {
    const prefix = greetingsPrefix(route)
    return [
        `${greetingExample(route)}: ${route === "goodbye" ? "Post when a member leaves" : route === "dm" ? "Greet new members by DM" : "Greet new members in a channel"}. It saves the text and turns the greeting on. Send it again to change the text`,
        `${prefix} preview: See the greeting here with your own details`,
        `${prefix} module on|off: Turn this greeting on or off`,
        `${prefix} show: Its settings`,
        `${prefix} history [next]: Recent greetings of all routes`,
        `${prefix} member @user: When a member joined and whether they are still in the server`,
        ...(route === "welcome" ? ["!welcome dm help: The DM greeting"] : []),
        `Send ${prefix} help all for the other commands`,
    ].join("\n")
}
/** The one command that sets a greeting up, as its help and its mistakes show it */
export const greetingExample = (route: GreetingsRoute) =>
    route === "welcome"
        ? "!welcome set #channel Hi {user.mention}, welcome to {server.name}"
        : route === "dm"
          ? "!welcome dm set Hi {user.name}, thanks for joining {server.name}"
          : "!goodbye set #channel {user.name} left {server.name}"
const greetingsPrefix = (route: GreetingsRoute) =>
    route === "dm" ? "!welcome dm" : route === "welcome" ? "!welcome" : "!goodbye"
/** The forms a greeting's help leaves out, listed by help all */
export function greetingsHelpAll(route: GreetingsRoute) {
    const prefix = greetingsPrefix(route)
    return [
        route === "welcome"
            ? "!welcome configure <template> #channel join|verified: Use a publishing template, which can hold an embed, and choose to wait for the rules"
            : route === "dm"
              ? "!welcome dm configure <template> join|verified: Use a publishing template, which can hold an embed, and choose to wait for the rules"
              : "!goodbye configure <template> #channel: Use a publishing template, which can hold an embed",
        ...(route === "dm"
            ? []
            : [`${prefix} mentions on|off: Notify the members and roles the text mentions too, off by default`]),
        `${prefix} status <number>: One greeting from the history`,
        `${prefix} clear: Remove its settings`,
        ...(route === "welcome"
            ? [
                  "!welcome rate <1-60>: Greetings sent a minute across all greetings, 10 by default",
                  "!welcome retention <30-3650>: Days greeting history is kept, 30 by default",
              ]
            : []),
        `Greetings can use {user.name}, {user.mention}, {user.id}, {server.name}${route === "dm" ? " and {server.id}" : ", {server.id} and {channel.id}"}`,
    ]
}

/** source is the command after the prefix, so a greeting's text keeps the line breaks and quotes it was typed with */
export function parseGreetingsCommand(
    name: "welcome" | "goodbye",
    input: readonly string[],
    source?: string,
): GreetingsCommand | { error: string } {
    const args = [...input]
    let route: GreetingsRoute = name === "goodbye" ? "goodbye" : "welcome"
    if (name === "welcome" && args[0]?.toLowerCase() === "dm") {
        route = "dm"
        args.shift()
    }
    const verb = args[0]?.toLowerCase() ?? "show"
    const failure = () => ({
        error: `Check quoting and syntax. Use ${route === "dm" ? "!welcome dm" : `!${name}`} help for examples`,
    })
    if (verb === "help" && args.length <= 1) return { type: "help", route }
    if ((verb === "show" || verb === "status") && args.length <= 1)
        return { type: "query", route, operation: { type: "settings" } }
    const number = commands.parseArgument(args[1], argument.positive)
    if (verb === "status" && args.length === 2 && number)
        return { type: "query", route, operation: { type: "delivery", deliveryNo: number } }
    if (verb === "member" && args.length === 2) {
        const userId = commands.parseArgument(args[1], argument.user)
        if (userId) return { type: "query", route, operation: { type: "member", userId } }
    }
    if (verb === "history" && (args.length === 1 || (args.length === 2 && args[1] === "next")))
        return { type: "history", route, ...(args[1] ? { next: true } : {}) }
    if (verb === "preview" && args.length === 1) return { type: "preview", route }
    if (verb === "clear" && args.length === 1) return { type: "clear", route }
    const notifies = verb === "mentions" && args.length === 2 ? switchedOn(args[1]) : undefined
    if (notifies !== undefined && route !== "dm") return { type: "mentions", route, enabled: notifies }
    const switched = args.length === 1 ? switchedOn(verb) : verb === "module" ? switchedOn(args[1]) : undefined
    if (switched !== undefined && args.length <= 2) return { type: "module", route, enabled: switched }
    if ((verb === "rate" || verb === "retention") && name === "welcome" && route === "welcome" && args.length === 2) {
        const value = commands.parseArgument(
            args[1],
            verb === "rate" ? { type: "integer", min: 1, max: 60 } : { type: "integer", min: 30, max: 3650 },
        )
        if (value)
            return {
                type: "settings",
                route,
                ...(verb === "rate" ? { claimsPerMinute: value } : { retentionDays: value }),
            }
    }
    if (verb === "set") {
        const channelId = route === "dm" ? undefined : commands.parseArgument(args[1], argument.channel),
            text = typedText(input, input.length - args.length + (route === "dm" ? 1 : 2), source),
            how = `such as ${greetingExample(route)}`
        if (route !== "dm" && !channelId) return { error: `Name the channel and then write the text, ${how}` }
        if (!hasText(text)) return { error: `Write the text after ${route === "dm" ? "set" : "the channel"}, ${how}` }
        if (text.length > GREETING_LENGTH) return { error: `Greetings hold up to ${GREETING_LENGTH} characters` }
        return { type: "set", route, text, ...(channelId ? { channelId } : {}) }
    }
    if (verb === "configure" && isName((args[1] ?? "").toLowerCase())) {
        const channelId = route === "dm" ? undefined : commands.parseArgument(args[2], argument.channel)
        const timing = route === "goodbye" ? "join" : args[route === "dm" ? 2 : 3]
        const length = route === "dm" || route === "goodbye" ? 3 : 4
        if (args.length === length && (route === "dm" || channelId) && (timing === "join" || timing === "verified"))
            return {
                type: "configure",
                route,
                templateName: args[1]!.toLowerCase(),
                timing,
                ...(channelId ? { channelId } : {}),
            }
    }
    return failure()
}

export function greetingsCritical(command: GreetingsCommand | { error: string }) {
    return (
        !("error" in command) &&
        (command.type === "query" ||
            command.type === "history" ||
            command.type === "help" ||
            command.type === "clear" ||
            (command.type === "module" && !command.enabled))
    )
}
