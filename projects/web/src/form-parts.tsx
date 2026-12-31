import { useContext, useEffect, useId, useRef, useState } from "react"
import type { ReactNode } from "react"
import type {
    DashboardCatalog,
    DashboardConfigurationDataMap,
    DashboardConfigurationFamily,
    DashboardListedJob,
    DashboardConfigurationOperationMap,
    DashboardOverviewState,
    FieldRevisionMeta,
} from "@neonflux/backend/dashboard-contracts"
import type { PublishingContent, PublishingKind } from "@neonflux/contracts/publishing-base"
import { ConfigForm, ConfigurationFreshContext } from "./configuration-form"
import type { ConfigSectionProps, TemplateOption } from "./configuration-form"
import { NumberField } from "./configuration-fields"
import { hasDraft, storageKey, useDraftScope, useDraftVersion, hasRowDraft, rowForm } from "./drafts"
import { FluxerMessagePreview } from "./fluxer-preview"
import { useMemberSearch } from "./member-search"
import { NewItem } from "./page-parts"
import { followFamily, useSaveStore } from "./save-bar"
import { FormInputError } from "./settings-form"
import type { FormSaveResult, FormValues } from "./settings-form"
import type { SectionProps } from "./dashboard-sections"
import { SearchPicker } from "./search-picker"
import { DisclosureCollapse } from "./neonflux-art"

interface AnyRemote {
    configRevision: number
    jobs: DashboardListedJob[]
    fieldMeta?: Record<string, FieldRevisionMeta>
}
/** A form's view of the section's shared revision, with who changed what when the server knows it */
export function snapshotOf(remote: AnyRemote) {
    return { revision: remote.configRevision, ...(remote.fieldMeta ? { fieldMeta: remote.fieldMeta } : {}) }
}

/** Whether an operation says nothing but on or off, so no setting it sends along can be outdated */
function onlyFlips(on: unknown, off: unknown): boolean {
    if (!on || !off || typeof on !== "object" || typeof off !== "object") return on !== off
    const a = on as Record<string, unknown>,
        b = off as Record<string, unknown>
    return Object.keys({ ...a, ...b }).every((key) => key === "type" || key === "kind" || onlyFlips(a[key], b[key]))
}

/** The section's On and Off switch in the page's header. It changes only the switch and leaves every other setting as saved */
export function PowerForm<F extends DashboardConfigurationFamily>({
    section,
    title,
    on,
    operation,
    expectedBase,
    carries = false,
    waiting,
}: {
    section: ConfigSectionProps<F>
    title: string
    on: boolean
    /** Said while the feature is off although something is set up in it, with a button that turns it on */
    waiting?: string | false | undefined
    operation: (enabled: boolean, now: DashboardConfigurationDataMap[F]) => DashboardConfigurationOperationMap[F]
    /** What the change is based on, for an operation that also carries other settings */
    expectedBase?: ((enabled: boolean, now: DashboardConfigurationDataMap[F]) => Record<string, unknown>) | undefined
    /** The operation sends more than the switch, and takes all of it from now */
    carries?: boolean | undefined
}) {
    const remote: AnyRemote = section.remote,
        data = section.remote.data as DashboardConfigurationDataMap[F],
        fits = carries || onlyFlips(operation(true, data), operation(false, data))
    return (
        <ConfigForm<F>
            queue={section.queue}
            connected={section.connected}
            jobs={remote.jobs}
            power
            powerWaiting={waiting}
            draftKey="power"
            title={title}
            description=""
            fieldLabels={{ enabled: title }}
            snapshot={{ ...snapshotOf(remote), values: { enabled: on } }}
            data={fits ? data : undefined}
            operation={(values, _, now) => operation(Boolean(values.enabled), now ?? data)}
            expectedBase={(meta, _, now) =>
                expectedBase?.(Boolean(meta.baseValues.enabled), now ?? data) ?? {
                    enabled: Boolean(meta.baseValues.enabled),
                }
            }
            fields={() => null}
        />
    )
}

type Readers<P> = { [K in keyof P]-?: (values: FormValues) => P[K] }
const readAll = <P,>(read: Readers<P>, keys: readonly (keyof P)[], values: FormValues) =>
    Object.fromEntries(keys.map((key) => [key, read[key](values)])) as Partial<P>
/** The settings a form changed, so a save leaves alone what it did not touch and what someone else may have changed */
export function changedSettings<P>(read: Readers<P>, values: FormValues, base: FormValues): Partial<P> {
    const keys = Object.keys(read) as (keyof P)[],
        changed = keys.filter((key) => JSON.stringify(read[key](values)) !== JSON.stringify(read[key](base)))
    return readAll(read, changed.length ? changed : keys, values)
}
/** What the changed settings were before, which the server compares when something else was saved in the meantime */
export function settingsBefore<P>(read: Readers<P>, patch: object, base: FormValues): Record<string, unknown> {
    return readAll(read, Object.keys(patch) as (keyof P)[], base) as Record<string, unknown>
}

const STEP_TIMEOUT_MS = 135_000
type Step<F extends DashboardConfigurationFamily> = (
    data: DashboardConfigurationDataMap[F],
) => DashboardConfigurationOperationMap[F] | undefined
/** Sends several changes one after the other from a single save. Each is built from what the previous one left behind, and a change the
 *  bot has to apply is waited for. A refused change stops the ones after it and its reason shows in the form. Leaving the page stops
 *  nothing: The run then reads the section's settings by itself */
export function useSteps<F extends DashboardConfigurationFamily>(section: ConfigSectionProps<F>) {
    const fresh = useContext(ConfigurationFreshContext),
        connection = useMemberSearch(),
        line = useSaveStore()?.line,
        scope = useDraftScope(),
        lane = scope ? storageKey(scope, "") : ""
    const latest = useRef({ section, fresh, connection })
    latest.current = { section, fresh, connection }
    const waiting = useRef(new Map<() => void, ReturnType<typeof setTimeout>>())
    const requests = useRef(new Map<string, string>())
    const open = useRef(true),
        runs = useRef(0),
        unfollow = useRef<(() => void) | undefined>(undefined)
    const checkAll = () => {
        for (const check of [...waiting.current.keys()]) check()
    }
    useEffect(checkAll)
    const goOnAlone = () => {
        const { connection: from, section: last } = latest.current
        if (open.current || unfollow.current || !runs.current || !from) return
        latest.current = { ...latest.current, fresh: false }
        unfollow.current = followFamily<typeof last.remote>(from, last.remote.family, (remote) => {
            latest.current = { ...latest.current, section: { ...last, remote }, fresh: true }
            checkAll()
        })
    }
    const stopFollowing = () => {
        unfollow.current?.()
        unfollow.current = undefined
    }
    useEffect(() => {
        const checks = waiting.current
        open.current = true
        stopFollowing()
        return () => {
            open.current = false
            goOnAlone()
            if (unfollow.current) return
            for (const timer of checks.values()) clearTimeout(timer)
            checks.clear()
        }
    }, [])
    const remote = () =>
        latest.current.section.remote as unknown as AnyRemote & { data: DashboardConfigurationDataMap[F] }
    const until = (done: () => boolean) =>
        new Promise<void>((resolve, reject) => {
            const settle = (finish: () => void) => {
                clearTimeout(waiting.current.get(check))
                waiting.current.delete(check)
                finish()
            }
            const check = () => {
                try {
                    if (latest.current.fresh && done()) settle(resolve)
                } catch (error) {
                    settle(() => reject(error instanceof Error ? error : new Error("Change failed")))
                }
            }
            waiting.current.set(
                check,
                setTimeout(
                    () =>
                        settle(() =>
                            reject(
                                new FormInputError(
                                    "The bot did not answer in time. Check the current settings, then save again",
                                ),
                            ),
                        ),
                    STEP_TIMEOUT_MS,
                ),
            )
            check()
        })
    async function runSteps(steps: readonly Step<F>[], firstRevision?: number): Promise<FormSaveResult> {
        let first = firstRevision,
            base: number | undefined,
            changes = 0
        for (const step of steps) {
            // The page was left and its settings are not read again yet
            if (!open.current && !latest.current.fresh) await until(() => true)
            const operation = step(remote().data)
            if (!operation) continue
            const live = remote().configRevision
            // Every step is built from the settings as they are now, so after the page was left only someone else's change matters
            const expected = first === undefined || (!open.current && line?.onlyOwn(lane, first, live)) ? live : first,
                key = JSON.stringify([operation, expected]),
                id = requests.current.get(key) ?? crypto.randomUUID()
            first = undefined
            base ??= expected
            // The same change keeps its request ID when it is tried again after a lost answer, so it is never applied twice
            requests.current.set(key, id)
            const result = await latest.current.section.queue(operation, expected, id)
            requests.current.delete(key)
            if (result.conflict)
                return {
                    saved: false,
                    conflict: true,
                    revision: result.revision,
                    ...(result.conflicts ? { conflicts: result.conflicts } : {}),
                }
            if (!result.applied && (!result.queued || !result.jobId)) throw new Error("Change was not queued")
            await until(() => {
                if (result.applied) return remote().configRevision >= result.revision
                const job = remote().jobs.find((value) => value.id === result.jobId)
                if (!job || job.state === "queued") return false
                if (job.state === "applied") return true
                throw new FormInputError(
                    job.state === "conflict"
                        ? "The settings changed elsewhere in the meantime. Review them, then save again"
                        : (job.error ?? "The bot could not apply this change"),
                )
            })
            changes++
        }
        const revision = remote().configRevision
        return { saved: true, revision, changes, base: base ?? revision }
    }
    return async function run(steps: readonly Step<F>[], firstRevision?: number): Promise<FormSaveResult> {
        runs.current++
        goOnAlone()
        try {
            return await runSteps(steps, firstRevision)
        } finally {
            runs.current--
            if (!runs.current) stopFollowing()
        }
    }
}

const madeEarlier = new Map<string, string>()
/** The name of what a form made before one of its later steps was refused. Trying again goes on with it, also after the page was left,
 *  for as long as the form keeps its draft */
export function useMade(form: string) {
    const scope = useDraftScope(),
        unplaced = useId(),
        key = scope ? storageKey(scope, form) : unplaced
    useDraftVersion()
    useEffect(() => {
        if (scope && !hasDraft(scope, form)) madeEarlier.delete(key)
    })
    return {
        name: () => madeEarlier.get(key),
        keep: (name: string) => void madeEarlier.set(key, name),
        done: () => void madeEarlier.delete(key),
    }
}

/** The button that adds a new thing, which folds its form away once that thing is in the list. A form someone still fills in stays open */
export function Adder({ made, ...item }: Parameters<typeof NewItem>[0] & { made: number }) {
    const scope = useDraftScope(),
        version = useDraftVersion(),
        root = useRef<HTMLDivElement>(null),
        seen = useRef(made),
        added = useRef(false)
    useEffect(() => {
        if (made > seen.current) added.current = true
        seen.current = made
        if (!added.current || hasDraft(scope, item.draftKey)) return
        added.current = false
        const fold = root.current?.querySelector("details")
        if (!fold?.open) return
        const focused = fold.contains(document.activeElement)
        fold.open = false
        if (focused) fold.querySelector("summary")?.focus({ preventScroll: true })
    }, [made, version, scope, item.draftKey])
    return (
        <div ref={root}>
            <NewItem {...item} />
        </div>
    )
}

/** A sheet for a page's only form, which needs no title of its own and has the whole width for its fields and preview */
export function Plain({ children }: { children: ReactNode }) {
    return <div className="panel">{children}</div>
}

/** A sheet that holds several small forms about one thing */
export function Sheet({ title, children }: { title: string; children: ReactNode }) {
    return (
        <section className="panel" aria-label={title}>
            <div className="panel-head">
                <h2>{title}</h2>
            </div>
            <div className="panel-body">{children}</div>
        </section>
    )
}

/** Fields, and beside them the post or list they make. On a narrow page or phone screen the preview follows the fields */
export function Split({ children, preview }: { children: ReactNode; preview: ReactNode }) {
    return (
        <div className="play-split">
            <div>
                <div>{children}</div>
                {preview}
            </div>
        </div>
    )
}

/** Settings that are rarely needed. It opens by itself only when the page starts with something in it to see */
export function Fold({
    summary,
    open: start = false,
    children,
}: {
    summary: string
    open?: boolean
    children: ReactNode
}) {
    const [open, setOpen] = useState(start)
    return (
        <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
            <summary>{summary}</summary>
            <div className="play-fold">{children}</div>
        </details>
    )
}

/** A word about an item's state in place of On and Off */
export function Mark({ tone, children }: { tone: DashboardOverviewState; children: ReactNode }) {
    return (
        <span className="state-mark" data-state={tone}>
            {children}
        </span>
    )
}

export interface Choice {
    value: string
    label: ReactNode
}
/** A few choices side by side, each readable without opening anything */
export function Choices({
    label,
    value,
    options,
    onChange,
    disabled,
}: {
    label: string
    value: string
    options: readonly Choice[]
    onChange: (value: string) => void
    disabled?: boolean | undefined
}) {
    const name = useId()
    return (
        <fieldset className="play-choices" disabled={disabled}>
            <legend>{label}</legend>
            <div>
                {options.map((option) => (
                    <label key={option.value} className="play-choice">
                        <input
                            type="radio"
                            name={name}
                            value={option.value}
                            checked={option.value === value}
                            onChange={() => onChange(option.value)}
                        />
                        <span>{option.label}</span>
                    </label>
                ))}
            </div>
        </fieldset>
    )
}
/** Several choices side by side, any number of them on */
export function Picks({
    label,
    values,
    options,
    onChange,
    disabled,
}: {
    label: string
    values: readonly string[]
    options: readonly Choice[]
    onChange: (value: string, on: boolean) => void
    disabled?: boolean | undefined
}) {
    return (
        <fieldset className="play-choices" disabled={disabled}>
            <legend>{label}</legend>
            <div>
                {options.map((option) => (
                    <label key={option.value} className="play-choice play-pick">
                        <input
                            type="checkbox"
                            checked={values.includes(option.value)}
                            onChange={(event) => onChange(option.value, event.target.checked)}
                        />
                        <span>{option.label}</span>
                    </label>
                ))}
            </div>
        </fieldset>
    )
}
const OTHER = "other"
/** A few named amounts, and any other one typed in */
export function Amount({
    label,
    value,
    options,
    onChange,
    disabled,
    onOther,
    children,
}: {
    label: string
    value: string
    options: readonly Choice[]
    onChange: (value: string) => void
    disabled?: boolean | undefined
    /** Prepares the field for an amount of one's own */
    onOther?: (() => void) | undefined
    /** The field for an amount of one's own */
    children: ReactNode
}) {
    const [picked, setPicked] = useState(false)
    const known = options.some((option) => option.value === value)
    return (
        <div className="play-amount">
            <Choices
                label={label}
                value={picked || !known ? OTHER : value}
                options={[...options, { value: OTHER, label: "Other" }]}
                disabled={disabled}
                onChange={(next) => {
                    setPicked(next === OTHER)
                    if (next === OTHER) onOther?.()
                    else onChange(next)
                }}
            />
            {picked || !known ? children : <div className="amount-slot" aria-hidden="true" />}
        </div>
    )
}
/** Named amounts of a whole number, with a number field for any other one */
export function NumberAmount({
    field,
    min,
    max,
    ...amount
}: Omit<Parameters<typeof Amount>[0], "children"> & { field: string; min: number; max: number }) {
    return (
        <Amount {...amount}>
            <NumberField
                label={field}
                value={amount.value}
                min={min}
                max={max}
                disabled={amount.disabled}
                required={false}
                onChange={amount.onChange}
            />
        </Amount>
    )
}

export const plural = (count: number, unit: string) => `${count.toLocaleString("en")} ${unit}${count === 1 ? "" : "s"}`
/** A length in the largest whole units, such as 1 hour 30 minutes */
export function lengthText(minutes: number) {
    const days = Math.floor(minutes / 1440),
        hours = Math.floor((minutes % 1440) / 60),
        rest = minutes % 60
    return (
        [days && plural(days, "day"), hours && plural(hours, "hour"), rest && plural(rest, "minute")]
            .filter(Boolean)
            .join(" ") || "0 minutes"
    )
}

/** The moment a clock time names in a time zone, or undefined when it does not exist or could mean two moments */
export function zonedMoment(localMinute: string, zone: string, fold: string): number | undefined {
    const local = Date.parse(`${localMinute}Z`)
    if (Number.isNaN(local)) return undefined
    let format: Intl.DateTimeFormat
    try {
        format = new Intl.DateTimeFormat("en-GB", {
            timeZone: zone,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            hourCycle: "h23",
        })
    } catch {
        return undefined
    }
    const clock = (at: number) => {
        const part = Object.fromEntries(format.formatToParts(at).map(({ type, value }) => [type, value]))
        return Date.parse(`${part.year}-${part.month}-${part.day}T${part.hour}:${part.minute}Z`)
    }
    const moments = [...new Set([-1, 0, 1].map((day) => clock(local + day * 86400000) - (local + day * 86400000)))]
        .map((offset) => local - offset)
        .filter((at) => clock(at) === local)
        .sort((a, b) => a - b)
    if (moments.length > 1 && fold === "reject") return undefined
    return fold === "later" ? moments.at(-1) : moments[0]
}
/** A day and time in few words, with the year only when it is another one */
export function shortTime(at: number) {
    const date = new Date(at)
    return date.toLocaleString(undefined, {
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "numeric",
        minute: "2-digit",
        ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }),
    })
}
/** The viewer's own time zone, as the sensible start for anything with a time */
export const viewerZone = () => {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
    } catch {
        return "UTC"
    }
}

/** What a card says, with names and local times in place of the markup Fluxer resolves */
export function readable(text: string, catalog: DashboardCatalog | undefined, people: Record<string, string> = {}) {
    const relative = new Intl.RelativeTimeFormat("en", { numeric: "always" })
    return text
        .replace(/<t:(\d+):([a-zA-Z])>/g, (_, seconds: string, style: string) => {
            const at = Number(seconds) * 1000
            if (style !== "R") return shortTime(at)
            const minutes = Math.round((at - Date.now()) / 60000)
            if (Math.abs(minutes) < 60) return relative.format(minutes, "minute")
            const hours = Math.round(minutes / 60)
            return Math.abs(hours) < 48
                ? relative.format(hours, "hour")
                : relative.format(Math.round(hours / 24), "day")
        })
        .replace(
            /<@&(\d+)>/g,
            (_, id: string) => `@${catalog?.roles.find((role) => role.id === id)?.name ?? `role ${id}`}`,
        )
        .replace(
            /<#(\d+)>/g,
            (_, id: string) => `#${catalog?.channels.find((channel) => channel.id === id)?.name ?? id}`,
        )
        .replace(/<@(\d+)>/g, (_, id: string) => `@${people[id] ?? id}`)
}
/** A post as members see it in its channel, with the reactions NeonFlux adds */
export function Posted({
    message,
    channel,
    prefix,
    author,
    time = "now",
    reactions,
}: {
    message: PublishingContent
    channel?: string | undefined
    /** What stands before the place's name when it is no channel */
    prefix?: string | undefined
    /** Someone else than NeonFlux wrote it */
    author?: string | undefined
    time?: string
    reactions?: readonly string[] | undefined
}) {
    return (
        <div
            className="play-posted"
            data-reactions={reactions?.length ? "true" : undefined}
            data-author={author?.slice(0, 1)}
        >
            <FluxerMessagePreview
                message={message}
                hideChrome={!channel}
                channelLabel={channel}
                channelPrefix={prefix}
                showDisclaimer={false}
                timestampLabel={time}
                warning=""
                {...(author ? { authorName: author, authorBadge: null } : {})}
            />
            {reactions && reactions.length > 0 && (
                <div className="play-posted-reactions" aria-hidden="true">
                    {reactions.map((reaction) => (
                        <span key={reaction}>{reaction}</span>
                    ))}
                </div>
            )}
        </div>
    )
}
export const channelName = (catalog: DashboardCatalog | undefined, id: string) =>
    catalog?.channels.find((channel) => channel.id === id)?.name ?? `Channel ${id}`
export const roleName = (catalog: DashboardCatalog | undefined, id: string) =>
    catalog?.roles.find((role) => role.id === id)?.name ?? `Role ${id}`
/** A time zone as people say it */
export const zoneName = (zone: string | boolean | undefined) => `${String(zone).replaceAll("_", " ")} time`

/** Rarely needed forms, folded away at the end of a page or an item. They mount only while the fold is open, which it is from the start
 *  when one of them holds a stored draft. forms names them by their draftKey, or else their title, and rows the items inside */
export function DraftFold({
    summary,
    row,
    forms = [],
    rows = [],
    children,
}: {
    summary: ReactNode
    row?: string | undefined
    forms?: readonly string[] | undefined
    rows?: readonly string[] | undefined
    children: () => ReactNode
}) {
    const scope = useDraftScope()
    const [open, setOpen] = useState(
        () =>
            forms.some((form) => hasDraft(scope, row ? rowForm(row, form) : form)) ||
            rows.some((name) => hasRowDraft(scope, name)),
    )
    return (
        <details className="talk-fold" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
            <summary>{summary}</summary>
            <DisclosureCollapse open={open}>{children()}</DisclosureCollapse>
        </details>
    )
}

/** An item's name with the one fact that tells it from the others, such as its channel */
export function Named({ children, fact }: { children: ReactNode; fact?: ReactNode }) {
    return (
        <span>
            {children}
            {fact && <span className="talk-fact"> {fact}</span>}
        </span>
    )
}

/** Said in an item that was removed elsewhere while it still held a draft */
export function Gone({ missing }: { missing: boolean | undefined }) {
    if (!missing) return null
    return (
        <p className="notice" role="status">
            This one is gone from the list. What you changed stays here so you can copy it
        </p>
    )
}

const day = 86400000
/** A moment the way a person would say it, such as Today, 18:00 or Fri, 8 Jan, 18:00, in the viewer's own time zone */
export function whenText(at: number, now = Date.now(), locale?: string) {
    const date = new Date(at),
        start = new Date(now)
    start.setHours(0, 0, 0, 0)
    const days = Math.floor((at - start.getTime()) / day),
        time = date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })
    if (days === 0) return `Today, ${time}`
    if (days === 1) return `Tomorrow, ${time}`
    if (days === -1) return `Yesterday, ${time}`
    const year = date.getFullYear() === start.getFullYear() ? {} : { year: "numeric" as const }
    return `${date.toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short", ...year })}, ${time}`
}

interface SavedSource {
    templates?: TemplateOption[] | undefined
    templatesLoading?: boolean | undefined
    templatesError?: boolean | undefined
    templatesHasMore?: boolean | undefined
    loadTemplatesPage?: (() => void) | undefined
    openSection?: SectionProps["openSection"] | undefined
}
type Binding = Pick<TemplateOption, "kind" | "name" | "revision">
const bind = ({ kind, name, revision }: Binding) => JSON.stringify({ kind, name, revision })
/** Chooses one of the saved messages. onWrite leads to where one is written for this very place. What uses it keeps the version it chose until the newer one is taken, unless it follows changes */
export function SavedPicker({
    section,
    label,
    value,
    onChange,
    kinds = ["template"],
    follows = false,
    disabled,
    onWrite,
}: {
    section: SavedSource
    onWrite?: (() => void) | undefined
    label: string
    value: string
    onChange: (value: string) => void
    kinds?: readonly PublishingKind[] | undefined
    follows?: boolean | undefined
    disabled?: boolean | undefined
}) {
    const chosen = value ? (JSON.parse(value) as Binding) : undefined,
        rows = (section.templates ?? []).filter((row) => kinds.includes(row.kind)),
        same = (row: Binding) => row.kind === chosen?.kind && row.name === chosen.name,
        latest = rows.find(same)
    // Two saved messages may share a name when one of them is only for sending
    const named = (row: Binding) =>
        rows.some((other) => other.name === row.name && other.kind !== row.kind) && row.kind === "draft"
            ? `${row.name} (only for sending)`
            : row.name
    const options = rows.map((row) => ({ id: same(row) ? value : bind(row), name: named(row) }))
    if (chosen && !latest) options.unshift({ id: value, name: named(chosen) })
    const { openSection } = section,
        write = onWrite ?? (openSection && (() => openSection("publishing")))
    if (!options.length && !section.templatesError && !section.templatesHasMore)
        return (
            <div className="notice" aria-busy={section.templatesLoading || undefined} inert={section.templatesLoading}>
                <p>There is no saved message yet</p>
                {write && (
                    <button type="button" className="secondary" disabled={disabled} onClick={write}>
                        Write one
                    </button>
                )}
            </div>
        )
    return (
        <div className="talk-fields">
            <SearchPicker
                label={label}
                options={options}
                value={value ? [value] : []}
                onChange={(ids) => onChange(ids[0] ?? "")}
                disabled={disabled}
                loading={Boolean(section.templatesLoading) && !chosen}
            />
            {onWrite && (
                <button type="button" className="secondary" disabled={disabled} onClick={onWrite}>
                    Write one
                </button>
            )}
            {!follows && chosen && latest && latest.revision > chosen.revision && (
                <p className="notice" role="status">
                    <span>{chosen.name} was changed since. The older text is still used here</span>
                    <button
                        type="button"
                        className="secondary"
                        disabled={disabled}
                        onClick={() => onChange(bind(latest))}
                    >
                        Use the new text
                    </button>
                </p>
            )}
            {section.templatesError && (
                <p className="notice error" role="status">
                    Saved messages could not be loaded. What was chosen stays
                </p>
            )}
            {section.templatesHasMore && section.loadTemplatesPage && (
                <button
                    type="button"
                    className="secondary"
                    disabled={disabled || section.templatesLoading}
                    onClick={section.loadTemplatesPage}
                >
                    Load more saved messages
                </button>
            )}
        </div>
    )
}

/** A chat name such as bad-words as people write it: Bad words */
export const plainName = (name: string) => name.slice(0, 1).toUpperCase() + name.slice(1).replace(/[-_]+/g, " ")
/** A button whose press asks first. The question says what goes away, and only its own button does it */
export function AskFirst({
    children,
    question,
    confirm,
    onConfirm,
    disabled = false,
    className = "secondary",
    modal = false,
    label,
}: {
    children: ReactNode
    question: string
    /** The words of the button that does it */
    confirm: string
    onConfirm: () => void
    disabled?: boolean | undefined
    className?: string
    modal?: boolean
    /** Names the button where its words alone could mean several things */
    label?: string | undefined
}) {
    const [asking, setAsking] = useState(false),
        dialog = useRef<HTMLDialogElement>(null),
        root = useRef<HTMLDivElement>(null),
        opener = useRef<HTMLButtonElement>(null),
        asked = useRef(false)
    // Move focus to the way back when asking, then return it to the opener
    useEffect(() => {
        if (asking) {
            dialog.current?.showModal?.()
            root.current?.querySelector<HTMLElement>("[data-back]")?.focus()
        } else if (asked.current) opener.current?.focus()
        asked.current = asking
    }, [asking])
    const trigger = (
        <button
            ref={opener}
            type="button"
            className={className}
            aria-label={label}
            disabled={disabled}
            onClick={() => setAsking(true)}
        >
            {children}
        </button>
    )
    if (!asking) return trigger
    const prompt = (
        <div
            ref={root}
            className="notice ask-first"
            role="group"
            aria-label={question}
            onKeyDown={(event) => {
                if (event.key !== "Escape") return
                event.stopPropagation()
                setAsking(false)
            }}
        >
            <span role="alert">{question}</span>
            <div className="actions">
                <button
                    type="button"
                    className="danger-button"
                    disabled={disabled}
                    onClick={() => {
                        setAsking(false)
                        onConfirm()
                    }}
                >
                    {confirm}
                </button>
                <button type="button" className="quiet" data-back="" onClick={() => setAsking(false)}>
                    No
                </button>
            </div>
        </div>
    )
    if (!modal || typeof HTMLDialogElement === "undefined" || !HTMLDialogElement.prototype.showModal) return prompt
    return (
        <>
            {trigger}
            <dialog ref={dialog} className="member-confirm" aria-label={question} onCancel={() => setAsking(false)}>
                {prompt}
            </dialog>
        </>
    )
}

/** Who may change what follows, for a viewer who is known not to be the server's owner. The page does not know who is an Administrator */
export function OwnerNote({
    section: { userId, defaultOwnerId },
    children = "Only the server owner and Administrators can change this",
}: {
    section: { userId?: string | undefined; defaultOwnerId?: string | undefined }
    children?: ReactNode
}) {
    if (!userId || !defaultOwnerId || userId === defaultOwnerId) return null
    return (
        <p className="notice" role="note">
            {children}
        </p>
    )
}

/** What people call something: The name as it was typed, or else its chat name as people write it */
export const titleOf = (thing: { name: string; title?: string | undefined }) => thing.title ?? plainName(thing.name)
/** The words of a few choices by their stored value, for the list of unsaved changes */
export const wordsOf = (options: readonly Choice[]): Readonly<Record<string, string>> =>
    Object.fromEntries(options.map(({ value, label }) => [value, typeof label === "string" ? label : value]))
