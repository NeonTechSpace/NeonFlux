import { SuggestionsState } from "@neonflux/contracts/suggestions"
import { commands } from "@neontechspace/fluxerly/effect"
import { closestNames } from "./closest-name.ts"
import { argument, freeText, typedText } from "./command-arguments.ts"

const suggestionStates = SuggestionsState.literals
/** Each state's name as replies and cards show it */
export const suggestionStateNames: Record<SuggestionsState, string> = {
    "under-review": "Under review",
    planned: "Planned",
    completed: "Completed",
    declined: "Declined",
    withdrawn: "Withdrawn",
}
export type SuggestionCommand =
    | { type: "help" }
    | { type: "settings" }
    | { type: "submit"; text: string }
    | { [K in "show" | "mine" | "publication"]: { type: K; suggestionNo: number } }["show" | "mine" | "publication"]
    | { type: "list"; state?: SuggestionsState; next: boolean }
    | { type: "vote"; suggestionNo: number; vote: "up" | "down" | "clear" }
    | { type: "recount"; suggestionNo: number; next: boolean }
    | { [K in "withdraw" | "forget" | "reconcile" | "replace"]: { type: K; suggestionNo: number; confirmed: boolean } }[
          "withdraw" | "forget" | "reconcile" | "replace"]
    | { type: "configure"; channelId: string | null }
    | { [K in "enable" | "disable"]: { type: K } }["enable" | "disable"]
    | { type: "status"; suggestionNo: number; state: Exclude<SuggestionsState, "withdrawn">; reason: string }

const SUGGESTION_LENGTH = 2000
const text = (v: string | undefined, max: number) => v !== undefined && v.trim().length > 0 && v.length <= max
// The words that start a form of !suggest. Any other text is a suggestion
const forms = [
    "help",
    "submit",
    "settings",
    "list",
    "show",
    "mine",
    "publication",
    "vote",
    "configure",
    "enable",
    "disable",
    "recount",
    "withdraw",
    "forget",
    "reconcile",
    "replace",
    "status",
]
export const suggestionPublic = (c: SuggestionCommand) =>
    ["submit", "show", "list", "vote", "mine", "withdraw", "help"].includes(c.type)
export const suggestionCritical = (c: SuggestionCommand | { error: string }) =>
    !("error" in c) &&
    [
        "show",
        "list",
        "mine",
        "withdraw",
        "settings",
        "publication",
        "reconcile",
        "replace",
        "forget",
        "disable",
        "status",
    ].includes(c.type)
export const suggestionHelp = [
    "!suggest <text>: Post a suggestion, such as !suggest Add a movie night",
    "!suggest list [state] [next]: Suggestions, such as !suggest list planned",
    "!suggest show <number>: One suggestion and its votes",
    "!suggest vote <number> up|down|clear: Vote, or take your vote back",
    "!suggest withdraw <number> [confirm]: Withdraw your suggestion for good",
    "!suggest status <number> under-review|planned|completed|declined <reason>: Set its state, with a public reason",
    "!suggest configure #channel|none: Where suggestions go, or none to clear it and turn suggestions off",
    "!suggest enable|disable: Turn suggestions on or off",
    "Send !suggest help all for the other commands",
].join("\n")
/** The forms !suggest help leaves out, listed by !suggest help all */
export const suggestionHelpAll = [
    "!suggest submit <text>: Post a suggestion that starts with a word this help uses, such as list",
    "!suggest mine <number>: Your own vote",
    "!suggest settings: The suggestion settings",
    "!suggest publication <number>: Whether its card was posted",
    "!suggest recount <number> [next]: Count the reactions on its card again, such as after NeonFlux was offline",
    "!suggest reconcile|replace <number> [confirm]: Check its card, or post it again when it is missing",
    "!suggest forget <number> [confirm]: Remove a closed suggestion's data. Posted cards stay",
]
/** source is the command after the prefix, so a suggestion keeps the line breaks and quotes it was typed with */
export function parseSuggestionCommand(
    args: readonly string[],
    source?: string,
): SuggestionCommand | { error: string } {
    const verb = args[0]?.toLowerCase()
    if (!verb || (verb === "help" && args.length === 1)) return { type: "help" }
    if (!forms.includes(verb)) return parseSuggestionText(args, source)
    const usage = "Check quoting, numbers and IDs. Use !suggest help for syntax"
    // A sentence that starts with a form's word is not posted by surprise, so the reply says how to post it
    const error = {
        error:
            args.length > 3
                ? `${usage}. To suggest a text that starts with ${verb}, use !suggest submit <text>`
                : usage,
    }
    if (verb === "settings" && args.length === 1) return { type: "settings" }
    if (verb === "submit") {
        const suggestion = typedText(args, 1, source)
        return text(suggestion, SUGGESTION_LENGTH) ? { type: "submit", text: suggestion } : textError(suggestion)
    }
    const suggestionNo = commands.parseArgument(args[1], argument.positive)
    if (["show", "mine", "publication"].includes(verb!) && args.length === 2 && suggestionNo)
        return { type: verb as "show" | "mine" | "publication", suggestionNo }
    if (verb === "list" && args.length <= 3) {
        const state = suggestionStates.includes(args[1] as SuggestionsState)
                ? (args[1] as SuggestionsState)
                : undefined,
            rest = args.slice(state ? 2 : 1)
        if (!rest.length || (rest.length === 1 && rest[0] === "next"))
            return { type: "list", ...(state ? { state } : {}), next: rest[0] === "next" }
    }
    if (verb === "vote" && args.length === 3 && suggestionNo && ["up", "down", "clear"].includes(args[2]!))
        return { type: "vote", suggestionNo, vote: args[2] as "up" | "down" | "clear" }
    const channelId = commands.parseArgument(args[1], argument.channel)
    if (verb === "configure" && args.length === 2 && (channelId || args[1] === "none"))
        return { type: "configure", channelId: channelId ?? null }
    if (["enable", "disable"].includes(verb!) && args.length === 1) return { type: verb as "enable" | "disable" }
    if (!suggestionNo) return error
    if (verb === "recount" && (args.length === 2 || (args.length === 3 && args[2] === "next")))
        return { type: "recount", suggestionNo, next: args[2] === "next" }
    if (
        ["withdraw", "forget", "reconcile", "replace"].includes(verb!) &&
        (args.length === 2 || (args.length === 3 && args[2] === "confirm"))
    )
        return {
            type: verb as "withdraw" | "forget" | "reconcile" | "replace",
            suggestionNo,
            confirmed: args[2] === "confirm",
        }
    // The public reason runs to the end of the command, so it needs no quotes
    if (
        verb === "status" &&
        args.length >= 4 &&
        suggestionStates.slice(0, 4).includes(args[2] as Exclude<SuggestionsState, "withdrawn">) &&
        text(freeText(args, 3), 500)
    )
        return {
            type: "status",
            suggestionNo,
            state: args[2] as Exclude<SuggestionsState, "withdrawn">,
            reason: freeText(args, 3),
        }
    return error
}

const textError = (suggestion: string) => ({
    error: suggestion.trim()
        ? `Suggestions hold up to ${SUGGESTION_LENGTH} characters`
        : "Write the suggestion after the command, such as !suggest Add a movie night",
})
/** Text that starts with no form's word is the suggestion itself. One word is more likely a mistyped form, and so is a form with a typo */
function parseSuggestionText(args: readonly string[], source?: string): SuggestionCommand | { error: string } {
    const suggestion = typedText(args, 0, source),
        [close] = closestNames({ word: args[0]!, builtIn: forms, following: args.length - 1 }),
        meant = close && close !== "submit" ? parseSuggestionCommand([close, ...args.slice(1)]) : undefined
    if (meant && !("error" in meant))
        return {
            error: `Did you mean !suggest ${[close, ...args.slice(1)].join(" ")}? To post that text as a suggestion, use !suggest submit <text>`,
        }
    if (!/\s/.test(suggestion.trim()))
        return {
            error: "Describe the idea in a few words, such as !suggest Add a movie night. Use !suggest help for the other forms",
        }
    return text(suggestion, SUGGESTION_LENGTH) ? { type: "submit", text: suggestion } : textError(suggestion)
}
