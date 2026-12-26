import { CivilLocalDate, type CivilRecurrence } from "@neonflux/contracts/civil"
import { commands } from "@neontechspace/fluxerly/effect"
import { Schema } from "effect"

/** The argument forms the commands share: An ID with only its own kind of mention, and a whole number from 1 */
export const argument = {
    user: { type: "id", mention: "user" },
    role: { type: "id", mention: "role" },
    channel: { type: "id", mention: "channel" },
    id: { type: "id" },
    positive: { type: "integer", min: 1 },
} as const
/** What on or off means, in either case, and undefined for any other word */
export const switchedOn = (token: string | undefined) => {
    const word = token?.toLowerCase()
    return word === "on" ? true : word === "off" ? false : undefined
}
const curly = /[“”„‟]/
/**
 * A command with the curly quotes that phones and Macs type around an argument as the straight ones the quoted parser reads. Quotes inside
 * an argument, or inside straight ones, stay as they are
 */
export function straightQuotes(source: string) {
    if (!curly.test(source)) return source
    const starts = (at: number) => at === 0 || /\s/.test(source[at - 1]!),
        ends = (at: number) => at + 1 === source.length || /\s/.test(source[at + 1]!)
    const closing = (from: number, closes: (character: string) => boolean) => {
        for (let at = from + 1; at < source.length; at++) if (closes(source[at]!) && ends(at)) return at
        return undefined
    }
    let result = "",
        inside = false,
        // Once nothing closes a curly quote, nothing closes a later one either
        open = true
    for (let at = 0; at < source.length; at++) {
        const character = source[at]!
        if (character === "\\") {
            result += source.slice(at, at + 2)
            at++
            continue
        }
        if (character === '"') inside = !inside
        if (!inside && starts(at)) {
            const single = character === "'" ? closing(at, (value) => value === "'") : undefined
            if (single !== undefined) {
                result += source.slice(at, single + 1)
                at = single
                continue
            }
            const end = open && curly.test(character) ? closing(at, (value) => curly.test(value)) : undefined
            if (end !== undefined) {
                const text = source.slice(at + 1, end).replace(/\\[\s\S]|"/g, (part) => (part === '"' ? '\\"' : part))
                result += `"${text}"`
                at = end
                continue
            }
            if (curly.test(character)) open = false
        }
        result += character
    }
    return result
}
/** A whole number in a range */
export const wholeNumber = (token: string | undefined, min: number, max: number) =>
    commands.parseArgument(token, { type: "integer", min, max })
/** Text at the end of a command, such as a reason, which needs no quotes. A quoted part counts as one word */
export const freeText = (args: readonly string[], from: number) => args.slice(from).join(" ")
/**
 * Text at the end of a command as it was typed, from the argument at from on. One pair of quotes around all of it is left out, and any
 * other text keeps its quotes and line breaks. source is the command after the prefix, whose words before the text take no quotes
 */
export function typedText(args: readonly string[], from: number, source?: string) {
    const before = source === undefined ? null : new RegExp(`^\\s*(?:\\S+\\s+){${from + 1}}`).exec(source),
        typed = before ? source!.slice(before[0].length).trim() : undefined
    return typed === undefined || (args.length === from + 1 && /^["'“”„‟]/.test(typed)) ? freeText(args, from) : typed
}
/** A duration in whole seconds from min through max, written in the units the SDK reads, in either case */
export function durationSeconds(value: string | undefined, min: number, max: number) {
    const ms = commands.parseArgument(value, {
        type: "duration",
        wholeSeconds: true,
        min: min * 1000,
        max: max * 1000,
    })
    return ms === undefined ? undefined : ms / 1000
}
/** A repeat: daily|weekly <every> [<count>|until YYYY-MM-DD|ongoing]. Without an end it never ends */
export function repeatArguments(args: readonly string[]): Exclude<CivilRecurrence, { type: "none" }> | undefined {
    const [type, every, ...end] = args,
        interval = wholeNumber(every, 1, Number.MAX_SAFE_INTEGER)
    if ((type !== "daily" && type !== "weekly") || !interval) return undefined
    if (!end.length || (end.length === 1 && end[0] === "ongoing")) return { type, interval }
    const count = end.length === 1 ? wholeNumber(end[0], 1, Number.MAX_SAFE_INTEGER) : undefined
    if (count) return { type, interval, count }
    return end.length === 2 && end[0] === "until" && Schema.is(CivilLocalDate)(end[1])
        ? { type, interval, until: end[1]! }
        : undefined
}
