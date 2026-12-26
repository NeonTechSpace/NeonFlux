import { useContext, useEffect, useRef, useState } from "react"
import {
    EVENTS_DESCRIPTION_LIMIT,
    EVENTS_REMINDERS,
    EVENTS_REMINDER_RANGE_MINUTES,
    eventsRepeats,
    eventsReminderProblem,
} from "@neonflux/contracts/events"
import type { EventsDefinition } from "@neonflux/contracts/events"
import { civilEvery, civilRepeatText } from "@neonflux/contracts/civil"
import type { CivilRecurrence } from "@neonflux/contracts/civil"
import type { DashboardConfigurationDataMap } from "@neonflux/backend/dashboard-contracts"
import type { PublishingContent } from "@neonflux/contracts/publishing-base"
import { ConfigForm, ConfigurationFreshContext, ConfigurationPages, rowCard } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { MemberField, NameField, NumberField } from "./configuration-fields"
import {
    calendarValue,
    confirmValue,
    durationValue,
    freeName,
    idValue,
    nameFrom,
    nameValue,
    numberValue,
    stringsValue,
    templateValue,
} from "./configuration-values"
import { hasRowDraft, useDraftScope, useDraftVersion } from "./drafts"
import { useSavedContent } from "./saved-message"
import { Item, Items } from "./page-parts"
import {
    Adder,
    Amount,
    channelName,
    Choices,
    Fold,
    Gone,
    lengthText,
    Mark,
    NumberAmount,
    Plain,
    plural,
    PowerForm,
    Posted,
    SavedPicker,
    shortTime,
    snapshotOf,
    Split,
    useSteps,
    viewerZone,
    wordsOf,
    zoneName,
    zonedMoment,
} from "./form-parts"
import { FormInputError, SettingsForm } from "./settings-form"
import type { FieldWords, FormSaveMeta, FormValues } from "./settings-form"
import { PAGE_WINDOW } from "./configuration-live"
import { SearchPicker } from "./search-picker"
import { postChannels } from "./catalog-options"

// A reminder lead has at most as many digits as the longest one a calendar allows
const REMINDER_DIGITS = String(EVENTS_REMINDER_RANGE_MINUTES).length

const clocks = [
        { value: "reject", label: "Ask for another time" },
        { value: "earlier", label: "The first one" },
        { value: "later", label: "The second one" },
    ],
    endings = [
        { value: "never", label: "No end" },
        { value: "count", label: "After some dates" },
        { value: "until", label: "A last day" },
    ]
const initialCalendar = { localMinute: "", zone: "UTC", fold: "reject", recurrence: { type: "none" } }
// Once a repeat's first date has started, the form starts at its next date and counts the dates left from there, so a change
// continues the repeat instead of asking for a start in the past. A count with no date left leaves the end to choose
function civilCalendar(calendar: EventsDefinition["calendar"], resume?: EventsDefinition["resume"]) {
    if (!calendar) return JSON.stringify({ ...initialCalendar, durationMinutes: 60 })
    const { dates: _dates, ...civil } = calendar
    if (!resume || civil.recurrence.type === "none") return JSON.stringify(civil)
    const { count: _count, ...recurrence } = civil.recurrence
    return JSON.stringify({
        ...civil,
        localMinute: resume.localMinute,
        recurrence: { ...recurrence, ...(resume.count ? { count: resume.count } : {}) },
    })
}
/** What a calendar form says once every date of a counted repeat has started, as chat does */
export const NEW_END = "Every date of this repeat has started. Choose how it ends from its next date before you save"
type Edit = (key: string, value: string | boolean) => void

type EventRow = DashboardConfigurationDataMap["events"]["events"][number]
const calendarKeys = ["at", "minutes", "zone", "fold", "repeat", "interval", "ends", "count", "until"] as const
const zones = ["UTC", ...Intl.supportedValuesOf("timeZone")].map((zone) => ({ id: zone, name: zone }))

/** Everything an event's form edits, as its fields hold it */
function eventValues(event: EventRow | undefined): FormValues {
    const calendar = event?.calendar
            ? (JSON.parse(civilCalendar(event.calendar, event.resume)) as {
                  localMinute: string
                  zone: string
                  fold: string
                  durationMinutes: number
                  recurrence: CivilRecurrence
              })
            : undefined,
        repeat = calendar && calendar.recurrence.type !== "none" ? calendar.recurrence : undefined
    return {
        title: event?.title ?? "",
        description: event?.description ?? "",
        channelId: event?.channelId ?? "",
        at: calendar?.localMinute ?? "",
        minutes: String(calendar?.durationMinutes ?? 60),
        zone: calendar?.zone ?? viewerZone(),
        fold: calendar?.fold ?? "reject",
        repeat: repeat?.type ?? "none",
        interval: String(repeat?.interval ?? 1),
        ends: repeat?.count !== undefined ? "count" : repeat?.until !== undefined ? "until" : "never",
        count: String(repeat?.count ?? 4),
        until: repeat?.until ?? "",
        unlimited: (event?.capacity ?? null) === null,
        capacity: String(event?.capacity ?? 20),
        reminders: JSON.stringify([...(event?.reminderOffsets ?? [1440, 60])].sort((a, b) => b - a).map(String)),
        source: event?.template
            ? JSON.stringify({ kind: "template", name: event.template.name, revision: event.template.revision })
            : "",
    }
}
function eventCalendar(values: FormValues) {
    return calendarValue(
        JSON.stringify({
            localMinute: values.at,
            zone: values.zone,
            fold: values.fold,
            durationMinutes: values.minutes,
            recurrence:
                values.repeat === "none"
                    ? { type: "none" }
                    : {
                          type: values.repeat,
                          interval: values.interval,
                          ...(values.ends === "count" ? { count: values.count } : {}),
                          ...(values.ends === "until" ? { until: values.until } : {}),
                      },
        }),
        true,
    )
}
const reminderOffsets = (values: FormValues) =>
    stringsValue(values.reminders, EVENTS_REMINDERS, REMINDER_DIGITS, "reminders")
        .map((value) => numberValue(value, 1, EVENTS_REMINDER_RANGE_MINUTES, "reminder minutes"))
        .sort((a, b) => b - a)
/** A short name for commands, made from the title */
function shortName(title: string, taken: readonly string[]) {
    return freeName(nameFrom(title) || "event", taken)
}

/** The card members see. The bot writes the same one from the event's saved text, dates and seats */
function eventCard(values: FormValues, name: string, prefix: string, base?: PublishingContent): PublishingContent {
    const start = zonedMoment(String(values.at), String(values.zone), String(values.fold))
    let repeat = "Once"
    try {
        if (values.repeat !== "none") repeat = civilRepeatText(eventCalendar(values).recurrence)
    } catch {
        // The form names what is missing once it is sent
    }
    return {
        content: base?.content ?? "",
        embed: {
            ...base?.embed,
            title: String(values.title).trim() || "Your event",
            description: String(values.description),
            fields: [
                ...(base?.embed?.fields ?? []),
                {
                    name: values.repeat === "none" ? "When" : "Next date",
                    value: start
                        ? `${shortTime(start)} to ${shortTime(start + (Number(values.minutes) || 0) * 60000)}\nPlanned in ${String(values.zone)} time`
                        : "Choose a day and time",
                },
                { name: "Dates", value: repeat },
                {
                    name: "Capacity",
                    value: values.unlimited
                        ? "No limit"
                        : `${values.capacity} seat${values.capacity === "1" ? "" : "s"}`,
                },
                {
                    name: "RSVP",
                    value: `React ✅, ❔ or ❌, or send \`${prefix}event rsvp ${name} going\` or \`maybe\` here`,
                },
            ],
        },
    }
}

/** The card in its channel, built on the saved message that is chosen right now */
function EventPreview({
    section,
    values,
    name,
    event,
}: {
    section: ConfigSectionProps<"events">
    values: FormValues
    name: string
    event?: EventRow | undefined
}) {
    const source = String(values.source),
        own = event?.template && source === eventValues(event).source,
        read = useSavedContent(
            { previewConnection: section.previewConnection, serverId: section.remote.serverId },
            own ? "" : source,
        )
    return (
        <Posted
            channel={values.channelId ? channelName(section.catalog, String(values.channelId)) : undefined}
            message={eventCard(values, name, section.prefix ?? "!", own ? event.template?.content : read)}
            reactions={["✅", "❔", "❌"]}
        />
    )
}
function WhatFields({ values, edit, disabled }: { values: FormValues; edit: Edit; disabled: boolean }) {
    return (
        <>
            <label>
                What
                <input
                    required
                    maxLength={256}
                    placeholder="Game night"
                    value={String(values.title)}
                    disabled={disabled}
                    onChange={(event) => edit("title", event.target.value)}
                />
            </label>
            <label>
                Details
                <textarea
                    maxLength={EVENTS_DESCRIPTION_LIMIT}
                    rows={3}
                    value={String(values.description)}
                    disabled={disabled}
                    onChange={(event) => edit("description", event.target.value)}
                />
            </label>
        </>
    )
}
const lengths = [30, 60, 120, 180].map((minutes) => ({ value: String(minutes), label: lengthText(minutes) }))
const rhythms = [
    { value: "none", label: "Once" },
    { value: "daily/1", label: "Every day" },
    { value: "weekly/1", label: "Every week" },
    { value: "weekly/2", label: "Every 2 weeks" },
]
function WhenFields({
    values,
    edit,
    disabled,
    required = false,
}: {
    values: FormValues
    edit: Edit
    disabled: boolean
    required?: boolean
}) {
    return (
        <>
            <label>
                When, {zoneName(values.zone)}
                <input
                    required={required}
                    type="datetime-local"
                    step={60}
                    value={String(values.at)}
                    disabled={disabled}
                    onChange={(event) => edit("at", event.target.value)}
                />
            </label>
            <NumberAmount
                label="How long"
                field="Minutes"
                value={String(values.minutes)}
                options={lengths}
                min={1}
                max={Number.MAX_SAFE_INTEGER}
                disabled={disabled}
                onChange={(value) => edit("minutes", value)}
            />
            <Amount
                label="How often"
                value={values.repeat === "none" ? "none" : `${values.repeat}/${values.interval}`}
                options={rhythms}
                disabled={disabled}
                onOther={() => {
                    if (values.repeat === "none") edit("repeat", "weekly")
                }}
                onChange={(value) => {
                    const [repeat, interval] = value.split("/")
                    edit("repeat", repeat!)
                    if (interval) edit("interval", interval)
                }}
            >
                <div className="play-inline-fields">
                    <NumberField
                        label="Every"
                        value={String(values.interval)}
                        min={1}
                        max={Number.MAX_SAFE_INTEGER}
                        disabled={disabled}
                        onChange={(value) => edit("interval", value)}
                    />
                    <label>
                        Unit
                        <select
                            value={values.repeat === "daily" ? "daily" : "weekly"}
                            disabled={disabled}
                            onChange={(event) => edit("repeat", event.target.value)}
                        >
                            <option value="daily">Days</option>
                            <option value="weekly">Weeks</option>
                        </select>
                    </label>
                </div>
            </Amount>
            {values.repeat !== "none" && (
                <>
                    <Choices
                        label="Until when"
                        value={String(values.ends)}
                        options={endings}
                        disabled={disabled}
                        onChange={(ends) => {
                            edit("ends", ends)
                            if (ends === "until" && !values.until) edit("until", String(values.at).slice(0, 10))
                        }}
                    />
                    {values.ends === "count" && (
                        <NumberField
                            label="Number of dates"
                            value={String(values.count)}
                            min={1}
                            max={Number.MAX_SAFE_INTEGER}
                            disabled={disabled}
                            onChange={(value) => edit("count", value)}
                        />
                    )}
                    {values.ends === "until" && (
                        <label>
                            Last day
                            <input
                                required
                                type="date"
                                value={String(values.until)}
                                disabled={disabled}
                                onChange={(event) => edit("until", event.target.value)}
                            />
                        </label>
                    )}
                </>
            )}
        </>
    )
}
function ZoneFields({ values, edit, disabled }: { values: FormValues; edit: Edit; disabled: boolean }) {
    return (
        <>
            <SearchPicker
                label="Time zone"
                options={zones}
                value={values.zone ? [String(values.zone)] : []}
                disabled={disabled}
                onChange={(ids) => edit("zone", ids[0] ?? "")}
            />
            <Choices
                label="If the clocks change and the time comes twice"
                value={String(values.fold)}
                options={clocks}
                disabled={disabled}
                onChange={(fold) => edit("fold", fold)}
            />
        </>
    )
}
const usualReminders = [10, 60, 1440, 10080]
/** How long before the start members hear of it again. Any number of them at once */
function ReminderFields({
    value,
    onChange,
    disabled,
}: {
    value: string
    onChange: (value: string) => void
    disabled: boolean
}) {
    const chosen = JSON.parse(value) as string[],
        [own, setOwn] = useState(""),
        [problem, setProblem] = useState("")
    const offered = [...new Set([...usualReminders.map(String), ...chosen])].sort((a, b) => Number(a) - Number(b))
    const set = (next: string[]) => onChange(JSON.stringify(next.sort((a, b) => Number(b) - Number(a))))
    const add = () => {
        try {
            const seconds = durationValue(own, 60, EVENTS_REMINDER_RANGE_MINUTES * 60, "time before the start", {
                rangeText: "at least 1m",
            })
            const minutes = String(Math.round(seconds / 60))
            if (!chosen.includes(minutes)) set([...chosen, minutes])
            setOwn("")
            setProblem("")
        } catch (error) {
            setProblem(error instanceof Error ? error.message : "Enter a time such as 3h")
        }
    }
    return (
        <fieldset className="play-choices" disabled={disabled}>
            <legend>Remind members before it starts</legend>
            <div>
                {offered.map((minutes) => (
                    <label key={minutes} className="play-choice">
                        <input
                            type="checkbox"
                            checked={chosen.includes(minutes)}
                            onChange={(event) =>
                                set(
                                    event.target.checked
                                        ? [...chosen, minutes]
                                        : chosen.filter((other) => other !== minutes),
                                )
                            }
                        />
                        <span>{lengthText(Number(minutes))}</span>
                    </label>
                ))}
            </div>
            {chosen.length < EVENTS_REMINDERS ? (
                <Fold summary="Another time before">
                    <div className="play-inline-fields">
                        <label>
                            Time before the start
                            <input
                                maxLength={16}
                                placeholder="3h"
                                value={own}
                                onChange={(event) => setOwn(event.target.value)}
                                onKeyDown={(event) => {
                                    if (event.key !== "Enter") return
                                    event.preventDefault()
                                    add()
                                }}
                            />
                        </label>
                        <button type="button" className="secondary" disabled={!own.trim()} onClick={add}>
                            Add reminder
                        </button>
                    </div>
                    {problem && (
                        <p role="alert" className="notice error">
                            {problem}
                        </p>
                    )}
                </Fold>
            ) : (
                <p className="field-help">That is the most reminders an event can have, {EVENTS_REMINDERS} of them</p>
            )}
        </fieldset>
    )
}

/** The date to show for an event: The next one that has not ended, or else its last known one */
const nextDate = (event: EventRow) => {
    const dates = event.occurrences?.length ? event.occurrences : (event.calendar?.dates ?? [])
    return dates.find((date) => date.endsAt > Date.now()) ?? dates.at(-1)
}
function eventMark(event: EventRow) {
    switch (event.state) {
        case "draft":
            return <Mark tone="setup">Not posted yet</Mark>
        case "open":
            return <Mark tone="on">Open</Mark>
        case "started":
            return <Mark tone="on">Started</Mark>
        case "completed":
            return <Mark tone="off">Over</Mark>
        case "cancelled":
            return <Mark tone="off">Cancelled</Mark>
    }
}
function DateTile({ at }: { at: number | undefined }) {
    const date = at === undefined ? undefined : new Date(at)
    return (
        <span className="play-date-tile" aria-hidden="true" data-empty={date ? undefined : "true"}>
            <span>{date ? date.toLocaleString(undefined, { month: "short" }) : "Date"}</span>
            <b>{date ? date.getDate() : "?"}</b>
        </span>
    )
}

export function EventSettings(props: ConfigSectionProps<"events">) {
    const { data, jobs } = props.remote,
        snapshot = snapshotOf(props.remote),
        common = { queue: props.queue, connected: props.connected, jobs },
        run = useSteps(props)
    const scope = useDraftScope(),
        fresh = useContext(ConfigurationFreshContext)
    useDraftVersion()
    const channelField = (values: FormValues, edit: Edit, disabled: boolean) => (
        <SearchPicker
            catalog
            label="Where"
            options={postChannels(props.catalog)}
            loading={props.catalogLoading}
            allowManual={props.catalogError}
            value={values.channelId ? [String(values.channelId)] : []}
            disabled={disabled}
            onChange={(ids) => edit("channelId", ids[0] ?? "")}
        />
    )
    // A new event is created first and gets its date right after. Its item opens as soon as it is in the list
    const [created, setCreated] = useState<{ name: string; calendar: ReturnType<typeof eventCalendar> }>()
    const [dating, setDating] = useState<{ eventNo: number; error?: string }>()
    const requestedPages = useRef(new Set<string>())
    const createdTitle = useRef<HTMLSpanElement>(null)
    const open = useRef(true)
    useEffect(() => {
        open.current = true
        return () => {
            open.current = false
        }
    }, [])
    const createdDraft =
        fresh && created
            ? data.events.find((event) => event.name === created.name && event.state === "draft")
            : undefined
    // New drafts sort last. Look through at most one page window before offering manual pagination.
    const nextEvents = props.remote.nextCursors?.events
    useEffect(() => {
        if (
            !created ||
            !fresh ||
            !props.connected ||
            createdDraft ||
            !nextEvents ||
            !props.loadPage ||
            props.loadingPage
        )
            return
        const seen = requestedPages.current
        if (seen.has(nextEvents) || seen.size >= PAGE_WINDOW) return
        seen.add(nextEvents)
        props.loadPage("events", nextEvents)
    }, [created, fresh, props.connected, createdDraft, nextEvents, props.loadPage, props.loadingPage])
    useEffect(() => {
        if (!created || !createdDraft) return
        const { calendar } = created,
            { eventNo } = createdDraft
        const summary = createdTitle.current?.closest("summary"),
            details = summary?.closest("details")
        if (details && !details.open) details.open = true
        summary?.focus({ preventScroll: true })
        summary?.scrollIntoView?.({ block: "nearest" })
        setCreated(undefined)
        if (createdDraft.calendar) return
        setDating({ eventNo })
        run([
            (current) => {
                const event = current.events.find((row) => row.eventNo === eventNo)
                return event && !event.calendar
                    ? { type: "calendar", eventNo, expectedRevision: event.revision, calendar }
                    : undefined
            },
        ]).then(
            (result) => {
                if ("saved" in result && result.saved) setDating(undefined)
                else setDating({ eventNo, error: "The settings changed elsewhere in the meantime" })
            },
            (error: unknown) =>
                setDating({
                    eventNo,
                    error: error instanceof FormInputError ? error.message : "The bot did not answer",
                }),
        )
    }, [created, createdDraft, run])

    const active = data.events
            .filter((event) => event.state !== "completed" && event.state !== "cancelled")
            .sort((a, b) => (nextDate(a)?.startsAt ?? Infinity) - (nextDate(b)?.startsAt ?? Infinity)),
        past = data.events.filter((event) => event.state === "completed" || event.state === "cancelled")
    const item = (event: EventRow) => {
        const row = String(event.eventNo),
            { missing, card } = rowCard(common, props.removedDefinitions, row),
            next = nextDate(event),
            answers = event.occurrences?.find((date) => date.startsAt === next?.startsAt),
            over = event.state === "completed" || event.state === "cancelled"
        return (
            <Item
                key={event.eventNo}
                row={row}
                name={
                    <>
                        <DateTile at={next?.startsAt} />
                        <span ref={createdDraft === event ? createdTitle : undefined}>{event.title}</span>
                    </>
                }
                mark={eventMark(event)}
                about={[
                    next ? shortTime(next.startsAt) : "No date yet",
                    event.calendar && eventsRepeats(event.calendar.recurrence)
                        ? civilEvery(event.calendar.recurrence as Exclude<CivilRecurrence, { type: "none" }>)
                        : "",
                    `#${channelName(props.catalog, event.channelId)}`,
                    event.state !== "draft" && !over && answers
                        ? `${answers.going} going${answers.waitlisted ? `, ${answers.waitlisted} waiting` : ""}`
                        : "",
                ]
                    .filter(Boolean)
                    .join(" · ")}
            >
                {() => (
                    <>
                        <Gone missing={missing} />
                        {(!over || missing || hasRowDraft(scope, row)) && (
                            <EventForm
                                event={event}
                                section={props}
                                run={run}
                                card={card}
                                missing={Boolean(missing)}
                                locked={over}
                                channelField={channelField}
                                dating={dating?.eventNo === event.eventNo ? dating : undefined}
                            />
                        )}
                        <EndForms event={event} card={card} snapshot={snapshot} />
                    </>
                )}
            </Item>
        )
    }
    return (
        <div className="role-section">
            <PowerForm<"events">
                section={props}
                title="Events"
                on={data.settings.enabled}
                carries
                operation={(enabled, now) => ({
                    type: "settings",
                    expectedRevision: now.settings.revision,
                    enabled,
                })}
                waiting={active.length > 0 && "Events are off, so no reminders go out and nobody can answer"}
            />
            {active.length > 0 && <Items label="Events">{active.map(item)}</Items>}
            {created && !createdDraft && nextEvents && (
                <div className="notice" role="status">
                    Looking for the new event on later pages
                </div>
            )}
            <Adder
                label="New event"
                open={!data.events.length}
                draftKey="Create event"
                made={Math.max(0, ...data.events.map((event) => event.eventNo))}
            >
                <SettingsForm
                    {...common}
                    embedded
                    title="Create event"
                    description=""
                    submitLabel="Create event"
                    fieldLabels={fieldLabels}
                    snapshot={{ ...snapshot, values: { ...eventValues(undefined), name: "", ownerId: "" } }}
                    save={async (values, expectedRevision) => {
                        const calendar = eventCalendar(values),
                            title = String(values.title).trim(),
                            name = nameValue(
                                String(values.name).trim() ||
                                    shortName(
                                        title,
                                        data.events.map((event) => event.name),
                                    ),
                                "short name",
                            ),
                            channelId = idValue(values.channelId, "channel for the event"),
                            ownerId = idValue(
                                String(values.ownerId).trim() || props.defaultOwnerId,
                                "ID of the responsible admin",
                            ),
                            start = zonedMoment(calendar.localMinute, calendar.zone, calendar.fold)
                        if (start === undefined)
                            throw new FormInputError(
                                "The clocks change at this time, so it does not exist or comes twice. Choose another time, or say which one under More options",
                            )
                        if (start <= Date.now()) throw new FormInputError("Choose a day and time that is still ahead")
                        const result = await run(
                            [
                                () => ({
                                    type: "create",
                                    name,
                                    title,
                                    description: String(values.description),
                                    channelId,
                                    ownerId,
                                }),
                            ],
                            expectedRevision,
                        )
                        if ("saved" in result && result.saved) {
                            requestedPages.current.clear()
                            setCreated({ name, calendar })
                            // Once the page is left, nothing on it gives the new event its date. A refusal is listed on the page
                            if (!open.current)
                                await run([
                                    ({ events }) => {
                                        const made = events.find((row) => row.name === name && row.state === "draft")
                                        return made && !made.calendar
                                            ? {
                                                  type: "calendar",
                                                  eventNo: made.eventNo,
                                                  expectedRevision: made.revision,
                                                  calendar,
                                              }
                                            : undefined
                                    },
                                ]).catch(() => undefined)
                        }
                        return result
                    }}
                    fields={(values, edit, disabled) => {
                        const name =
                            String(values.name).trim() ||
                            shortName(
                                String(values.title),
                                data.events.map((event) => event.name),
                            )
                        return (
                            <Split preview={<EventPreview section={props} values={values} name={name} />}>
                                <WhatFields values={values} edit={edit} disabled={disabled} />
                                <WhenFields values={values} edit={edit} disabled={disabled} required />
                                {channelField(values, edit, disabled)}
                                <Fold summary="More options" open={!props.defaultOwnerId}>
                                    <ZoneFields values={values} edit={edit} disabled={disabled} />
                                    <NameField
                                        label="Short name for commands"
                                        placeholder={name}
                                        value={String(values.name)}
                                        disabled={disabled}
                                        onChange={(value) => edit("name", value)}
                                    />
                                    <MemberField
                                        label="Responsible admin"
                                        required={!props.defaultOwnerId}
                                        placeholder={props.defaultOwnerId ? "The server owner" : undefined}
                                        value={String(values.ownerId)}
                                        disabled={disabled}
                                        onChange={(value) => edit("ownerId", value)}
                                    />
                                </Fold>
                            </Split>
                        )
                    }}
                />
            </Adder>
            {past.length > 0 && (
                <>
                    <h2 className="play-group-title">Past events</h2>
                    <Items label="Past events">{past.map(item)}</Items>
                </>
            )}
            <ConfigurationPages
                nextCursors={props.remote.nextCursors}
                loadPage={props.loadPage}
                loading={props.loadingPage}
            />
            <Plain>
                <ConfigForm<"events">
                    {...common}
                    embedded
                    title="Discussion threads"
                    description=""
                    fieldLabels={{ threads: "Discussion threads" }}
                    snapshot={{ ...snapshot, values: { threads: data.settings.threads } }}
                    data={data}
                    operation={(values, _, now) => ({
                        type: "threads",
                        expectedRevision: now.settings.revision,
                        enabled: Boolean(values.threads),
                    })}
                    fields={(values, edit, disabled) => (
                        <label>
                            <input
                                type="checkbox"
                                checked={Boolean(values.threads)}
                                disabled={disabled}
                                onChange={(event) => edit("threads", event.target.checked)}
                            />
                            Open a thread for every new event
                        </label>
                    )}
                />
                <ConfigForm<"events">
                    {...common}
                    embedded
                    title="Mentions in reminders"
                    description=""
                    fieldLabels={{ mentions: "Mentions in reminders" }}
                    snapshot={{ ...snapshot, values: { mentions: data.settings.mentions ?? true } }}
                    data={data}
                    operation={(values, _, now) => ({
                        type: "mentions",
                        expectedRevision: now.settings.revision,
                        enabled: Boolean(values.mentions),
                    })}
                    fields={(values, edit, disabled) => (
                        <label>
                            <input
                                type="checkbox"
                                checked={Boolean(values.mentions)}
                                disabled={disabled}
                                onChange={(event) => edit("mentions", event.target.checked)}
                            />
                            Reminders mention the members who are going
                        </label>
                    )}
                />
            </Plain>
        </div>
    )
}

const fieldLabels: Record<string, string> = {
    title: "What",
    description: "Details",
    channelId: "Where",
    at: "When",
    minutes: "How long",
    zone: "Time zone",
    fold: "If the time comes twice",
    repeat: "Repeats",
    interval: "Every",
    ends: "Until when",
    count: "Number of dates",
    until: "Last day",
    unlimited: "Room for everyone",
    capacity: "Seats",
    reminders: "Reminders",
    source: "Saved message",
    name: "Short name",
    ownerId: "Responsible admin",
}
const fieldWords: FieldWords = {
    at: (value) => value.replace("T", " "),
    minutes: (value) => (Number(value) > 0 ? lengthText(Number(value)) : undefined),
    zone: (value) => zoneName(value),
    fold: wordsOf(clocks),
    repeat: { none: "Once", daily: "By days", weekly: "By weeks" },
    ends: wordsOf(endings),
    capacity: (value) => plural(Number(value), "seat"),
    reminders: (value) =>
        (JSON.parse(value) as string[]).map((minutes) => `${lengthText(Number(minutes))} before`).join(", ") || "None",
    source: { "": "None" },
}
type Card = {
    queue: ConfigSectionProps<"events">["queue"]
    connected: boolean
    jobs: ConfigSectionProps<"events">["remote"]["jobs"]
    row: string
}

/** An event with everything about it in one form. A save sends only the parts that changed, one after the other */
function EventForm({
    event,
    section,
    run,
    card,
    missing,
    locked,
    channelField,
    dating,
}: {
    event: EventRow
    section: ConfigSectionProps<"events">
    run: ReturnType<typeof useSteps<"events">>
    card: Card
    missing: boolean
    locked: boolean
    channelField: (values: FormValues, edit: Edit, disabled: boolean) => React.ReactNode
    dating?: { error?: string } | undefined
}) {
    const { settings } = section.remote.data,
        snapshot = snapshotOf(section.remote),
        { eventNo } = event,
        draft = event.state === "draft",
        [dirty, setDirty] = useState(false)
    const passed = event.calendar?.dates.some((date) => date.startsAt <= Date.now())
    // Why a draft cannot be posted at this moment
    const waits =
        dating && !dating.error
            ? "Saving its date…"
            : !event.calendar
              ? dating?.error
                  ? `Its date was not saved: ${dating.error}`
                  : "Needs a day and time"
              : passed
                ? "Its date has passed"
                : !settings.enabled
                  ? "Events are off"
                  : dirty
                    ? "Has unsaved changes"
                    : ""
    const save = (values: FormValues, expectedRevision: number, meta: FormSaveMeta) => {
        const changed = (keys: readonly string[]) => keys.some((key) => values[key] !== meta.baseValues[key])
        /** The event as it is now, unless someone changed the part this step would write over */
        const current = (rows: readonly EventRow[], keys: readonly string[]) => {
            const row = rows.find((value) => value.eventNo === eventNo)
            const now = row && eventValues(row)
            if (!row || keys.some((key) => now![key] !== meta.baseValues[key]))
                throw new FormInputError("Someone changed this event in the meantime. Review it, then save again")
            return { eventNo, expectedRevision: row.revision }
        }
        const steps: Parameters<typeof run>[0][number][] = []
        if (changed(["title", "description"]))
            steps.push(({ events }) => ({
                type: "content",
                ...current(events, ["title", "description"]),
                title: String(values.title).trim(),
                description: String(values.description),
            }))
        if (changed(["channelId"])) {
            const channelId = idValue(values.channelId, "channel for the event")
            steps.push(({ events }) => ({ type: "destination", ...current(events, ["channelId"]), channelId }))
        }
        if (changed(["unlimited", "capacity"])) {
            const capacity = values.unlimited
                ? null
                : numberValue(values.capacity, 1, Number.MAX_SAFE_INTEGER, "the number of seats")
            steps.push(({ events }) => ({ type: "capacity", ...current(events, ["unlimited", "capacity"]), capacity }))
        }
        const calendar = changed(calendarKeys) ? eventCalendar(values) : undefined,
            offsets = changed(["reminders"]) ? reminderOffsets(values) : undefined
        // A repeat's reminders reach only as far ahead as its stored dates
        const planned = calendar ?? event.calendar,
            problem = planned && eventsReminderProblem(planned, offsets ?? event.reminderOffsets)
        if ((calendar || offsets) && problem) throw new FormInputError(problem)
        const both: typeof steps = []
        if (calendar) both.push(({ events }) => ({ type: "calendar", ...current(events, calendarKeys), calendar }))
        if (offsets) both.push(({ events }) => ({ type: "reminders", ...current(events, ["reminders"]), offsets }))
        // Reminders too early for the new dates have to go before the dates change
        if (calendar && offsets && eventsReminderProblem(calendar, event.reminderOffsets)) both.reverse()
        steps.push(...both)
        if (changed(["source"])) {
            const source = values.source ? templateValue(values.source) : undefined
            steps.push(({ events }) => ({
                type: "template",
                ...current(events, ["source"]),
                templateName: source?.name ?? null,
                ...(source ? { expectedTemplateRevision: source.revision } : {}),
            }))
        }
        return run(steps, expectedRevision)
    }
    return (
        <>
            {draft && !missing && (
                <div className="play-callout">
                    {waits && <p>{waits}</p>}
                    <ConfigForm<"events">
                        {...card}
                        connected={card.connected && !waits}
                        embedded
                        draftKey={`event-publish:${eventNo}`}
                        title={`Post ${event.title}`}
                        description=""
                        submitLabel={`Post in #${channelName(section.catalog, event.channelId)}`}
                        submitUnchanged
                        snapshot={{ ...snapshot, values: {}, context: event.revision }}
                        operation={() => ({ type: "publish", eventNo, expectedRevision: event.revision })}
                        fields={() => null}
                    />
                </div>
            )}
            {event.resume?.count === 0 && <p className="notice">{NEW_END}</p>}
            <SettingsForm
                {...card}
                connected={card.connected && !locked}
                embedded
                draftKey={`event:${eventNo}`}
                title={event.title}
                description=""
                fieldLabels={fieldLabels}
                fieldWords={fieldWords}
                snapshot={{ ...snapshot, values: eventValues(event) }}
                save={async (values, expectedRevision, meta) => save(values, expectedRevision, meta)}
                onActivityChange={(activity) => setDirty(activity.dirty)}
                fields={(values, edit, disabled) => (
                    <Split preview={<EventPreview section={section} values={values} name={event.name} event={event} />}>
                        <WhatFields values={values} edit={edit} disabled={disabled} />
                        <WhenFields values={values} edit={edit} disabled={disabled} />
                        {!draft && calendarKeys.some((key) => values[key] !== eventValues(event)[key]) && (
                            <p className="notice">Everyone who answered gets a message about the new time</p>
                        )}
                        {draft && event.cardPostNo === undefined ? (
                            channelField(values, edit, disabled)
                        ) : (
                            <p className="field-help">
                                Posted in #{channelName(section.catalog, event.channelId)}, so the channel stays
                            </p>
                        )}
                        <Fold summary="Seats and reminders">
                            <Choices
                                label="Room for"
                                value={values.unlimited ? "all" : "some"}
                                options={[
                                    { value: "all", label: "Everyone" },
                                    { value: "some", label: "A number of people" },
                                ]}
                                disabled={disabled}
                                onChange={(value) => edit("unlimited", value === "all")}
                            />
                            {!values.unlimited && (
                                <NumberField
                                    label="Seats"
                                    value={String(values.capacity)}
                                    onChange={(value) => edit("capacity", value)}
                                    disabled={disabled}
                                    min={1}
                                    max={Number.MAX_SAFE_INTEGER}
                                />
                            )}
                            <ReminderFields
                                value={String(values.reminders)}
                                onChange={(value) => edit("reminders", value)}
                                disabled={disabled}
                            />
                        </Fold>
                        <Fold summary="More options">
                            <ZoneFields values={values} edit={edit} disabled={disabled} />
                            <SavedPicker
                                section={section}
                                label="Saved message to build the post on"
                                value={String(values.source)}
                                onChange={(value) => edit("source", value)}
                                disabled={disabled}
                            />
                        </Fold>
                    </Split>
                )}
            />
            {!locked &&
                event.calendar &&
                eventsRepeats(event.calendar.recurrence) &&
                (event.occurrences?.length ?? 0) > 0 && <MoveDate event={event} card={card} snapshot={snapshot} />}
        </>
    )
}

/** Moves one date of a repeat and leaves the others where they are */
function MoveDate({ event, card, snapshot }: { event: EventRow; card: Card; snapshot: ReturnType<typeof snapshotOf> }) {
    const dates = event.occurrences ?? [],
        fold = event.calendar?.fold ?? "reject"
    return (
        <Fold summary="Move one date">
            <ConfigForm<"events">
                {...card}
                embedded
                draftKey={`event-move:${event.eventNo}`}
                title={`Move one date of ${event.title}`}
                description=""
                resetAfterApplied
                fieldLabels={{ occurrenceNo: "Date number", localMinute: "New time", fold: "If the time comes twice" }}
                snapshot={{
                    ...snapshot,
                    values: { occurrenceNo: "", localMinute: "", fold },
                    context: dates.map((date) => `${date.occurrenceNo}:${date.startsAt}`).join(),
                }}
                operation={(values) => {
                    const occurrenceNo = Number(values.occurrenceNo),
                        localMinute = String(values.localMinute ?? "")
                    if (!dates.some((date) => date.occurrenceNo === occurrenceNo))
                        throw new FormInputError("Choose the date to move")
                    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(localMinute))
                        throw new FormInputError("Choose its new day and time")
                    return {
                        type: "move",
                        eventNo: event.eventNo,
                        expectedRevision: event.revision,
                        occurrenceNo,
                        localMinute,
                        fold: values.fold as "reject" | "earlier" | "later",
                    }
                }}
                fields={(values, edit, disabled) => (
                    <div className="play-inline-fields">
                        <label>
                            Which date
                            <select
                                value={String(values.occurrenceNo)}
                                disabled={disabled}
                                onChange={(input) => {
                                    const date = dates.find((row) => String(row.occurrenceNo) === input.target.value)
                                    edit("occurrenceNo", input.target.value)
                                    edit("localMinute", date?.localMinute ?? "")
                                }}
                            >
                                <option value="">Choose a date</option>
                                {dates.map((date) => (
                                    <option key={date.occurrenceNo} value={String(date.occurrenceNo)}>
                                        {shortTime(date.startsAt)}, {date.going} going
                                    </option>
                                ))}
                            </select>
                        </label>
                        {values.occurrenceNo !== "" && (
                            <>
                                <label>
                                    New day and time
                                    <input
                                        required
                                        type="datetime-local"
                                        step={60}
                                        value={String(values.localMinute)}
                                        disabled={disabled}
                                        onChange={(input) => edit("localMinute", input.target.value)}
                                    />
                                </label>
                                <label>
                                    If the time comes twice
                                    <select
                                        value={String(values.fold)}
                                        disabled={disabled}
                                        onChange={(input) => edit("fold", input.target.value)}
                                    >
                                        <option value="reject">Ask for another time</option>
                                        <option value="earlier">The first one</option>
                                        <option value="later">The second one</option>
                                    </select>
                                </label>
                            </>
                        )}
                    </div>
                )}
            />
        </Fold>
    )
}

/** Cancelling tells members it is off. Deleting is offered once nobody waits for the event any more */
function EndForms({ event, card, snapshot }: { event: EventRow; card: Card; snapshot: ReturnType<typeof snapshotOf> }) {
    const cancels = event.state === "open" || event.state === "started",
        action = cancels ? "cancel" : "forget",
        words = cancels ? "Cancel this event" : "Delete this event"
    const binding = { eventNo: event.eventNo, expectedRevision: event.revision }
    return (
        <Fold summary={words}>
            <ConfigForm<"events">
                {...card}
                key={action}
                embedded
                draftKey={`event-${action}:${event.eventNo}`}
                title={`${cancels ? "Cancel" : "Delete"} ${event.title}`}
                description={cancels ? "" : "Everyone's answers go too"}
                snapshot={{ ...snapshot, values: { confirm: false }, context: event.revision }}
                submitLabel={cancels ? "Cancel event" : "Delete event"}
                operation={(values) => {
                    confirmValue(values.confirm, cancels ? "cancelling the event" : "deleting the event")
                    return action === "forget"
                        ? { type: "forget", ...binding, confirm: "forget" }
                        : { type: "cancel", ...binding }
                }}
                fields={(values, edit, disabled) => (
                    <label className="confirm-check">
                        <input
                            type="checkbox"
                            checked={Boolean(values.confirm)}
                            disabled={disabled}
                            onChange={(input) => edit("confirm", input.target.checked)}
                        />
                        {cancels ? "Yes, cancel it" : "Yes, delete it"}
                    </label>
                )}
            />
        </Fold>
    )
}
