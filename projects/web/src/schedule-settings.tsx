import { useState } from "react"
import { SCHEDULES_BATCH } from "@neonflux/contracts/schedules"
import type {
    SchedulesDefinition,
    SchedulesDeliveryReason,
    SchedulesDeliveryState,
} from "@neonflux/contracts/schedules"
import { NEW_END } from "./calendar-settings"
import { ConfigForm, ConfigurationPages, rowCard, savedRows } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { NameField, NumberField } from "./configuration-fields"
import { calendarValue, confirmValue, idValue, nameValue, templateValue } from "./configuration-values"
import { Item, Items } from "./page-parts"
import {
    Adder,
    Amount,
    channelName,
    Choices,
    Mark,
    PowerForm,
    shortTime,
    snapshotOf,
    Split,
    useMade,
    useSteps,
    viewerZone,
    DraftFold,
    Gone,
    Named,
    SavedPicker,
    wordsOf,
} from "./form-parts"
import { FormInputError, SettingsForm } from "./settings-form"
import type { FieldWords, FormSaveMeta, FormValues } from "./settings-form"
import { SearchPicker } from "./search-picker"
import { publicationChannels } from "./catalog-options"
import { sampleDates, SchedulePreview } from "./schedule-preview"
import { useSavedContent } from "./saved-message"

type Props = ConfigSectionProps<"schedules">
type Edit = (key: string, value: string | boolean) => void
const calendarKeys = ["at", "zone", "fold", "repeat", "interval", "ends", "count", "until"] as const
const zones = ["UTC", ...Intl.supportedValuesOf("timeZone")].map((zone) => ({ id: zone, name: zone }))

/** Everything a schedule's form edits, as its fields hold it. Once a repeat's first date has started, the form starts at its next date */
function scheduleValues(schedule?: SchedulesDefinition): FormValues {
    const calendar = schedule?.calendar,
        repeat = calendar && calendar.recurrence.type !== "none" ? calendar.recurrence : undefined,
        resume = repeat ? schedule?.resume : undefined,
        count = resume ? resume.count : repeat?.count
    return {
        source: schedule ? JSON.stringify(schedule.source) : "",
        channelId: schedule?.channelId ?? "",
        at: resume?.localMinute ?? calendar?.localMinute ?? "",
        zone: calendar?.zone ?? viewerZone(),
        fold: calendar?.fold ?? "earlier",
        repeat: repeat?.type ?? "none",
        interval: String(repeat?.interval ?? 1),
        ends: count ? "count" : repeat?.until !== undefined ? "until" : "never",
        count: String(count || 4),
        until: repeat?.until ?? "",
    }
}
const scheduleCalendar = (values: FormValues) =>
    calendarValue(
        JSON.stringify({
            localMinute: values.at,
            zone: values.zone,
            fold: values.fold,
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
    )
/** A schedule's calendar to save, whose first date is still ahead */
function calendarAhead(values: FormValues) {
    const calendar = scheduleCalendar(values),
        first = sampleDates(calendar)[0]
    if (first && first.dueAt <= Date.now()) throw new FormInputError(PAST)
    return calendar
}
const PAST = "That time is over. Choose a day and time that is still ahead"
const clocks = [
        { value: "earlier", label: "The first one" },
        { value: "later", label: "The second one" },
        { value: "reject", label: "Skip that post" },
    ],
    endings = [
        { value: "never", label: "No end" },
        { value: "count", label: "After some posts" },
        { value: "until", label: "A last day" },
    ]
const labels = {
    source: "Message",
    channelId: "Channel",
    at: "When",
    zone: "Time zone",
    fold: "When the clocks change",
    repeat: "How often",
    interval: "Every",
    ends: "Until when",
    count: "Number of posts",
    until: "Last day",
}
const fieldWords: FieldWords = {
    at: (value) => value.replace("T", " "),
    zone: (value) => value.replaceAll("_", " "),
    fold: wordsOf(clocks),
    repeat: { none: "Once", daily: "By days", weekly: "By weeks" },
    ends: wordsOf(endings),
}

export function ScheduleSettings(props: Props) {
    const { data } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs: props.remote.jobs },
        saved = savedRows(data.schedules, props.removedDefinitions, (row) => String(row.scheduleNo))
    // What still posts comes first, by its next date
    const next = (row: SchedulesDefinition) =>
        row.cancelled ? Infinity : (upcoming(row)[0]?.dueAt ?? Number.MAX_SAFE_INTEGER)
    const rows = [...data.schedules].sort((a, b) => next(a) - next(b) || a.scheduleNo - b.scheduleNo)
    return (
        <div className="role-section">
            <PowerForm<"schedules">
                section={props}
                title="Schedules"
                on={data.settings.enabled}
                carries
                operation={(enabled, now) => ({
                    type: "settings",
                    expectedRevision: now.settings.revision,
                    enabled,
                })}
                waiting={saved.some((row) => row.enabled) && "Scheduling is off, so nothing is posted"}
            />
            {rows.length > 0 && (
                <Items label="Scheduled messages">
                    {rows.map((schedule) => (
                        <Schedule key={schedule.scheduleNo} props={props} common={common} schedule={schedule} />
                    ))}
                </Items>
            )}
            <Adder label="Schedule a message" draftKey="Create schedule" made={saved.length} open={!rows.length}>
                <NewSchedule props={props} taken={data.schedules.map((row) => row.name)} />
            </Adder>
            <ConfigurationPages
                nextCursors={props.remote.nextCursors}
                loadPage={props.loadPage}
                loading={props.loadingPage}
            />
        </div>
    )
}
/** The stored dates that are still ahead */
const upcoming = (schedule: SchedulesDefinition) =>
    (schedule.upcoming ?? schedule.calendar.dates).filter((date) => date.dueAt > Date.now())

function Preview({ props, values, schedule }: { props: Props; values: FormValues; schedule?: SchedulesDefinition }) {
    const source = String(values.source),
        own = schedule && source === JSON.stringify(schedule.source),
        read = useSavedContent(
            { previewConnection: props.previewConnection, serverId: props.remote.serverId },
            own ? "" : source,
        ),
        start = scheduleValues(schedule),
        kept = schedule && calendarKeys.every((key) => values[key] === start[key])
    let dates = kept ? upcoming(schedule) : [],
        problem: string | undefined
    if (!kept && values.at)
        try {
            dates = sampleDates(scheduleCalendar(values))
            if (!dates.length) problem = "The clocks skip that time. Choose another one"
            else if (dates[0]!.dueAt <= Date.now()) {
                dates = []
                problem = PAST
            }
        } catch (error) {
            problem = error instanceof FormInputError ? error.message : undefined
        }
    return (
        <SchedulePreview
            content={own ? schedule.content : read}
            channel={values.channelId ? channelName(props.catalog, String(values.channelId)) : undefined}
            dates={dates.slice(0, 3)}
            zone={String(values.zone)}
            problem={problem}
            names={props.catalog}
        />
    )
}

function ScheduleFields({
    props,
    values,
    edit,
    disabled,
    children,
}: {
    props: Props
    values: FormValues
    edit: Edit
    disabled: boolean
    children?: React.ReactNode
}) {
    return (
        <>
            <SavedPicker
                section={props}
                label="Message"
                kinds={["draft", "template"]}
                value={String(values.source)}
                onChange={(value) => edit("source", value)}
                disabled={disabled}
            />
            <SearchPicker
                catalog
                label="Channel"
                options={publicationChannels(props.catalog)}
                loading={props.catalogLoading}
                allowManual={props.catalogError}
                value={values.channelId ? [String(values.channelId)] : []}
                disabled={disabled}
                onChange={(ids) => edit("channelId", ids[0] ?? "")}
            />
            <WhenFields values={values} edit={edit} disabled={disabled} />
            <details>
                <summary>More options</summary>
                <div className="talk-fields">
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
                    {children}
                </div>
            </details>
        </>
    )
}
function WhenFields({ values, edit, disabled }: { values: FormValues; edit: Edit; disabled: boolean }) {
    return (
        <>
            <label>
                When
                <input
                    required
                    type="datetime-local"
                    step={60}
                    value={String(values.at)}
                    disabled={disabled}
                    onChange={(event) => edit("at", event.target.value)}
                />
            </label>
            {values.zone !== viewerZone() && (
                <p className="field-help">{String(values.zone).replaceAll("_", " ")} time</p>
            )}
            <Amount
                label="How often"
                value={values.repeat === "none" ? "none" : `${values.repeat}/${values.interval}`}
                options={[
                    { value: "none", label: "Once" },
                    { value: "daily/1", label: "Every day" },
                    { value: "weekly/1", label: "Every week" },
                    { value: "weekly/2", label: "Every 2 weeks" },
                ]}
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
                <div className="field-pair">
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
            )}
            {values.repeat !== "none" && values.ends === "count" && (
                <NumberField
                    label="Number of posts"
                    value={String(values.count)}
                    min={1}
                    max={Number.MAX_SAFE_INTEGER}
                    disabled={disabled}
                    onChange={(value) => edit("count", value)}
                />
            )}
            {values.repeat !== "none" && values.ends === "until" && (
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
    )
}

/** Creates a schedule and starts it. The first one also turns scheduling on, since nothing else could start with it */
function NewSchedule({ props, taken }: { props: Props; taken: readonly string[] }) {
    const run = useSteps<"schedules">(props),
        made = useMade("Create schedule")
    return (
        <SettingsForm
            connected={props.connected}
            jobs={props.remote.jobs}
            embedded
            title="Create schedule"
            description=""
            submitLabel="Create schedule"
            fieldLabels={{ ...labels, name: "Name" }}
            fieldWords={fieldWords}
            snapshot={{ ...snapshotOf(props.remote), values: { ...scheduleValues(), name: "" } }}
            save={async (values, expectedRevision) => {
                if (!values.source) throw new FormInputError("Choose a message")
                const source = templateValue(values.source),
                    channelId = idValue(values.channelId, "channel"),
                    calendar = calendarAhead(values),
                    name = nameValue(values.name || freeName(source.name, taken, made.name()), "name")
                const result = await run(
                    [
                        // A second try after a refused start finds the schedule the first one made
                        (current) =>
                            made.name() === name && current.schedules.some((row) => row.name === name)
                                ? undefined
                                : { type: "create", name, source, channelId, calendar },
                        (current) => {
                            made.keep(name)
                            const row = current.schedules.find((value) => value.name === name)
                            return row && !row.enabled
                                ? { type: "enable", scheduleNo: row.scheduleNo, expectedRevision: row.revision }
                                : undefined
                        },
                        // Others that wait while scheduling is off would start with it
                        ({ settings: now, schedules: rows }) =>
                            now.enabled || rows.some((row) => row.enabled && row.name !== name)
                                ? undefined
                                : { type: "settings", expectedRevision: now.revision, enabled: true },
                    ],
                    expectedRevision,
                )
                if (!("conflict" in result) || !result.conflict) made.done()
                return result
            }}
            fields={(values, edit, disabled) => (
                <Split preview={<Preview props={props} values={values} />}>
                    <ScheduleFields props={props} values={values} edit={edit} disabled={disabled}>
                        <NameField
                            label="Name for chat commands"
                            placeholder="Same as the message"
                            value={String(values.name)}
                            disabled={disabled}
                            onChange={(value) => edit("name", value)}
                        />
                    </ScheduleFields>
                </Split>
            )}
        />
    )
}
/** The message's name, with a number when another schedule has it. own is a schedule this form made in an earlier try */
function freeName(base: string, taken: readonly string[], own: string | undefined) {
    let name = base
    for (let no = 2; taken.includes(name) && name !== own; no++) name = `${base.slice(0, 29)}-${no}`
    return name
}

interface Common {
    queue: Props["queue"]
    connected: boolean
    jobs: Props["remote"]["jobs"]
}
function Schedule({
    props,
    common,
    schedule,
}: {
    props: Props
    common: Common
    schedule: Props["remote"]["data"]["schedules"][number]
}) {
    const { settings } = props.remote.data,
        row = String(schedule.scheduleNo),
        { missing, card } = rowCard(common, props.removedDefinitions, row),
        run = useSteps<"schedules">(props),
        next = upcoming(schedule)[0],
        over = schedule.cancelled || !next,
        last = (schedule.deliveries ?? []).find((delivery) => delivery.state in results),
        bad = last && last.state !== "sent"
    const save = (values: FormValues, expectedRevision: number, meta: FormSaveMeta) => {
        const changed = (keys: readonly string[]) => keys.some((key) => values[key] !== meta.baseValues[key])
        /** The schedule as it is now, unless someone changed the part this step would write over */
        const current = (rows: readonly SchedulesDefinition[], keys: readonly string[]) => {
            const found = rows.find((value) => value.scheduleNo === schedule.scheduleNo),
                now = found && scheduleValues(found)
            if (!found || keys.some((key) => now![key] !== meta.baseValues[key]))
                throw new FormInputError("Someone changed this schedule in the meantime. Review it, then save again")
            return { scheduleNo: found.scheduleNo, expectedRevision: found.revision }
        }
        const steps: Parameters<typeof run>[0][number][] = []
        if (changed(["source"])) {
            const source = templateValue(values.source)
            steps.push(({ schedules }) => ({ type: "content", ...current(schedules, ["source"]), source }))
        }
        if (changed(["channelId"])) {
            const channelId = idValue(values.channelId, "channel")
            steps.push(({ schedules }) => ({ type: "destination", ...current(schedules, ["channelId"]), channelId }))
        }
        if (changed(calendarKeys)) {
            const calendar = calendarAhead(values)
            steps.push(({ schedules }) => ({ type: "calendar", ...current(schedules, calendarKeys), calendar }))
        }
        return run(steps, expectedRevision)
    }
    return (
        <Item
            row={row}
            name={
                <Named
                    fact={!over && `${shortTime(next!.dueAt)} in #${channelName(props.catalog, schedule.channelId)}`}
                >
                    {schedule.name}
                </Named>
            }
            about={
                last &&
                `Last post ${last.dueAt ? shortTime(last.dueAt) : last.localMinute.replace("T", " ")}, ${stateNames[last.state]}`
            }
            mark={
                bad && !schedule.cancelled ? (
                    <Mark tone="setup">
                        {last.state === "uncertain" ? "Look at the last post" : "Last post not sent"}
                    </Mark>
                ) : over ? (
                    <Mark tone="off">
                        {schedule.cancelled ? "Stopped for good" : last ? "All sent" : "No date left"}
                    </Mark>
                ) : undefined
            }
            state={schedule.enabled && settings.enabled ? "on" : "off"}
        >
            {() => (
                <>
                    <Gone missing={missing} />
                    {bad && (
                        <p className="notice" role="status">
                            {results[last.state]}
                            {last.reason && reasons[last.reason] ? `. ${reasons[last.reason]}` : ""}
                        </p>
                    )}
                    {!schedule.cancelled && (
                        <ConfigForm<"schedules">
                            {...card}
                            embedded
                            title={`Schedule enabled ${schedule.name}`}
                            description=""
                            snapshot={{ ...snapshotOf(props.remote), values: { enabled: schedule.enabled } }}
                            operation={(values) => ({
                                type: values.enabled ? "enable" : "disable",
                                scheduleNo: schedule.scheduleNo,
                                expectedRevision: schedule.revision,
                            })}
                            fields={(values, edit, disabled) => (
                                <label>
                                    <input
                                        type="checkbox"
                                        checked={Boolean(values.enabled)}
                                        disabled={disabled}
                                        onChange={(input) => edit("enabled", input.target.checked)}
                                    />
                                    Post it on time
                                </label>
                            )}
                        />
                    )}
                    {schedule.resume?.count === 0 && <p className="notice">{NEW_END}</p>}
                    <SettingsForm
                        {...card}
                        connected={card.connected && !schedule.cancelled}
                        embedded
                        draftKey={`schedule:${schedule.scheduleNo}`}
                        title={`Schedule ${schedule.name}`}
                        description=""
                        fieldLabels={labels}
                        fieldWords={fieldWords}
                        snapshot={{ ...snapshotOf(props.remote), values: scheduleValues(schedule) }}
                        save={async (values, expectedRevision, meta) => save(values, expectedRevision, meta)}
                        fields={(values, edit, disabled) => (
                            <Split preview={<Preview props={props} values={values} schedule={schedule} />}>
                                <ScheduleFields
                                    props={props}
                                    values={values}
                                    edit={edit}
                                    disabled={disabled || schedule.cancelled}
                                />
                            </Split>
                        )}
                    />
                    <DraftFold summary="Stop or delete">
                        {() => <EndSchedule props={props} card={card} schedule={schedule} />}
                    </DraftFold>
                </>
            )}
        </Item>
    )
}

/** What became of a post whose time has come. The other states are of posts that are still planned or no longer wanted */
const results: Partial<Record<SchedulesDeliveryState, string>> = {
    sent: "The last post was sent",
    failed: "The last post was not sent",
    skipped: "The last post was skipped",
    uncertain: "It is not known whether the last post arrived. Look in the channel",
}
const reasons: Partial<Record<SchedulesDeliveryReason, string>> = {
    "activation-cutoff": "The schedule was off at that time",
    "late-window": "NeonFlux could not post it in time",
    permission: "NeonFlux may not post in that channel",
    "dispatch-expired": "Fluxer did not answer in time",
}
const SETTLED = new Set<SchedulesDeliveryState>(["sent", "failed", "skipped", "cancelled", "superseded"])
const stateNames: Record<SchedulesDeliveryState, string> = {
    queued: "planned",
    blocked: "waiting",
    reserved: "being sent",
    sent: "sent",
    failed: "not sent",
    uncertain: "not sure",
    skipped: "skipped",
    cancelled: "cancelled",
    superseded: "replaced",
}
function chosenPosts(value: string | boolean | undefined): number[] {
    try {
        const parsed = JSON.parse(String(value || "[]")) as unknown
        return Array.isArray(parsed)
            ? parsed.filter(
                  (item): item is number => typeof item === "number" && Number.isSafeInteger(item) && item > 0,
              )
            : []
    } catch {
        return []
    }
}
/** The posts to forget: Those ticked in the list and those typed by number */
function postNumbers(values: FormValues) {
    const typed = String(values.typed ?? "")
        .split(/[\s,]+/)
        .filter(Boolean)
        .map((token) => {
            const number = /^[1-9]\d*$/.test(token) ? Number(token) : NaN
            if (!Number.isSafeInteger(number))
                throw new FormInputError("Enter the numbers of the posts, split by commas or spaces")
            return number
        })
    const all = [...new Set([...chosenPosts(values.chosen), ...typed])]
    if (!all.length) throw new FormInputError("Choose at least one post")
    if (all.length > SCHEDULES_BATCH) throw new FormInputError(`Choose at most ${SCHEDULES_BATCH} posts at once`)
    return all
}
function EndSchedule({
    props,
    card,
    schedule,
}: {
    props: Props
    card: ReturnType<typeof rowCard<Common>>["card"]
    schedule: SchedulesDefinition & { deliveries?: Props["remote"]["data"]["schedules"][number]["deliveries"] }
}) {
    const run = useSteps<"schedules">(props),
        deliveries = schedule.deliveries ?? [],
        active = !schedule.cancelled && upcoming(schedule).length > 0,
        [mode, setMode] = useState(active ? "stop" : "delete")
    const current = (rows: readonly SchedulesDefinition[]) => {
        const found = rows.find((value) => value.scheduleNo === schedule.scheduleNo)
        if (!found) throw new FormInputError("This schedule is gone already")
        return { scheduleNo: found.scheduleNo, expectedRevision: found.revision }
    }
    return (
        <SettingsForm
            {...card}
            embedded
            title={`End schedule ${schedule.name}`}
            description=""
            persistDraft={false}
            submitLabel={mode === "stop" ? "Stop schedule" : mode === "posts" ? "Clear posts" : "Delete schedule"}
            snapshot={{
                ...snapshotOf(props.remote),
                values: { mode: active ? "stop" : "delete", chosen: "[]", typed: "", confirm: false },
            }}
            save={async (values, expectedRevision) => {
                confirmValue(values.confirm, "first")
                if (values.mode === "stop")
                    return run([({ schedules }) => ({ type: "cancel", ...current(schedules) })], expectedRevision)
                if (values.mode === "posts") {
                    const occurrenceNos = postNumbers(values)
                    return run(
                        [
                            ({ schedules }) => ({
                                type: "forget",
                                ...current(schedules),
                                confirm: "forget",
                                occurrenceNos,
                            }),
                        ],
                        expectedRevision,
                    )
                }
                // Only a schedule that has stopped can be deleted
                return run(
                    [
                        ({ schedules }) =>
                            schedules.find((row) => row.scheduleNo === schedule.scheduleNo)?.cancelled || !active
                                ? undefined
                                : { type: "cancel", ...current(schedules) },
                        ({ schedules }) => ({ type: "forget", ...current(schedules), confirm: "forget" }),
                    ],
                    expectedRevision,
                )
            }}
            fields={(values, edit, disabled) => {
                const chosen = chosenPosts(values.chosen)
                return (
                    <>
                        <Choices
                            label="What should happen"
                            value={String(values.mode)}
                            options={[
                                ...(active ? [{ value: "stop", label: "Stop it for good, keep its history" }] : []),
                                { value: "delete", label: active ? "Stop and delete it" : "Delete it" },
                                { value: "posts", label: "Only clear some past posts" },
                            ]}
                            disabled={disabled}
                            onChange={(next) => {
                                edit("mode", next)
                                setMode(next)
                            }}
                        />
                        {values.mode === "posts" && (
                            <div className="talk-fields">
                                {deliveries.length > 0 && (
                                    <fieldset className="past-posts">
                                        <legend>Past posts</legend>
                                        {deliveries.map((delivery) => (
                                            <label key={delivery.occurrenceNo}>
                                                <input
                                                    type="checkbox"
                                                    checked={chosen.includes(delivery.occurrenceNo)}
                                                    disabled={disabled || !SETTLED.has(delivery.state)}
                                                    onChange={(input) =>
                                                        edit(
                                                            "chosen",
                                                            JSON.stringify(
                                                                input.target.checked
                                                                    ? [...chosen, delivery.occurrenceNo]
                                                                    : chosen.filter(
                                                                          (number) => number !== delivery.occurrenceNo,
                                                                      ),
                                                            ),
                                                        )
                                                    }
                                                />
                                                #{delivery.occurrenceNo}, {delivery.localMinute.replace("T", " ")},{" "}
                                                {stateNames[delivery.state]}
                                            </label>
                                        ))}
                                    </fieldset>
                                )}
                                <label>
                                    {deliveries.length ? "Older ones, by number" : "Posts, by number"}
                                    <input
                                        placeholder="1, 2, 5"
                                        value={String(values.typed)}
                                        disabled={disabled}
                                        onChange={(input) => edit("typed", input.target.value)}
                                    />
                                </label>
                            </div>
                        )}
                        <label className="confirm-check">
                            <input
                                type="checkbox"
                                checked={Boolean(values.confirm)}
                                disabled={disabled}
                                onChange={(input) => edit("confirm", input.target.checked)}
                            />
                            {values.mode === "stop"
                                ? "Nothing more is posted. This cannot be undone"
                                : "This cannot be undone"}
                        </label>
                    </>
                )
            }}
        />
    )
}
