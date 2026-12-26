import { HELPDESK_ANSWER_LIMIT, HELPDESK_FORUM_LIMIT, isHelpDeskAnswerName } from "@neonflux/contracts/helpdesk"
import { commands } from "@neontechspace/fluxerly/effect"
import { argument, typedText } from "./command-arguments.ts"

type HelpDeskCommand =
    | { type: "help" }
    | { type: "status" }
    | { type: "forum"; add: boolean; channelId: string }
    | { type: "greeting"; text: string | null }
    | { type: "tag"; name: string }
    | { type: "nudge"; hours: number | null }
    | { type: "guard"; channelId: string | null }
    | { type: "archive"; enabled: boolean }
type AnswerCommand =
    | { type: "help" }
    | { type: "list"; next: boolean }
    | { type: "set"; name: string; title: string; content: string }
    | { type: "remove"; name: string }
    | { type: "post"; name: string }

export const helpDeskHelp = [
    "!helpdesk: The help desk settings and the server's active threads",
    `!helpdesk forum add|remove #forum: The forums the help desk serves, up to ${HELPDESK_FORUM_LIMIT}`,
    '!helpdesk greeting "text"|off: The short message on each new post',
    '!helpdesk tag "name": The forum tag !solved applies, Solved by default',
    "!helpdesk nudge <1-168>|off: Hours without a reply before the author gets one reminder",
    "!helpdesk guard #staff-channel|off: Warn staff when the server nears 1,000 active threads",
    "!helpdesk archive on|off: Give threads their channel's default auto-archive time",
    "In a help post: !solved closes it, !answer <name> posts a saved answer and !escalate <ticket-category> opens a ticket",
].join("\n")
export const answerHelp = [
    "!answer <name>: Post a saved answer here",
    "!answer list [next]: The saved answers",
    `!answer set <name> "title" "text": Save an answer or replace it, up to ${HELPDESK_ANSWER_LIMIT}`,
    "!answer remove <name>: Delete a saved answer",
].join("\n")

const answerName = (value: string | undefined) => {
    const name = value?.toLowerCase()
    return name !== undefined && isHelpDeskAnswerName(name) ? name : undefined
}
const bounded = (value: string, max: number) => !!value.trim() && value.length <= max

/** source is the command after the prefix, so a greeting needs no quotes and keeps its line breaks */
export function parseHelpDeskCommand(args: readonly string[], source?: string): HelpDeskCommand | { error: string } {
    const verb = args[0]?.toLowerCase(),
        value = args.slice(1).join(" "),
        channelId = commands.parseArgument(args[1], argument.channel)
    if (!verb || (verb === "status" && args.length === 1)) return { type: "status" }
    if (verb === "help" && args.length === 1) return { type: "help" }
    if (verb === "forum" && (args[1] === "add" || args[1] === "remove") && args.length === 3) {
        const forumId = commands.parseArgument(args[2], argument.channel)
        return forumId
            ? { type: "forum", add: args[1] === "add", channelId: forumId }
            : { error: "Name a forum channel" }
    }
    if (verb === "greeting" && args.length >= 2) {
        const greeting = typedText(args, 1, source)
        return value.toLowerCase() === "off"
            ? { type: "greeting", text: null }
            : bounded(greeting, 500)
              ? { type: "greeting", text: greeting }
              : { error: "The greeting needs 1 to 500 characters" }
    }
    if (verb === "tag" && args.length >= 2)
        return bounded(value, 50)
            ? { type: "tag", name: value.trim() }
            : { error: "Fluxer tag names have 1 to 50 characters" }
    if (verb === "nudge" && args.length === 2) {
        if (value.toLowerCase() === "off") return { type: "nudge", hours: null }
        const hours = commands.parseArgument(value, { type: "integer", min: 1, max: 168 })
        return hours ? { type: "nudge", hours } : { error: "Reminders wait 1 to 168 hours" }
    }
    if (verb === "guard" && args.length === 2)
        return value.toLowerCase() === "off"
            ? { type: "guard", channelId: null }
            : channelId
              ? { type: "guard", channelId }
              : { error: "Name a staff channel or off" }
    if (verb === "archive" && args.length === 2 && ["on", "off"].includes(value.toLowerCase()))
        return { type: "archive", enabled: value.toLowerCase() === "on" }
    return { error: "Check the help desk command syntax. Use !helpdesk help" }
}

export function parseAnswerCommand(args: readonly string[]): AnswerCommand | { error: string } {
    const verb = args[0]?.toLowerCase()
    if (!verb || (verb === "help" && args.length === 1)) return { type: "help" }
    if (verb === "list" && (args.length === 1 || (args.length === 2 && args[1]!.toLowerCase() === "next")))
        return { type: "list", next: args.length === 2 }
    if (verb === "set") {
        const name = answerName(args[1])
        if (!name || args.length !== 4)
            return {
                error: 'Use !answer set <name> "title" "text". A name has letters, numbers, dashes and underscores, and list, set, remove and help are taken',
            }
        if (!bounded(args[2]!, 100)) return { error: "Answer titles have 1 to 100 characters" }
        return bounded(args[3]!, 2000)
            ? { type: "set", name, title: args[2]!.trim(), content: args[3]! }
            : { error: "Answers have 1 to 2000 characters" }
    }
    if (verb === "remove" && args.length === 2 && answerName(args[1]))
        return { type: "remove", name: answerName(args[1])! }
    const name = answerName(verb)
    return name && args.length === 1
        ? { type: "post", name }
        : { error: "Check the answer command syntax. Use !answer help" }
}
