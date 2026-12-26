import type {
    EventsResolvedDate,
    EventsDefinition,
    EventsLifecycle,
    EventsChoice,
    EventsNoticePage,
    EventsQueryResult,
    EventsRsvp,
} from "@neonflux/contracts/events"
import { neutralMentions } from "@neonflux/contracts/member-content"
import { civilRepeatText } from "@neonflux/contracts/civil"
import { format } from "@neontechspace/fluxerly/effect"
import { at, code, duration, type Card } from "./reply-style.ts"
import { skippedDate } from "./civil-calendar.ts"

/** When a date runs, shown in each reader's own time, and the zone the event was planned in. The backend's public card uses the same words */
export const eventTimes = (date: Pick<EventsResolvedDate, "startsAt" | "endsAt">) =>
    `${at(date.startsAt)} to ${at(date.endsAt)}`
export const eventWhen = (date: Pick<EventsResolvedDate, "startsAt" | "endsAt">, zone: string) =>
    `${eventTimes(date)}\nPlanned in ${zone} time`
const seats = (capacity: number | null) =>
    capacity === null ? "No limit" : `${capacity} seat${capacity === 1 ? "" : "s"}`
export const eventStates: Record<EventsLifecycle, string> = {
    draft: "Draft",
    open: "Open",
    started: "Started",
    completed: "Completed",
    cancelled: "Cancelled",
}
const minutes = (offsets: readonly number[]) =>
    offsets.length ? `${offsets.map((m) => duration(m * 60)).join(" and ")} before the start` : "Off"
/** An event's staff detail. The name is what every event command takes */
export function eventDetail(event: EventsDefinition, prefix: string, now: number): Card {
    const calendar = event.calendar,
        next = event.next ?? calendar?.dates.find((date) => date.endsAt > now)
    return {
        title: `Event ${event.name}`,
        description: [`**${event.title}**`, event.description].filter(Boolean).join("\n"),
        fields: [
            ["Status", eventStates[event.state]],
            ["Channel", format.channelMention(event.channelId)],
            calendar
                ? ["Next date", next ? eventWhen(next, calendar.zone) : "None left"]
                : [
                      "Dates",
                      event.state === "draft"
                          ? `Not set. Run ${code(`${prefix}event time ${event.name} …`)} before publishing`
                          : "No longer stored",
                  ],
            ...(calendar
                ? [
                      [
                          "Dates",
                          calendar.recurrence.type === "none"
                              ? "Once"
                              : `${civilRepeatText(calendar.recurrence)}. See them with ${code(`${prefix}event dates ${event.name}`)}`,
                      ] as const,
                      ...(event.lastSkipped
                          ? [["Skipped", skippedDate(event.lastSkipped, calendar.zone)] as const]
                          : []),
                  ]
                : []),
            ["Capacity", seats(event.capacity)],
            ["Reminders", minutes(event.reminderOffsets)],
            ...(event.cardPostNo
                ? [
                      [
                          "Card",
                          `Published in ${format.channelMention(event.postId ?? event.channelId)}. See it with ${code(`${prefix}event status ${event.name}`)}`,
                      ] as const,
                  ]
                : []),
        ],
    }
}
const yours: Record<EventsChoice, string> = {
    going: "You're going",
    maybe: "You might go",
    "not-going": "You're not going",
    none: "You have not replied",
}
const theirs: Record<EventsChoice, string> = {
    going: "Going",
    maybe: "Maybe",
    "not-going": "Not going",
    none: "No reply",
}
/** One reply to an event date. A member sees their own as You, others by mention */
export function eventAttendeeText(rsvp: EventsRsvp, viewerId: string) {
    // The queue order only ever grows, so it is not the member's place in line once someone ahead leaves it
    const waiting = "on the waiting list"
    if (rsvp.userId === viewerId)
        return `${yours[rsvp.choice]}${rsvp.allocation === "seat" ? ", and you have a seat" : rsvp.allocation === "waitlist" ? `, and you are ${waiting}` : ""}`
    return `${format.userMention(rsvp.userId)}: ${theirs[rsvp.choice]}${rsvp.allocation === "seat" ? ", has a seat" : rsvp.allocation === "waitlist" ? `, ${waiting}` : ""}`
}
/** One line of the event list */
export function eventLine(event: Extract<EventsQueryResult, { type: "agenda" }>["events"][number], now: number) {
    const { startsAt, endsAt, state } = event,
        when =
            state === "cancelled" || state === "completed"
                ? `${eventStates[state].toLowerCase()}${endsAt !== undefined && endsAt <= now ? `, ended ${at(endsAt)}` : ""}`
                : state === "draft"
                  ? `draft${startsAt === undefined ? "" : ` for ${at(startsAt)}`}`
                  : startsAt === undefined
                    ? "no date left"
                    : startsAt > now
                      ? at(startsAt)
                      : `running until ${at(endsAt!)}`
    return `**${event.name}** ${event.title}, ${when}`
}
/** The DM to a member whose ✅ put them on the waiting list */
export const eventWaitingCard = (title: string, startsAt: number): Card => ({
    title: "You are on the waiting list",
    description: `**${neutralMentions(title)}** is full. NeonFlux tells you when you get a seat`,
    fields: [["Starts", at(startsAt)]],
})
/** The DM to a member from the waiting list who got a seat */
export const eventSeatCard = (title: string, startsAt: number): Card => ({
    title: "You have a seat",
    description: `A seat became free for you at **${neutralMentions(title)}**`,
    fields: [["Starts", at(startsAt)]],
})
/** The DM that tells a member which dates they replied Going or Maybe to moved or were cancelled */
export function eventNoticeCard(
    page: Pick<EventsNoticePage, "title" | "channelId" | "cancelled">,
    target: EventsNoticePage["targets"][number],
    prefix: string,
): Card {
    const title = `**${neutralMentions(page.title)}**`
    if (page.cancelled) {
        const [first] = target.dates,
            more = target.dates.length - 1 + target.more
        return {
            title: "Event cancelled",
            description: `${title} does not take place`,
            fields: [
                [
                    "Was planned for",
                    `${at(first!.fromStartsAt)}${more ? ` and ${more} more date${more === 1 ? "" : "s"}` : ""}`,
                ],
                ["Your answer", theirs[first!.choice]],
            ],
        }
    }
    return {
        title: "Event changed",
        description: title,
        fields: [
            ...target.dates.map(
                (date) =>
                    [
                        `Date #${date.occurrenceNo}`,
                        date.cancelled
                            ? "Cancelled"
                            : `Now starts ${at(date.startsAt)}, not ${at(date.fromStartsAt)}\nYour answer stays ${theirs[date.choice]}`,
                    ] as const,
            ),
            ...(target.more
                ? [
                      [
                          "More dates",
                          `${target.more} more changed. ${code(`${prefix}event mine`)} in ${format.channelMention(page.channelId)} lists them`,
                      ] as const,
                  ]
                : []),
        ],
    }
}
