import { CIVIL_RANGE_REASON, civilPastRange } from "@neonflux/contracts/civil"
import { eventsDurationProblem } from "@neonflux/contracts/events"
import { isId, isName } from "@neonflux/contracts/common"
import type { PublishingKind } from "@neonflux/contracts/publishing-base"
import type { DashboardEventCalendar, DashboardScheduleCalendar } from "@neonflux/backend/dashboard-contracts"
import { FormInputError } from "./settings-form"

/** A form whose action cannot be undone by accident stops until its box is ticked */
export function confirmValue(value: string | boolean | undefined, action: string) {
    if (!value) throw new FormInputError(`Confirm ${action}`)
}
export function numberValue(value: string | boolean | undefined, min: number, max: number, label: string): number {
    const parsed = typeof value === "string" && /^-?\d+$/.test(value.trim()) ? Number(value) : NaN
    if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max)
        throw new FormInputError(`Choose ${label} between ${min} and ${max}`)
    return parsed
}
const DURATION_UNITS = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 } as const
/**
 * A duration in the chat command's form, such as 90s, 30m, 12h, 7d, 2w or 1d12h. Units come in w, d, h, m, s order and
 * each at most once, as in chat. With optional set, an empty string returns null
 */
export function durationValue(
    value: string | boolean | undefined,
    minSeconds: number,
    maxSeconds: number,
    label: string,
    options: { optional: true; rangeText?: string },
): number | null
export function durationValue(
    value: string | boolean | undefined,
    minSeconds: number,
    maxSeconds: number,
    label: string,
    options?: { optional?: false; rangeText?: string },
): number
export function durationValue(
    value: string | boolean | undefined,
    minSeconds: number,
    maxSeconds: number,
    label: string,
    options?: { optional?: boolean; rangeText?: string },
): number | null {
    const text = typeof value === "string" ? value.trim().toLowerCase() : ""
    if (!text && options?.optional) return null
    const match = text
        ? /^(?:(\d{1,8})w)?(?:(\d{1,8})d)?(?:(\d{1,8})h)?(?:(\d{1,8})m)?(?:(\d{1,8})s)?$/.exec(text)
        : null
    const seconds = match
        ? (["w", "d", "h", "m", "s"] as const).reduce(
              (sum, unit, index) => sum + Number(match[index + 1] ?? 0) * DURATION_UNITS[unit],
              0,
          )
        : 0
    if (seconds < minSeconds || seconds > maxSeconds) {
        const range = options?.rangeText ?? `from ${durationText(minSeconds)} to ${durationText(maxSeconds)}`
        throw new FormInputError(
            `Enter the ${label} as a number with s, m, h, d or w, such as 7d or 1d12h, ${range}${options?.optional ? ", or leave it empty" : ""}`,
        )
    }
    return seconds
}
export function durationText(seconds: number | undefined): string {
    if (seconds === undefined) return ""
    const [unit, size] = Object.entries(DURATION_UNITS)
        .reverse()
        .find(([, size]) => seconds % size === 0)!
    return `${seconds / size}${unit}`
}
/** A calendar day, YYYY-MM-DD, that exists */
function dateValue(value: unknown): string {
    if (
        typeof value !== "string" ||
        !/^\d{4}-\d\d-\d\d$/.test(value) ||
        new Date(`${value}T00:00Z`).toISOString().slice(0, 10) !== value
    )
        throw new FormInputError("Choose the last date of the repeat")
    return value
}
export function idValue(value: string | boolean | undefined, label: string): string {
    const parsed = typeof value === "string" ? value.trim() : ""
    if (!isId(parsed)) throw new FormInputError(`Enter a valid ${label}`)
    return parsed
}
function arrayValue(value: string | boolean | undefined, label: string): unknown[] {
    try {
        const parsed: unknown = JSON.parse(String(value))
        if (Array.isArray(parsed)) return parsed
    } catch {
        /* Report a readable form error below */
    }
    throw new FormInputError(`Review ${label}`)
}
export function idsValue(value: string | boolean | undefined, max: number, label: string): string[] {
    const parsed = arrayValue(value, label).map((value) =>
        idValue(typeof value === "string" ? value : undefined, label),
    )
    if (parsed.length > max || new Set(parsed).size !== parsed.length)
        throw new FormInputError(`Choose up to ${max} distinct ${label}`)
    return parsed
}
export function stringsValue(
    value: string | boolean | undefined,
    max: number,
    maxLength: number,
    label: string,
): string[] {
    const parsed = arrayValue(value, label)
    if (
        parsed.length > max ||
        parsed.some((value) => typeof value !== "string" || !value.trim() || value.length > maxLength)
    )
        throw new FormInputError(`Enter up to ${max} ${label}, each with one to ${maxLength} characters`)
    return parsed as string[]
}
// Letters that have no accent to take off, such as ß
const plainLetters: Record<string, string> = {
    ß: "ss",
    æ: "ae",
    œ: "oe",
    ø: "o",
    ł: "l",
    đ: "d",
    ð: "d",
    þ: "th",
    ı: "i",
}
/** The name chat commands use, made from a person's own wording, such as movie-night from Movie Night. It is empty when the wording has no
 *  letter from a to z and no digit */
export function nameFrom(value: string | boolean | undefined): string {
    const name = String(value ?? "")
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/[ßæœøłđðþı]/g, (letter) => plainLetters[letter]!)
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^[-_]+|-+$/g, "")
        .slice(0, 32)
        .replace(/-+$/, "")
    return isName(name) ? name : ""
}
/** The first name nothing else has yet: The base itself, or the base with a number */
export function freeName(base: string, taken: ReadonlySet<string> | readonly string[]) {
    const names = new Set(taken)
    let name = base
    for (let no = 2; names.has(name); no++) name = `${base.slice(0, 31 - String(no).length)}-${no}`
    return name
}
export function nameValue(value: string | boolean | undefined, label: string): string {
    const name = nameFrom(value)
    if (!name) throw new FormInputError(`Write a ${label} with letters from a to z or digits`)
    return name
}
export function templateValue(value: string | boolean | undefined): {
    kind: PublishingKind
    name: string
    revision: number
} {
    try {
        const parsed = JSON.parse(String(value)) as { kind: PublishingKind; name: string; revision: number }
        if (
            (parsed.kind !== "draft" && parsed.kind !== "template") ||
            !Number.isSafeInteger(parsed.revision) ||
            parsed.revision < 1
        )
            throw new Error()
        return { kind: parsed.kind, name: nameValue(parsed.name, "template or draft name"), revision: parsed.revision }
    } catch {
        throw new FormInputError("Choose a saved draft or template version")
    }
}
export function calendarValue(value: string | boolean | undefined, event: true): DashboardEventCalendar
export function calendarValue(value: string | boolean | undefined, event?: false): DashboardScheduleCalendar
export function calendarValue(
    value: string | boolean | undefined,
    event = false,
): DashboardEventCalendar | DashboardScheduleCalendar {
    try {
        const parsed = JSON.parse(String(value)) as DashboardEventCalendar
        if (
            !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(parsed.localMinute) ||
            !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(parsed.zone) ||
            !["reject", "earlier", "later"].includes(parsed.fold)
        )
            throw new Error()
        const repeat = parsed.recurrence
        // A repeat ends after a number of dates, on a date, or never
        const recurrence =
            repeat.type === "none"
                ? { type: "none" as const }
                : {
                      type: repeat.type,
                      interval: numberValue(String(repeat.interval), 1, Number.MAX_SAFE_INTEGER, "recurrence interval"),
                      ...(repeat.count !== undefined
                          ? { count: numberValue(String(repeat.count), 1, Number.MAX_SAFE_INTEGER, "number of dates") }
                          : {}),
                      ...(repeat.until !== undefined ? { until: dateValue(repeat.until) } : {}),
                  }
        if (!["none", "daily", "weekly"].includes(recurrence.type)) throw new Error()
        if (repeat.type !== "none" && repeat.count !== undefined && repeat.until !== undefined)
            throw new FormInputError("End a repeat after a number of dates or on a date, not both")
        const calendar: DashboardScheduleCalendar = {
            localMinute: parsed.localMinute,
            zone: parsed.zone,
            fold: parsed.fold,
            recurrence,
        }
        if (civilPastRange(calendar)) throw new FormInputError(CIVIL_RANGE_REASON)
        if (!event) return calendar
        // A repeat's dates last at most 180 days and a single date until the calendar's last day
        const timed = {
            ...calendar,
            durationMinutes: numberValue(
                String(parsed.durationMinutes),
                1,
                Number.MAX_SAFE_INTEGER,
                "duration minutes",
            ),
        }
        const problem = eventsDurationProblem(timed)
        if (problem) throw new FormInputError(problem)
        return timed
    } catch (error) {
        if (error instanceof FormInputError) throw error
        throw new FormInputError("Choose a valid date, time, and timezone")
    }
}
