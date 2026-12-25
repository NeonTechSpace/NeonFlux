import { calendarValue } from "./configuration-values"
import type { SchedulesResolvedDate } from "@neonflux/contracts/schedules"
import { CIVIL_HORIZON_DAYS } from "@neonflux/contracts/civil"
import type { PublishingContent } from "@neonflux/contracts/publishing-base"
import type { MentionNames } from "./mentions"
import { MessagePreview } from "./message-builder"
import { shortTime } from "./form-parts"

// Estimates only. The save still submits the original civil time and the bot resolves the authoritative dates.
export function sampleDates(calendar: ReturnType<typeof calendarValue>) {
    const { recurrence, zone, localMinute, fold } = calendar
    const formatter = new Intl.DateTimeFormat("en-GB", {
        timeZone: zone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
    })
    const localAt = (at: number) => {
        const parts = Object.fromEntries(formatter.formatToParts(at).map(({ type, value }) => [type, value]))
        return Date.parse(
            parts.year + "-" + parts.month + "-" + parts.day + "T" + parts.hour + ":" + parts.minute + "Z",
        )
    }
    const dates: SchedulesResolvedDate[] = []
    const first = Date.parse(localMinute + "Z")
    const repeat = recurrence.type === "none" ? undefined : recurrence
    const step = (repeat?.interval ?? 1) * (repeat?.type === "weekly" ? 7 : 1)
    for (let i = 0; i < Math.min(3, repeat ? (repeat.count ?? 3) : 1); i++) {
        if (i * step > CIVIL_HORIZON_DAYS) break
        const local = first + i * step * 86400000
        const minute = new Date(local).toISOString().slice(0, 16)
        if (repeat?.until && minute.slice(0, 10) > repeat.until) break
        // Both sides of a clock change may supply a valid offset. Round-trip to exclude missing local times.
        const offsets = new Set([local - 86400000, local, local + 86400000].map((at) => localAt(at) - at))
        const choices = [...offsets]
            .map((offset) => local - offset)
            .filter((at) => localAt(at) === local)
            .sort((a, b) => a - b)
        if (!choices.length || (choices.length > 1 && fold === "reject")) break
        const dueAt = fold === "later" ? choices.at(-1)! : choices[0]!
        if (dates.length && dueAt - dates[0]!.dueAt > CIVIL_HORIZON_DAYS * 86400000) break
        dates.push({ localMinute: minute, dueAt, offsetMinutes: (local - dueAt) / 60000 })
    }
    return dates
}

/** The next posts, each in the viewer's own time and, when that differs, in the schedule's */
export function ScheduleDates({ dates, zone }: { dates: readonly SchedulesResolvedDate[]; zone: string }) {
    const elsewhere = ({ dueAt, offsetMinutes }: SchedulesResolvedDate) =>
        -new Date(dueAt).getTimezoneOffset() !== offsetMinutes
    return (
        <ol className="next-posts" aria-label="Next posts">
            {dates.map((date) => (
                <li key={date.dueAt}>
                    <time dateTime={new Date(date.dueAt).toISOString()}>{shortTime(date.dueAt)}</time>
                    {elsewhere(date) && (
                        <small>
                            {date.localMinute.slice(11)} in {zone.split("/").at(-1)!.replaceAll("_", " ")}
                        </small>
                    )}
                </li>
            ))}
        </ol>
    )
}

/** What a schedule posts and when. A saved schedule shows its own copy of the message, never the message's latest version */
export function SchedulePreview({
    content,
    channel,
    dates,
    zone,
    problem,
    names,
}: {
    content: PublishingContent | undefined
    channel: string | undefined
    dates: readonly SchedulesResolvedDate[]
    zone: string
    problem?: string | undefined
    names?: MentionNames | undefined
}) {
    return (
        <div className="schedule-preview">
            <MessagePreview
                message={content ?? { content: "" }}
                channelLabel={channel}
                timestampLabel={dates[0] ? shortTime(dates[0].dueAt) : "Not planned yet"}
                names={names}
                warning=""
            />
            {dates.length > 0 && <ScheduleDates dates={dates} zone={zone} />}
            {problem && (
                <p className="notice" role="status">
                    {problem}
                </p>
            )}
        </div>
    )
}
