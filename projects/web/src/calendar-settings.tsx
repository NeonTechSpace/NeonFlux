import { useContext, useEffect, useRef, useState } from "react"
import {
    EVENTS_DESCRIPTION_LIMIT,
    EVENTS_REMINDERS,
    EVENTS_REMINDER_RANGE_MINUTES,
    eventsReminderProblem,
} from "@neonflux/contracts/events"
import type { EventsDefinition } from "@neonflux/contracts/events"
import { SCHEDULES_BATCH } from "@neonflux/contracts/schedules"
import type { SchedulesDefinition, SchedulesDeliveryState } from "@neonflux/contracts/schedules"
import { ConfigForm, ConfigurationFreshContext, ConfigurationPages, rowCard } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import {
    CalendarFields,
    ChoiceField,
    EditorDetails,
    NumberField,
    StringList,
    TemplatePicker,
} from "./configuration-fields"
import { calendarValue, idValue, nameValue, numberValue, stringsValue, templateValue } from "./configuration-values"
import { FormInputError } from "./settings-form"
import type { FormValues } from "./settings-form"
import { PAGE_WINDOW } from "./configuration-live"
import { SearchPicker } from "./search-picker"
import { postChannels, publicationChannels } from "./catalog-options"
import { FeaturePresetsBar, FeaturePresetSync, useFeaturePresetGroup } from "./feature-presets"
import type { FeaturePreset } from "./feature-presets"
import { DisclosureCollapse } from "./neonflux-art"
import { SchedulePreview, ScheduleDraftPreview } from "./schedule-preview"

interface EventPresetValues extends Record<string, boolean> {
    enabled: boolean
    threads: boolean
}

const EVENT_PRESETS: readonly FeaturePreset<EventPresetValues>[] = [
    {
        id: "community",
        label: "Community events",
        summary: "Enabled · automatic discussion threads",
        values: { enabled: true, threads: true },
    },
    {
        id: "quiet",
        label: "Quiet schedule",
        summary: "Enabled · no automatic threads",
        values: { enabled: true, threads: false },
    },
]

// A reminder lead has at most as many digits as the longest one a calendar allows
const REMINDER_DIGITS = String(EVENTS_REMINDER_RANGE_MINUTES).length

const initialCalendar = { localMinute: "", zone: "UTC", fold: "reject", recurrence: { type: "none" } }
// Once a repeat's first date has started, the form starts at its next date and counts the dates left from there, so a change
// continues the repeat instead of asking for a start in the past. A count with no date left leaves the end to choose
function civilCalendar(
    calendar: EventsDefinition["calendar"] | SchedulesDefinition["calendar"],
    resume?: EventsDefinition["resume"],
) {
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
const NEW_END = "Every date of this repeat has started. Choose how it ends from its next date before you save"
type Edit = (key: string, value: string | boolean) => void
function OwnerField({
    value,
    edit,
    disabled,
    placeholder,
    required = true,
}: {
    value: string
    edit: Edit
    disabled: boolean
    placeholder?: string | undefined
    required?: boolean
}) {
    return (
        <label>
            Responsible admin ID
            <input
                required={required}
                inputMode="numeric"
                maxLength={19}
                placeholder={placeholder}
                value={value}
                disabled={disabled}
                onChange={(event) => edit("ownerId", event.target.value)}
            />
            <span className="field-help">
                Server owner or admin with access to the selected channel. Leave blank for the server owner
            </span>
        </label>
    )
}
function EventContent({
    values,
    edit,
    disabled,
    create = false,
}: {
    values: FormValues
    edit: Edit
    disabled: boolean
    create?: boolean
}) {
    return (
        <>
            {create && (
                <label>
                    Event name
                    <input
                        required
                        maxLength={32}
                        value={String(values.name)}
                        disabled={disabled}
                        onChange={(event) => edit("name", event.target.value)}
                    />
                </label>
            )}
            <label>
                Event title
                <input
                    required
                    maxLength={256}
                    value={String(values.title)}
                    disabled={disabled}
                    onChange={(event) => edit("title", event.target.value)}
                />
            </label>
            <label>
                Event description
                <textarea
                    maxLength={EVENTS_DESCRIPTION_LIMIT}
                    value={String(values.description)}
                    disabled={disabled}
                    onChange={(event) => edit("description", event.target.value)}
                />
            </label>
        </>
    )
}
function confirm(value: string | boolean | undefined, action: string) {
    if (!value) throw new FormInputError(`Confirm ${action}`)
}
const SETTLED_DELIVERY_STATES = new Set<SchedulesDeliveryState>([
    "sent",
    "failed",
    "skipped",
    "cancelled",
    "superseded",
])
function occurrenceNosValue(value: string | boolean | undefined, selected: readonly number[]): number[] | undefined {
    const raw = typeof value === "string" ? value.trim() : ""
    const typed: number[] = []
    if (raw) {
        for (const token of raw.split(/[\s,]+/).filter(Boolean)) {
            if (!/^[1-9]\d*$/.test(token))
                throw new FormInputError(
                    `Enter up to ${SCHEDULES_BATCH} positive occurrence numbers, split by commas or spaces`,
                )
            const parsed = Number(token)
            if (!Number.isSafeInteger(parsed) || parsed < 1)
                throw new FormInputError(
                    `Enter up to ${SCHEDULES_BATCH} positive occurrence numbers, split by commas or spaces`,
                )
            typed.push(parsed)
        }
    }
    const merged = [...new Set([...selected, ...typed])]
    if (merged.length > SCHEDULES_BATCH)
        throw new FormInputError(`Choose at most ${SCHEDULES_BATCH} occurrences per forget request`)
    return merged.length ? merged : undefined
}
function parseSelectedOccurrences(value: string | boolean | undefined): number[] {
    if (typeof value !== "string" || !value) return []
    try {
        const parsed = JSON.parse(value) as unknown
        return Array.isArray(parsed)
            ? parsed.filter(
                  (item): item is number => typeof item === "number" && Number.isSafeInteger(item) && item >= 1,
              )
            : []
    } catch {
        return []
    }
}
function ForgetReadySync({ ready, onChange }: { ready: boolean; onChange: (value: boolean) => void }) {
    useEffect(() => {
        onChange(ready)
    }, [ready, onChange])
    return null
}
function ScheduleForgetForm({
    card,
    revision,
    schedule,
    binding,
}: {
    card: {
        queue: ConfigSectionProps<"schedules">["queue"]
        connected: boolean
        jobs: ConfigSectionProps<"schedules">["remote"]["jobs"]
        row: string
    }
    revision: number
    schedule: ConfigSectionProps<"schedules">["remote"]["data"]["schedules"][number]
    binding: { scheduleNo: number; expectedRevision: number }
}) {
    const deliveries = schedule.deliveries ?? []
    const forgettable = deliveries.filter((delivery) => SETTLED_DELIVERY_STATES.has(delivery.state))
    const forgettableIds = forgettable.map((delivery) => delivery.occurrenceNo)
    const forgettableSet = new Set(forgettableIds)
    const [ready, setReady] = useState(false)
    return (
        <ConfigForm<"schedules">
            {...card}
            connected={card.connected && ready}
            title={`Forget schedule ${schedule.name}`}
            description="Delete this ended schedule and its history, or select specific past runs to clear"
            snapshot={{
                revision,
                values: {
                    confirm: false,
                    scope: "occurrences",
                    selectedOccurrences: "[]",
                    occurrenceNos: "",
                },
                context: { revision: schedule.revision, forgettable: forgettableIds },
            }}
            submitLabel="Forget schedule"
            operation={(values) => {
                confirm(values.confirm, "forget schedule")
                const scope = values.scope === "schedule" ? "schedule" : "occurrences"
                if (scope === "schedule") {
                    return {
                        type: "forget",
                        ...binding,
                        confirm: "forget",
                    }
                }
                const selected = parseSelectedOccurrences(values.selectedOccurrences)
                const occurrenceNos = occurrenceNosValue(values.occurrenceNos, selected)
                if (!occurrenceNos?.length)
                    throw new FormInputError("Select or enter at least one occurrence to forget")
                return {
                    type: "forget",
                    ...binding,
                    confirm: "forget",
                    occurrenceNos,
                }
            }}
            fields={(values, edit, disabled) => {
                const scope = values.scope === "schedule" ? "schedule" : "occurrences"
                const selected = parseSelectedOccurrences(values.selectedOccurrences)
                const selectedSet = new Set(selected)
                const agedOut = selected.filter((num) => !forgettableSet.has(num))
                const nextReady =
                    scope === "schedule" || selected.length > 0 || String(values.occurrenceNos ?? "").trim().length > 0
                return (
                    <>
                        <ForgetReadySync ready={nextReady} onChange={setReady} />
                        <ChoiceField
                            label="What to forget"
                            value={scope}
                            disabled={disabled}
                            onChange={(value) => edit("scope", value)}
                            options={[
                                { value: "occurrences", label: "Specific past occurrences" },
                                { value: "schedule", label: "Entire schedule and history" },
                            ]}
                        />
                        <DisclosureCollapse open={scope === "occurrences"}>
                            {deliveries.length > 0 && (
                                <fieldset>
                                    <legend>Recent occurrences</legend>
                                    {deliveries.map((delivery) => {
                                        const selectable = SETTLED_DELIVERY_STATES.has(delivery.state)
                                        const checked = selectedSet.has(delivery.occurrenceNo)
                                        return (
                                            <label key={delivery.occurrenceNo}>
                                                <input
                                                    type="checkbox"
                                                    checked={checked}
                                                    disabled={disabled || !selectable}
                                                    onChange={(input) => {
                                                        const next = input.target.checked
                                                            ? [...new Set([...selected, delivery.occurrenceNo])].sort(
                                                                  (a, b) => a - b,
                                                              )
                                                            : selected.filter((num) => num !== delivery.occurrenceNo)
                                                        edit("selectedOccurrences", JSON.stringify(next))
                                                    }}
                                                />
                                                {`#${delivery.occurrenceNo} (${delivery.localMinute.replace("T", " ")}, ${delivery.state})`}
                                            </label>
                                        )
                                    })}
                                </fieldset>
                            )}
                            {agedOut.length > 0 && (
                                <p className="field-help" role="status">
                                    Selected occurrences no longer in the recent list:{" "}
                                    {agedOut.map((num) => `#${num}`).join(", ")}
                                </p>
                            )}
                            <label>
                                Occurrence numbers to forget
                                <input
                                    type="text"
                                    placeholder="e.g. 1, 2, 5"
                                    value={String(values.occurrenceNos ?? "")}
                                    disabled={disabled}
                                    onChange={(input) => edit("occurrenceNos", input.target.value)}
                                />
                                <span className="field-help">
                                    Select past runs or enter up to {SCHEDULES_BATCH} occurrence numbers, separated by
                                    commas or spaces
                                </span>
                            </label>
                            {!nextReady && (
                                <p className="field-help">
                                    Choose at least one occurrence above, or switch What to forget to the entire
                                    schedule
                                </p>
                            )}
                        </DisclosureCollapse>
                        <DisclosureCollapse open={scope === "schedule"}>
                            <p className="field-help">Removes this ended schedule and its entire run history</p>
                        </DisclosureCollapse>
                        <label>
                            <input
                                type="checkbox"
                                className="confirm-check"
                                checked={Boolean(values.confirm)}
                                disabled={disabled}
                                onChange={(input) => edit("confirm", input.target.checked)}
                            />
                            Confirm forget schedule
                        </label>
                    </>
                )
            }}
        />
    )
}
export function EventSettings(props: ConfigSectionProps<"events">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs },
        templates = {
            templates: props.templates,
            loading: props.templatesLoading,
            error: props.templatesError,
            loadMore: props.loadTemplatesPage,
            hasMore: props.templatesHasMore,
        }
    const channelField = (values: FormValues, edit: Edit, disabled: boolean) => (
        <SearchPicker
            catalog
            label="Event channel"
            options={postChannels(props.catalog)}
            loading={props.catalogLoading}
            allowManual={props.catalogError}
            value={values.channelId ? [String(values.channelId)] : []}
            disabled={disabled}
            onChange={(ids) => edit("channelId", ids[0] ?? "")}
        />
    )
    const fresh = useContext(ConfigurationFreshContext)
    const awaiting = Boolean(jobs?.some((job) => job.state === "queued" || (job.state as string) === "configured"))
    const [created, setCreated] = useState<{ name: string; jobId: string | undefined }>()
    const requestedPages = useRef(new Set<string>())
    const createdSummary = useRef<HTMLSpanElement>(null)
    const createState = created?.jobId ? jobs.find((job) => job.id === created.jobId)?.state : "applied"
    const createdDraft =
        fresh && created && createState === "applied"
            ? data.events.find((event) => event.name === created.name && event.state === "draft")
            : undefined
    // New drafts sort last. Look through at most one page window before offering manual pagination.
    const nextEvents = props.remote.nextCursors?.events
    useEffect(() => {
        if (
            !created ||
            !fresh ||
            !props.connected ||
            createState !== "applied" ||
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
    }, [created, fresh, props.connected, createState, createdDraft, nextEvents, props.loadPage, props.loadingPage])
    useEffect(() => {
        if (createState === "failed" || createState === "conflict") setCreated(undefined)
        if (!createdDraft) return
        const summary = createdSummary.current?.closest("summary")
        const details = summary?.closest("details")
        if (!summary || !details) return
        if (!details.open) details.open = true
        summary.focus()
        summary.scrollIntoView?.({ block: "start" })
        setCreated(undefined)
    }, [createdDraft, createState])
    const presetGroup = useFeaturePresetGroup<EventPresetValues>({
        enabled: data.settings.enabled,
        threads: data.settings.threads,
    })
    return (
        <div className="role-section">
            <div className="panel feature-presets-panel">
                <FeaturePresetsBar
                    presets={EVENT_PRESETS}
                    values={presetGroup.values}
                    apply={presetGroup.apply}
                    disabled={!props.connected || !fresh || awaiting}
                    hint="Fill starter values into the Events and Discussion threads forms below, then save when ready"
                />
            </div>
            <ConfigForm<"events">
                {...common}
                title="Events"
                description="Enable RSVP events and their future reminders"
                snapshot={{ revision, values: { enabled: data.settings.enabled } }}
                operation={(values) => ({
                    type: "settings",
                    expectedRevision: data.settings.revision,
                    enabled: Boolean(values.enabled),
                })}
                fields={(values, edit, disabled) => (
                    <>
                        <FeaturePresetSync
                            signal={presetGroup.signal}
                            values={values}
                            edit={edit}
                            disabled={disabled}
                            fields={{ enabled: "enabled" }}
                            sync={presetGroup.sync}
                        />
                        <label>
                            <input
                                type="checkbox"
                                checked={Boolean(values.enabled)}
                                disabled={disabled}
                                onChange={(event) => edit("enabled", event.target.checked)}
                            />
                            Events enabled
                        </label>
                    </>
                )}
            />
            <ConfigForm<"events">
                {...common}
                title="Discussion threads"
                description="Events published while this is on get a discussion thread on their card. In a forum channel the card is its own post. The thread or post is archived and locked when the event ends or is cancelled"
                snapshot={{ revision, values: { threads: data.settings.threads } }}
                operation={(values) => ({
                    type: "threads",
                    expectedRevision: data.settings.revision,
                    enabled: Boolean(values.threads),
                })}
                fields={(values, edit, disabled) => (
                    <>
                        <FeaturePresetSync
                            signal={presetGroup.signal}
                            values={values}
                            edit={edit}
                            disabled={disabled}
                            fields={{ threads: "threads" }}
                            sync={presetGroup.sync}
                        />
                        <label>
                            <input
                                type="checkbox"
                                checked={Boolean(values.threads)}
                                disabled={disabled}
                                onChange={(event) => edit("threads", event.target.checked)}
                            />
                            Discussion threads
                        </label>
                    </>
                )}
            />
            <ConfigForm<"events">
                {...common}
                queue={async (operation, ...rest) => {
                    const result = await props.queue(operation, ...rest)
                    if (
                        operation.type === "create" &&
                        !result.conflict &&
                        (result.applied || (result.queued && result.jobId))
                    ) {
                        requestedPages.current.clear()
                        setCreated({ name: operation.name, jobId: result.applied ? undefined : result.jobId })
                    }
                    return result
                }}
                title="Create event"
                description="Create a draft, then configure its calendar, capacity, reminders and optional template before publishing"
                resetAfterApplied
                snapshot={{
                    revision,
                    values: {
                        name: "",
                        title: "",
                        description: "",
                        channelId: "",
                        ownerId: "",
                    },
                }}
                operation={(values) => {
                    const rawOwner = String(values.ownerId ?? "").trim()
                    return {
                        type: "create",
                        name: nameValue(values.name, "event name"),
                        title: String(values.title).trim(),
                        description: String(values.description),
                        channelId: idValue(values.channelId, "event channel"),
                        ownerId: idValue(rawOwner || props.defaultOwnerId, "event action owner ID"),
                    }
                }}
                fields={(values, edit, disabled) => (
                    <>
                        <EventContent values={values} edit={edit} disabled={disabled} create />
                        {channelField(values, edit, disabled)}
                        <OwnerField
                            value={String(values.ownerId)}
                            edit={edit}
                            disabled={disabled}
                            placeholder={props.defaultOwnerId || "Server owner (automatic)"}
                            required={!props.defaultOwnerId}
                        />
                    </>
                )}
            />
            {created && createState === "applied" && !createdDraft && props.remote.nextCursors?.events && (
                <div className="notice">
                    Looking for draft {created.name} on later pages
                    <ConfigurationPages
                        nextCursors={{ events: props.remote.nextCursors.events }}
                        loadPage={props.loadPage}
                        loading={props.loadingPage}
                    />
                </div>
            )}
            {data.events.map((event) => {
                const binding = { eventNo: event.eventNo, expectedRevision: event.revision },
                    calendarLocked = event.state === "cancelled" || event.state === "completed"
                const { missing, card } = rowCard(common, props.removedDefinitions, String(event.eventNo))
                return (
                    <EditorDetails
                        key={event.eventNo}
                        summary={
                            <span
                                ref={createdDraft === event ? createdSummary : undefined}
                            >{`${event.name}: ${event.state}, version ${event.revision}`}</span>
                        }
                        row={card.row}
                    >
                        {() => (
                            <div className="role-section">
                                {missing && (
                                    <p className="notice" role="status">
                                        Not in loaded pages. This draft is kept for copying. Load remaining pages to
                                        check whether it moved
                                    </p>
                                )}
                                {event.state === "draft" && !missing && (
                                    <div className="message-preview">
                                        <strong>
                                            {!event.calendar
                                                ? "Next · Save a future date and time"
                                                : event.calendar.dates.some((date) => date.startsAt <= Date.now())
                                                  ? "Move the calendar to a future date"
                                                  : !data.settings.enabled
                                                    ? "Enable Events above before publishing"
                                                    : "Next · Review the destination and publish"}
                                        </strong>
                                        <p>
                                            Capacity, reminders and a custom template are optional. Publishing opens
                                            RSVPs in{" "}
                                            {props.catalog?.channels.find((channel) => channel.id === event.channelId)
                                                ?.name ?? "channel " + event.channelId}
                                        </p>
                                        {data.settings.threads && (
                                            <p>
                                                Discussion opens with the card. The thread or forum post locks and
                                                archives when the event ends or is cancelled
                                            </p>
                                        )}
                                    </div>
                                )}
                                <ConfigForm<"events">
                                    {...card}
                                    connected={card.connected && !calendarLocked}
                                    title={`Event calendar ${event.name}`}
                                    description={
                                        calendarLocked
                                            ? "A cancelled or completed event keeps its dates"
                                            : event.state === "draft"
                                              ? "Choose the date, time, and timezone"
                                              : event.resume?.count === 0
                                                ? NEW_END
                                                : "Dates that have started stay as they were, and the start shows the next date that has not. Upcoming dates keep their numbers and replies, and members who replied Going or Maybe are told by DM"
                                    }
                                    snapshot={{
                                        revision,
                                        values: { calendar: civilCalendar(event.calendar, event.resume) },
                                    }}
                                    operation={(values) => {
                                        const calendar = calendarValue(values.calendar, true)
                                        // A repeat's reminders reach only as far ahead as its stored dates
                                        const problem = eventsReminderProblem(calendar, event.reminderOffsets)
                                        if (problem) throw new FormInputError(problem)
                                        return { type: "calendar", ...binding, calendar }
                                    }}
                                    fields={(values, edit, disabled) => (
                                        <CalendarFields
                                            event
                                            value={String(values.calendar)}
                                            onChange={(value) => edit("calendar", value)}
                                            disabled={disabled}
                                        />
                                    )}
                                />
                                <ConfigForm<"events">
                                    {...card}
                                    title={`Event content ${event.name}`}
                                    description="Edit the title and description of this event"
                                    snapshot={{
                                        revision,
                                        values: { title: event.title, description: event.description },
                                    }}
                                    operation={(values) => ({
                                        type: "content",
                                        ...binding,
                                        title: String(values.title).trim(),
                                        description: String(values.description),
                                    })}
                                    fields={(values, edit, disabled) => (
                                        <EventContent values={values} edit={edit} disabled={disabled} />
                                    )}
                                />
                                {!calendarLocked && (event.occurrences?.length ?? 0) > 0 && (
                                    <section className="panel" aria-label={`Upcoming dates for ${event.name}`}>
                                        <h3>Move a single date</h3>
                                        <p className="muted">
                                            Move one upcoming occurrence without changing the rest of the repeat. Going
                                            and Maybe RSVPs are notified by DM
                                        </p>
                                        <div className="role-section">
                                            {(event.occurrences ?? []).map((occurrence) => (
                                                <ConfigForm<"events">
                                                    key={occurrence.occurrenceNo}
                                                    {...card}
                                                    draftKey={`event-move:${event.eventNo}:${occurrence.occurrenceNo}`}
                                                    title={`Move date #${occurrence.occurrenceNo} (${occurrence.localMinute})`}
                                                    description={`Current attendance: ${occurrence.going} going, ${occurrence.waitlisted} waitlisted. Enter the new local date and time in ${event.calendar?.zone ?? "UTC"}`}
                                                    submitLabel={`Move date #${occurrence.occurrenceNo}`}
                                                    resetAfterApplied
                                                    snapshot={{
                                                        revision,
                                                        values: {
                                                            localMinute: occurrence.localMinute,
                                                            fold: event.calendar?.fold ?? "reject",
                                                        },
                                                        context: `${event.revision}:${occurrence.startsAt}`,
                                                    }}
                                                    operation={(values) => {
                                                        const localMinute = String(values.localMinute ?? "")
                                                            .trim()
                                                            .replace(" ", "T")
                                                        if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(localMinute))
                                                            throw new FormInputError(
                                                                "Choose a valid local date and time",
                                                            )
                                                        return {
                                                            type: "move",
                                                            ...binding,
                                                            occurrenceNo: occurrence.occurrenceNo,
                                                            localMinute,
                                                            fold: values.fold as "reject" | "earlier" | "later",
                                                        }
                                                    }}
                                                    fields={(values, edit, disabled) => (
                                                        <>
                                                            <label>
                                                                New date and time for occurrence #
                                                                {occurrence.occurrenceNo}
                                                                <input
                                                                    required
                                                                    type="datetime-local"
                                                                    step={60}
                                                                    value={String(values.localMinute)}
                                                                    disabled={disabled}
                                                                    onChange={(input) =>
                                                                        edit("localMinute", input.target.value)
                                                                    }
                                                                />
                                                            </label>
                                                            <label>
                                                                If clocks turn back (DST) for occurrence #
                                                                {occurrence.occurrenceNo}
                                                                <select
                                                                    value={String(values.fold)}
                                                                    disabled={disabled}
                                                                    onChange={(input) =>
                                                                        edit("fold", input.target.value)
                                                                    }
                                                                >
                                                                    <option value="reject">
                                                                        Ask for a different time
                                                                    </option>
                                                                    <option value="earlier">First time</option>
                                                                    <option value="later">Second time</option>
                                                                </select>
                                                            </label>
                                                        </>
                                                    )}
                                                />
                                            ))}
                                        </div>
                                    </section>
                                )}
                                <ConfigForm<"events">
                                    {...card}
                                    title={`Event capacity ${event.name}`}
                                    description="An unlimited event has no seat cap. Capacity changes preserve existing RSVP ordering"
                                    snapshot={{
                                        revision,
                                        values: {
                                            unlimited: event.capacity === null,
                                            capacity: String(event.capacity ?? 50),
                                        },
                                    }}
                                    operation={(values) => ({
                                        type: "capacity",
                                        ...binding,
                                        capacity: values.unlimited
                                            ? null
                                            : numberValue(
                                                  values.capacity,
                                                  1,
                                                  Number.MAX_SAFE_INTEGER,
                                                  "event capacity",
                                              ),
                                    })}
                                    fields={(values, edit, disabled) => (
                                        <>
                                            <label>
                                                <input
                                                    type="checkbox"
                                                    checked={Boolean(values.unlimited)}
                                                    disabled={disabled}
                                                    onChange={(input) => edit("unlimited", input.target.checked)}
                                                />
                                                Unlimited seats
                                            </label>
                                            <DisclosureCollapse open={!values.unlimited}>
                                                <NumberField
                                                    label="Event capacity"
                                                    value={String(values.capacity)}
                                                    onChange={(value) => edit("capacity", value)}
                                                    disabled={disabled}
                                                    min={1}
                                                    max={Number.MAX_SAFE_INTEGER}
                                                />
                                            </DisclosureCollapse>
                                        </>
                                    )}
                                />
                                <ConfigForm<"events">
                                    {...card}
                                    title={`Event reminders ${event.name}`}
                                    description="Send reminders before the event starts (in minutes, up to 20)"
                                    snapshot={{
                                        revision,
                                        values: { offsets: JSON.stringify(event.reminderOffsets.map(String)) },
                                    }}
                                    operation={(values) => {
                                        const offsets = stringsValue(
                                            values.offsets,
                                            EVENTS_REMINDERS,
                                            REMINDER_DIGITS,
                                            "reminder offsets",
                                        ).map((value) =>
                                            numberValue(value, 1, EVENTS_REMINDER_RANGE_MINUTES, "reminder minutes"),
                                        )
                                        if (new Set(offsets).size !== offsets.length)
                                            throw new FormInputError("Use distinct reminder offsets")
                                        const problem = event.calendar && eventsReminderProblem(event.calendar, offsets)
                                        if (problem) throw new FormInputError(problem)
                                        return { type: "reminders", ...binding, offsets: offsets.sort((a, b) => b - a) }
                                    }}
                                    fields={(values, edit, disabled) => (
                                        <StringList
                                            label="Reminder minutes"
                                            value={String(values.offsets)}
                                            onChange={(value) => edit("offsets", value)}
                                            disabled={disabled}
                                            max={EVENTS_REMINDERS}
                                            maxLength={REMINDER_DIGITS}
                                        />
                                    )}
                                />
                                <ConfigForm<"events">
                                    {...card}
                                    title={`Event template ${event.name}`}
                                    description="Use a saved template version for event posts, or clear the selection to use the standard event card"
                                    snapshot={{
                                        revision,
                                        values: {
                                            source: event.template
                                                ? JSON.stringify({
                                                      kind: "template",
                                                      name: event.template.name,
                                                      revision: event.template.revision,
                                                  })
                                                : "",
                                        },
                                    }}
                                    operation={(values) => {
                                        const source = values.source ? templateValue(values.source) : undefined
                                        return {
                                            type: "template",
                                            ...binding,
                                            templateName: source?.name ?? null,
                                            ...(source ? { expectedTemplateRevision: source.revision } : {}),
                                        }
                                    }}
                                    fields={(values, edit, disabled) => (
                                        <TemplatePicker
                                            {...templates}
                                            label="Event template"
                                            value={String(values.source)}
                                            onChange={(value) => edit("source", value)}
                                            disabled={disabled}
                                        />
                                    )}
                                />
                                <ConfigForm<"events">
                                    {...card}
                                    title={`Event destination ${event.name}`}
                                    description="Change the channel where this event is posted"
                                    snapshot={{ revision, values: { channelId: event.channelId } }}
                                    operation={(values) => ({
                                        type: "destination",
                                        ...binding,
                                        channelId: idValue(values.channelId, "event channel"),
                                    })}
                                    fields={channelField}
                                />
                                {event.state === "draft" && event.calendar && data.settings.enabled && (
                                    <ConfigForm<"events">
                                        {...card}
                                        title={`Publish event ${event.name}`}
                                        description="Publish this draft so members can RSVP"
                                        submitLabel="Publish event"
                                        submitUnchanged
                                        snapshot={{ revision, values: {}, context: event.revision }}
                                        operation={() => ({ type: "publish", ...binding })}
                                        fields={() => null}
                                    />
                                )}
                                {(["cancel", "forget"] as const).map((action) => (
                                    <ConfigForm<"events">
                                        {...card}
                                        key={action}
                                        title={`${action[0]!.toUpperCase() + action.slice(1)} event ${event.name}`}
                                        description={
                                            action === "cancel"
                                                ? "Cancel future event participation and reminders"
                                                : "Delete this finished event and its records"
                                        }
                                        snapshot={{ revision, values: { confirm: false }, context: event.revision }}
                                        submitLabel={`${action[0]!.toUpperCase() + action.slice(1)} event`}
                                        operation={(values) => {
                                            confirm(values.confirm, `${action} event`)
                                            return action === "forget"
                                                ? { type: "forget", ...binding, confirm: "forget" }
                                                : { type: action, ...binding }
                                        }}
                                        fields={(values, edit, disabled) => (
                                            <label>
                                                <input
                                                    type="checkbox"
                                                    className="confirm-check"
                                                    checked={Boolean(values.confirm)}
                                                    disabled={disabled}
                                                    onChange={(input) => edit("confirm", input.target.checked)}
                                                />
                                                Confirm {action} event
                                            </label>
                                        )}
                                    />
                                ))}
                            </div>
                        )}
                    </EditorDetails>
                )
            })}
            <ConfigurationPages
                nextCursors={props.remote.nextCursors}
                loadPage={props.loadPage}
                loading={props.loadingPage}
            />
        </div>
    )
}

export function ScheduleSettings(props: ConfigSectionProps<"schedules">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs },
        templates = {
            templates: props.templates,
            loading: props.templatesLoading,
            error: props.templatesError,
            loadMore: props.loadTemplatesPage,
            hasMore: props.templatesHasMore,
            kinds: ["draft", "template"] as Array<"draft" | "template">,
        }
    const channelField = (values: FormValues, edit: Edit, disabled: boolean) => (
        <SearchPicker
            catalog
            label="Schedule channel"
            options={publicationChannels(props.catalog)}
            loading={props.catalogLoading}
            allowManual={props.catalogError}
            value={values.channelId ? [String(values.channelId)] : []}
            disabled={disabled}
            onChange={(ids) => edit("channelId", ids[0] ?? "")}
        />
    )
    return (
        <div className="role-section">
            <ConfigForm<"schedules">
                {...common}
                title="Schedules"
                description="Configure scheduled publications"
                snapshot={{ revision, values: { enabled: data.settings.enabled } }}
                operation={(values) => ({
                    type: "settings",
                    expectedRevision: data.settings.revision,
                    enabled: Boolean(values.enabled),
                })}
                fields={(values, edit, disabled) => (
                    <label>
                        <input
                            type="checkbox"
                            checked={Boolean(values.enabled)}
                            disabled={disabled}
                            onChange={(event) => edit("enabled", event.target.checked)}
                        />
                        Schedules enabled
                    </label>
                )}
            />
            <ConfigForm<"schedules">
                {...common}
                title="Create schedule"
                description="Choose a saved draft or template version and a calendar. New schedules start disabled"
                resetAfterApplied
                snapshot={{
                    revision,
                    values: { name: "", source: "", channelId: "", calendar: JSON.stringify(initialCalendar) },
                }}
                operation={(values) => ({
                    type: "create",
                    name: nameValue(values.name, "schedule name"),
                    source: templateValue(values.source),
                    channelId: idValue(values.channelId, "schedule channel"),
                    calendar: calendarValue(values.calendar),
                })}
                fields={(values, edit, disabled) => (
                    <>
                        <label>
                            Schedule name
                            <input
                                required
                                maxLength={32}
                                value={String(values.name)}
                                disabled={disabled}
                                onChange={(event) => edit("name", event.target.value)}
                            />
                        </label>
                        <TemplatePicker
                            {...templates}
                            label="Schedule source"
                            value={String(values.source)}
                            onChange={(value) => edit("source", value)}
                            disabled={disabled}
                        />
                        {channelField(values, edit, disabled)}
                        <CalendarFields
                            value={String(values.calendar)}
                            onChange={(value) => edit("calendar", value)}
                            disabled={disabled}
                        />
                        <ScheduleDraftPreview values={values} enabled={data.settings.enabled} />
                    </>
                )}
            />
            {data.schedules.map((schedule) => {
                const binding = { scheduleNo: schedule.scheduleNo, expectedRevision: schedule.revision }
                const { missing, card } = rowCard(common, props.removedDefinitions, String(schedule.scheduleNo))
                return (
                    <details key={schedule.scheduleNo}>
                        <summary>
                            {schedule.name}:{" "}
                            {schedule.cancelled ? "Cancelled" : schedule.enabled ? "Enabled" : "Disabled"}, version{" "}
                            {schedule.revision}
                        </summary>
                        <div className="role-section">
                            {missing && (
                                <p className="notice" role="status">
                                    Not in loaded pages. This draft is kept for copying. Load remaining pages to check
                                    whether it moved
                                </p>
                            )}
                            <SchedulePreview schedule={schedule} />
                            <ConfigForm<"schedules">
                                {...card}
                                title={`Schedule source ${schedule.name}`}
                                description="Choose the saved version for future posts. Posts already on their way keep the content they had"
                                snapshot={{ revision, values: { source: JSON.stringify(schedule.source) } }}
                                operation={(values) => ({
                                    type: "content",
                                    ...binding,
                                    source: templateValue(values.source),
                                })}
                                fields={(values, edit, disabled) => (
                                    <TemplatePicker
                                        {...templates}
                                        label="Schedule source"
                                        value={String(values.source)}
                                        onChange={(value) => edit("source", value)}
                                        disabled={disabled}
                                    />
                                )}
                            />
                            <ConfigForm<"schedules">
                                {...card}
                                title={`Schedule calendar ${schedule.name}`}
                                description={
                                    schedule.resume?.count === 0
                                        ? NEW_END
                                        : "Updates upcoming dates. Posts already in progress will not change"
                                }
                                snapshot={{
                                    revision,
                                    values: { calendar: civilCalendar(schedule.calendar, schedule.resume) },
                                }}
                                operation={(values) => ({
                                    type: "calendar",
                                    ...binding,
                                    calendar: calendarValue(values.calendar),
                                })}
                                fields={(values, edit, disabled) => (
                                    <CalendarFields
                                        value={String(values.calendar)}
                                        onChange={(value) => edit("calendar", value)}
                                        disabled={disabled}
                                    />
                                )}
                            />
                            <ConfigForm<"schedules">
                                {...card}
                                title={`Schedule destination ${schedule.name}`}
                                description="Choose the channel where scheduled messages post"
                                snapshot={{ revision, values: { channelId: schedule.channelId } }}
                                operation={(values) => ({
                                    type: "destination",
                                    ...binding,
                                    channelId: idValue(values.channelId, "schedule channel"),
                                })}
                                fields={channelField}
                            />
                            <ConfigForm<"schedules">
                                {...card}
                                title={`Schedule enabled ${schedule.name}`}
                                description="Turn this schedule on for future dates. Missed dates are skipped"
                                snapshot={{ revision, values: { enabled: schedule.enabled } }}
                                operation={(values) => ({ type: values.enabled ? "enable" : "disable", ...binding })}
                                fields={(values, edit, disabled) => (
                                    <label>
                                        <input
                                            type="checkbox"
                                            checked={Boolean(values.enabled)}
                                            disabled={disabled}
                                            onChange={(input) => edit("enabled", input.target.checked)}
                                        />
                                        Schedule enabled
                                    </label>
                                )}
                            />
                            <ConfigForm<"schedules">
                                {...card}
                                title={`Cancel schedule ${schedule.name}`}
                                description="Cancel future scheduled posts"
                                snapshot={{
                                    revision,
                                    values: { confirm: false },
                                    context: schedule.revision,
                                }}
                                submitLabel="Cancel schedule"
                                operation={(values) => {
                                    confirm(values.confirm, "cancel schedule")
                                    return { type: "cancel", ...binding }
                                }}
                                fields={(values, edit, disabled) => (
                                    <label>
                                        <input
                                            type="checkbox"
                                            className="confirm-check"
                                            checked={Boolean(values.confirm)}
                                            disabled={disabled}
                                            onChange={(input) => edit("confirm", input.target.checked)}
                                        />
                                        Confirm cancel schedule
                                    </label>
                                )}
                            />
                            <ScheduleForgetForm card={card} revision={revision} schedule={schedule} binding={binding} />
                        </div>
                    </details>
                )
            })}
            <ConfigurationPages
                nextCursors={props.remote.nextCursors}
                loadPage={props.loadPage}
                loading={props.loadingPage}
            />
        </div>
    )
}
