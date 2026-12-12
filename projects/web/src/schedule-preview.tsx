import { useEffect, useState } from "react"
import { calendarValue, templateValue } from "./configuration-values"
import type { FormValues } from "./settings-form"
import type { SchedulesDefinition, SchedulesResolvedDate } from "@neonflux/contracts/schedules"
import { CIVIL_HORIZON_DAYS, civilRepeatText } from "@neonflux/contracts/civil"
import { MessagePreview } from "./message-builder"
import { useAnimatedMount } from "./neonflux-art"
import { localTime } from "./time"

/** A UTC offset in minutes as shown beside a local time, such as UTC+02:00 or UTC-05:30 */
const offsetName = (minutes: number) =>
    `UTC${minutes < 0 ? "-" : "+"}${String(Math.floor(Math.abs(minutes) / 60)).padStart(2, "0")}:${String(Math.abs(minutes) % 60).padStart(2, "0")}`
function ScheduleDates({ dates, zone }: { dates: readonly SchedulesResolvedDate[]; zone: string }) {
    if (!dates.length) return <p className="muted">No upcoming dates</p>
    return (
        <table className="audit-table">
            <caption>Upcoming dates in {zone}</caption>
            <thead>
                <tr>
                    <th>Schedule time</th>
                    <th>Your time</th>
                </tr>
            </thead>
            <tbody>
                {dates.map((date) => (
                    <tr key={date.dueAt}>
                        <td data-label="Schedule time">
                            {date.localMinute.replace("T", " ")} ({offsetName(date.offsetMinutes)})
                        </td>
                        <td data-label="Your time">{localTime(date.dueAt)}</td>
                    </tr>
                ))}
            </tbody>
        </table>
    )
}

// Estimates only. The save still submits the original civil time and the bot resolves the authoritative dates.
function sampleDates(calendar: ReturnType<typeof calendarValue>) {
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
export function ScheduleDraftPreview({ values, enabled }: { values: FormValues; enabled: boolean }) {
    let source, calendar, dates
    try {
        source = values.source ? templateValue(values.source) : undefined
        calendar = calendarValue(values.calendar)
        dates = sampleDates(calendar)
    } catch {
        return null
    }
    return (
        <div aria-live="polite">
            {source && (
                <p>
                    Saved copy · {source.name} v{source.revision}
                </p>
            )}
            {dates.length ? (
                <ScheduleDates dates={dates} zone={calendar.zone} />
            ) : (
                <p>Check the end date and clock change options</p>
            )}
            <p className="field-help">
                Estimated first dates. After saving, enable {enabled ? "this schedule" : "Schedules and this schedule"}{" "}
                to start posting
            </p>
        </div>
    )
}

/** What a saved schedule posts and when, read from its own copied content and its stored upcoming dates, never from the
 *  source's latest version. It mounts only when opened, so the saved message's images load on request */
export function SchedulePreview({ schedule }: { schedule: SchedulesDefinition }) {
    const [open, setOpen] = useState(false),
        [openedAt, setOpenedAt] = useState<number | null>(null),
        presence = useAnimatedMount(open, 260)
    useEffect(() => {
        if (open) setOpenedAt(Date.now())
    }, [open])
    const dates =
            schedule.upcoming ??
            (openedAt === null ? [] : schedule.calendar.dates.filter((date) => date.dueAt > openedAt)),
        nextPostTime = dates[0] ? localTime(dates[0].dueAt) : "Scheduled post"
    return (
        <details
            open={presence.mounted}
            onToggle={(event) => {
                if (presence.isClosing) return
                setOpen(event.currentTarget.open)
            }}
        >
            <summary
                onClick={(event) => {
                    event.preventDefault()
                    setOpen((value) => !value)
                }}
            >
                What it posts and when
            </summary>
            {presence.mounted && (
                <div
                    className="disclosure-collapse"
                    data-state={presence.state}
                    aria-hidden={presence.isClosing || undefined}
                    inert={presence.isClosing ? true : undefined}
                    onTransitionEnd={presence.onTransitionEnd}
                >
                    <div className="disclosure-collapse-inner">
                        <MessagePreview
                            message={schedule.content}
                            heading="Saved message"
                            timestampLabel={nextPostTime}
                        />
                        <p className="muted">{civilRepeatText(schedule.calendar.recurrence)}</p>
                        <ScheduleDates dates={dates} zone={schedule.calendar.zone} />
                    </div>
                </div>
            )}
        </details>
    )
}
