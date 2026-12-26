import type { PublishingContent } from "@neonflux/contracts/publishing-base"
import {
    EventsCalendar,
    EventsReminderOffsets,
    eventsRepeats,
    type EventsResolvedDate,
} from "@neonflux/contracts/events"
import { civilRepeatText } from "@neonflux/contracts/civil"
import { validateCivilCalendar } from "./civilDomain.ts"
import { publishingContent, withFittingField } from "./publishingDomain.ts"
import { decode, fail, integer, text } from "./validation.ts"
export { EVENTS_DAY, EVENTS_BATCH } from "@neonflux/contracts/events"
export const advanceEvent = (n: number) => integer(n + 1, 1, Number.MAX_SAFE_INTEGER)
// Preserve provider tokens while ordering submillisecond membership epochs
export function epochOrder(value: string): bigint {
    const fraction = /\.(\d{1,9})/.exec(value)?.[1] ?? ""
    return BigInt(Math.floor(Date.parse(value) / 1000)) * 1000000000n + BigInt(fraction.padEnd(9, "0"))
}
export const eventOffsets = (value: unknown): number[] => decode(EventsReminderOffsets, value).sort((a, b) => b - a)
export function validateEventCalendar(value: unknown, now = Date.now()): EventsCalendar {
    const r = decode(EventsCalendar, value)
    const durationMinutes = r.durationMinutes
    const supplied = r.dates
    const calendar = validateCivilCalendar(
        {
            localMinute: r.localMinute,
            zone: r.zone,
            fold: r.fold,
            recurrence: r.recurrence,
            dates: supplied.map((date) => ({
                localMinute: date.localMinute,
                instantAt: date.startsAt,
                offsetMinutes: date.offsetMinutes,
            })),
        },
        now,
    )
    const dates: EventsResolvedDate[] = calendar.dates.map((date, index) => {
        if (supplied[index]!.endsAt !== date.instantAt + durationMinutes * 60000)
            fail(400, "Civil offset or UTC binding changed")
        return {
            localMinute: date.localMinute,
            startsAt: date.instantAt,
            endsAt: supplied[index]!.endsAt,
            offsetMinutes: date.offsetMinutes,
        }
    })
    return {
        localMinute: calendar.localMinute,
        zone: calendar.zone,
        fold: calendar.fold,
        recurrence: calendar.recurrence,
        durationMinutes,
        dates,
    }
}
/**
 * An event's card, or a reminder for one date. Both end with how to RSVP when the card has room for it. A card shows the date it takes RSVPs
 * for, which is the event's first stored date until dates pass or move, and a cancelled event's card only says that it was cancelled
 */
export function renderEvent(
    event: {
        name: string
        title: string
        description: string
        calendar?: EventsCalendar
        capacity: number | null
        template?: { content: PublishingContent }
    },
    prefix: string,
    reminder?: { startsAt: number; endsAt: number; occurrenceNo: number },
    first?: { startsAt: number; endsAt: number },
    cancelled = false,
): PublishingContent {
    const calendar = event.calendar
    if (!calendar?.dates.length) fail(409, "Calendar required")
    const date = reminder ?? first ?? calendar.dates[0]!
    const base = event.template?.content ?? { content: "" }
    // Fluxer shows timestamp markup in each reader's own time zone. The bot renders the same card
    const at = (ms: number) => `<t:${Math.floor(ms / 1000)}:f>`
    const rsvp = `${prefix}event rsvp ${event.name}${reminder ? ` ${reminder.occurrenceNo}` : ""}`
    if (cancelled)
        return publishingContent(
            {
                content: base.content,
                embed: {
                    ...base.embed,
                    title: text(event.title, 256),
                    description: event.description,
                    fields: [
                        ...(base.embed?.fields ?? []),
                        { name: "Cancelled", value: "This event does not take place" },
                    ],
                },
            },
            true,
        )
    return publishingContent(
        {
            content: base.content,
            embed: withFittingField(
                {
                    ...base.embed,
                    title: text(event.title, 256),
                    description: event.description,
                    fields: [
                        ...(base.embed?.fields ?? []),
                        {
                            name: reminder || !eventsRepeats(calendar.recurrence) ? "When" : "Next date",
                            value: `${at(date.startsAt)} to ${at(date.endsAt)}\nPlanned in ${calendar.zone} time`,
                        },
                        { name: "Dates", value: civilRepeatText(calendar.recurrence) },
                        {
                            name: "Capacity",
                            value:
                                event.capacity === null
                                    ? "No limit"
                                    : `${event.capacity} seat${event.capacity === 1 ? "" : "s"}`,
                        },
                    ],
                },
                {
                    name: "RSVP",
                    value: reminder
                        ? `Send \`${rsvp} going\` or \`maybe\` here`
                        : `React ✅, ❔ or ❌, or send \`${rsvp} going\` or \`maybe\` here`,
                },
            ),
        },
        true,
    )
}
