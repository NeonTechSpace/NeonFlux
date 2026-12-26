import type { CivilFoldPolicy, CivilRecurrence } from "@neonflux/contracts/civil"
import {
    EVENTS_DESCRIPTION_LIMIT,
    EVENTS_REMINDER_RANGE_MINUTES,
    EVENTS_REMINDERS,
    type EventsChoice,
} from "@neonflux/contracts/events"
import { isName } from "@neonflux/contracts/common"
import { commands } from "@neontechspace/fluxerly/effect"
import { argument, repeatArguments } from "./command-arguments.ts"

/** A change to one named event. The handler adds the event's number and current revision */
export type EventChange =
    | { type: "content"; title: string; description: string }
    | { type: "capacity"; capacity: number | null }
    | { type: "reminders"; offsets: number[] }
    | { type: "template"; templateName: string | null }
    | { type: "destination"; channelId: string }
    | { type: "publish" | "cancel" }
export type EventCommand =
    | { type: "help" }
    | { type: "status" }
    | { type: "list"; next: boolean; past?: true }
    | { type: "show"; name: string }
    | { type: "dates"; name: string; next: boolean }
    | { type: "delivery-status"; name: string; next: boolean }
    | { type: "attendees"; name: string; occurrenceNo: number; next: boolean }
    | { type: "rsvp"; name: string; occurrenceNo?: number; choice: EventsChoice }
    | { type: "mine" }
    | { type: "create"; name: string; channelId: string; title: string; description: string }
    | { type: "module"; enabled: boolean }
    | { type: "threads"; enabled: boolean }
    | { type: "mentions"; enabled: boolean }
    | { type: "time"; name: string; localMinute: string; zone: string; durationMinutes: number; fold: CivilFoldPolicy }
    | { type: "repeat"; name: string; recurrence: CivilRecurrence }
    | { type: "move"; name: string; occurrenceNo: number; localMinute: string; fold: CivilFoldPolicy }
    | { type: "change"; name: string; change: EventChange }
    | { type: "forget"; name: string; confirmed: boolean }
    | { type: "reconcile"; name: string; postNo?: number }

/** A date's length in minutes. The calendar then holds a repeat's date to 180 days and a single date to its last day */
const duration = { type: "integer", min: 1, max: Number.MAX_SAFE_INTEGER } as const
/** A reminder's lead time in minutes. The backend holds a repeat's to its stored dates, and a single date takes any lead */
const minutes = { type: "integer", min: 1, max: EVENTS_REMINDER_RANGE_MINUTES } as const
const name = (v: string | undefined): v is string => v !== undefined && isName(v)
const text = (v: string | undefined, max: number, empty = false) =>
    v !== undefined && v.length <= max && (empty || v.trim().length > 0) && !/[\u0000-\u001f\u007f]/.test(v)
/** A list ends at `at` arguments, or takes one more `next` that continues it */
const paged = (args: readonly string[], at: number) =>
    args.length === at || (args.length === at + 1 && args[at] === "next")
export function eventHelp() {
    // Two weeks ahead, so an example somebody copies is never over
    const start = `${new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10)}T18:00`
    return [
        "!event list [next]: Events in this channel, the next one first",
        "!event show <name>: One event",
        "!event dates <name> [next]: An event's dates and their numbers",
        "!event rsvp <name> [date] going|maybe|not-going|none: Answer for the next open date, or one date by its number",
        '!event create <name> #channel "title" ["description"]: Start a new event',
        `!event time <name> YYYY-MM-DDTHH:mm <zone> <minutes>: Its first date and length, such as ${start} Europe/Berlin 60`,
        "!event publish|cancel <name>: Post the event card, again if it was deleted, or cancel the event",
        "!event module on|off: Turn events on or off",
        "Send !event help all for the other commands",
    ].join("\n")
}
/** The forms !event help leaves out, listed by !event help all */
export const eventHelpAll = [
    "!event list past [next]: Events that are over",
    "!event mine: Your Going and Maybe answers for events here",
    "!event attendees <name> <date> [next]: Who is going, and the waitlist",
    "!event time <name> YYYY-MM-DDTHH:mm <zone> <minutes> earlier|later: Pick the time a clock change repeats",
    "!event repeat <name> daily|weekly <every> [<dates>|until YYYY-MM-DD|ongoing] | off: Repeat an event, with no end unless you give one",
    "!event move <name> <date> YYYY-MM-DDTHH:mm [earlier|later]: Move one date by its number. It keeps its replies",
    '!event title <name> "title" ["description"]: Change its text',
    "!event destination <name> #channel: Move a draft event to another channel",
    "!event template <name> <template>|off: Use a publishing template for its card",
    "!event capacity <name> <seats>|off: Limit Going seats",
    "!event reminders <name> <minutes> [minutes …] | off: Up to 20 reminders, in minutes before the start, up to 179 days for a repeat, less when it runs more often than weekly",
    "!event threads on|off: A discussion thread on each event card published afterwards",
    "!event mentions on|off: Whether reminders mention the members who are going",
    "!event status [<name> [next]]: Whether events are on, or one event's card and reminders",
    "!event reconcile <name> [post-number]: Check a card or reminder that was not confirmed",
    "!event forget <name> [confirm]: Remove an ended event's data",
]

export function eventCritical(c: EventCommand | { error: string }) {
    return (
        !("error" in c) &&
        (c.type === "forget" ||
            c.type === "reconcile" ||
            c.type === "delivery-status" ||
            c.type === "status" ||
            (c.type === "change" && c.change.type === "cancel") ||
            (c.type === "module" && !c.enabled))
    )
}
export function eventPublic(c: EventCommand | { error: string }) {
    return !("error" in c) && ["rsvp", "mine", "list", "show", "dates", "attendees"].includes(c.type)
}
export function parseEventCommand(args: readonly string[]): EventCommand | { error: string } {
    const error = { error: "Check quoting, names and values. Use !event help for copyable syntax" }
    const verb = args[0]?.toLowerCase()
    if (!verb || (verb === "help" && args.length === 1)) return { type: "help" }
    if (verb === "status" && args.length === 1) return { type: "status" }
    if (verb === "list" && args[1]?.toLowerCase() === "past" && paged(args, 2))
        return { type: "list", past: true, next: args.length === 3 }
    if (verb === "list" && paged(args, 1)) return { type: "list", next: args.length === 2 }
    if (verb === "mine" && args.length === 1) return { type: "mine" }
    if (
        (verb === "module" || verb === "threads" || verb === "mentions") &&
        args.length === 2 &&
        ["on", "off"].includes(args[1]!)
    )
        return { type: verb, enabled: args[1] === "on" }
    // Event names are unique in a server, and any case names the same event
    const event = args[1]?.toLowerCase()
    if (!name(event)) return error
    // The third word is the channel of create, or the number an occurrence or post command names
    const channelId = commands.parseArgument(args[2], argument.channel)
    const no = commands.parseArgument(args[2], argument.positive)
    const description = verb === "create" ? args[4] : verb === "title" ? args[3] : undefined
    if (description !== undefined && description.length > EVENTS_DESCRIPTION_LIMIT)
        return { error: `Keep the event description within ${EVENTS_DESCRIPTION_LIMIT} characters` }
    if (
        verb === "create" &&
        args.length >= 4 &&
        args.length <= 5 &&
        channelId &&
        text(args[3], 256) &&
        (args.length === 4 || text(args[4], EVENTS_DESCRIPTION_LIMIT, true))
    )
        return {
            type: "create",
            name: event,
            channelId,
            title: args[3]!,
            description: args[4] ?? "",
        }
    if (verb === "show" && args.length === 2) return { type: "show", name: event }
    if ((verb === "dates" || verb === "status") && paged(args, 2))
        return { type: verb === "status" ? "delivery-status" : "dates", name: event, next: args.length === 3 }
    if (verb === "attendees" && no && paged(args, 3))
        return { type: "attendees", name: event, occurrenceNo: no, next: args.length === 4 }
    // Without a date number the backend picks the event's next date that still takes RSVPs
    const choice = args.at(-1)!
    if (
        verb === "rsvp" &&
        (args.length === 3 || (args.length === 4 && no)) &&
        ["going", "maybe", "not-going", "none"].includes(choice)
    )
        return { type: "rsvp", name: event, ...(no ? { occurrenceNo: no } : {}), choice: choice as EventsChoice }
    const durationMinutes = verb === "time" ? commands.parseArgument(args[4], duration) : undefined
    if (
        verb === "time" &&
        args.length >= 5 &&
        args.length <= 6 &&
        /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(args[2]!) &&
        text(args[3], 128) &&
        durationMinutes &&
        (args.length === 5 || ["reject", "earlier", "later"].includes(args[5]!))
    )
        return {
            type: "time",
            name: event,
            localMinute: args[2]!,
            zone: args[3]!,
            durationMinutes,
            fold: (args[5] ?? "reject") as CivilFoldPolicy,
        }
    if (verb === "repeat") {
        if (args.length === 3 && args[2] === "off") return { type: "repeat", name: event, recurrence: { type: "none" } }
        const recurrence = repeatArguments(args.slice(2))
        if (recurrence) return { type: "repeat", name: event, recurrence }
    }
    if (
        verb === "move" &&
        no &&
        args.length >= 4 &&
        args.length <= 5 &&
        /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(args[3]!) &&
        (args.length === 4 || ["reject", "earlier", "later"].includes(args[4]!))
    )
        return {
            type: "move",
            name: event,
            occurrenceNo: no,
            localMinute: args[3]!,
            fold: (args[4] ?? "reject") as CivilFoldPolicy,
        }
    if ((verb === "publish" || verb === "cancel") && args.length === 2)
        return { type: "change", name: event, change: { type: verb } }
    if (verb === "reconcile" && args.length <= 3 && (args.length === 2 || no))
        return { type: "reconcile", name: event, ...(no ? { postNo: no } : {}) }
    if (verb === "forget" && args.length <= 3 && (args.length === 2 || args[2] === "confirm"))
        return { type: "forget", name: event, confirmed: args[2] === "confirm" }
    const capacity =
        verb === "capacity" && args.length === 3
            ? args[2] === "off"
                ? null
                : commands.parseArgument(args[2], { type: "integer", min: 1, max: Number.MAX_SAFE_INTEGER })
            : undefined
    if (capacity !== undefined) return { type: "change", name: event, change: { type: "capacity", capacity } }
    if (
        verb === "title" &&
        args.length >= 3 &&
        args.length <= 4 &&
        text(args[2], 256) &&
        (args.length === 3 || text(args[3], EVENTS_DESCRIPTION_LIMIT, true))
    )
        return { type: "change", name: event, change: { type: "content", title: args[2]!, description: args[3] ?? "" } }
    if (verb === "destination" && args.length === 3 && channelId)
        return { type: "change", name: event, change: { type: "destination", channelId } }
    if (verb === "template" && args.length === 3 && (args[2] === "off" || name(args[2])))
        return {
            type: "change",
            name: event,
            change: { type: "template", templateName: args[2] === "off" ? null : args[2]! },
        }
    if (verb === "reminders" && args.length >= 3 && args.length <= 2 + EVENTS_REMINDERS) {
        if (args.length === 3 && args[2] === "off")
            return { type: "change", name: event, change: { type: "reminders", offsets: [] } }
        const offsets = args.slice(2).map((v) => commands.parseArgument(v, minutes))
        if (offsets.every((v) => v !== undefined) && new Set(offsets).size === offsets.length)
            return { type: "change", name: event, change: { type: "reminders", offsets: offsets as number[] } }
    }
    return error
}
