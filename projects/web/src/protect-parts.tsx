import { useId, useState } from "react"
import type { ReactNode } from "react"
import type { DashboardOverviewState } from "@neonflux/backend/dashboard-contracts"
import { StateMark } from "./area-page"
import { hasRowDraft, useDraftScope } from "./drafts"

/** A sheet of related protections: Its name and the control for all of them. note is for a state that needs a person's eye */
export function Guards({
    name,
    note,
    control,
    tone,
    children,
}: {
    name: string
    note?: ReactNode
    control?: ReactNode
    tone?: "warn" | "danger" | undefined
    children?: ReactNode
}) {
    return (
        <section className="guards" data-tone={tone}>
            <header className="guards-head">
                <div>
                    <h2>{name}</h2>
                    {note && <p>{note}</p>}
                </div>
                {control}
            </header>
            {children}
        </section>
    )
}

/** One protection: Its name, its value beside it, its switch, and its settings in place. The settings stay mounted so a link
 *  or an unsaved edit can reach them. A listed thing passes its row and a function instead, whose forms mount only while it is open */
export function Guard({
    name,
    value,
    warn = false,
    control,
    state,
    row,
    children,
}: {
    name: string
    /** What it is set to, in a word or a few */
    value?: ReactNode
    /** The value is a problem */
    warn?: boolean
    control?: ReactNode
    /** Whether it runs, for one whose switch asks for more than a flip and so sits among its settings */
    state?: DashboardOverviewState
    row?: string
    children?: ReactNode | (() => ReactNode)
}) {
    const scope = useDraftScope(),
        body = useId()
    const [open, setOpen] = useState(() => row !== undefined && hasRowDraft(scope, row))
    const text = (
        <>
            <span className="guard-name">{name}</span>
            {value && (
                <span className="guard-value" data-warn={warn || undefined}>
                    {value}
                </span>
            )}
        </>
    )
    return (
        <div className="guard">
            <div className="guard-head">
                <h3>
                    {children ? (
                        <button type="button" aria-expanded={open} aria-controls={body} onClick={() => setOpen(!open)}>
                            {text}
                        </button>
                    ) : (
                        <span>{text}</span>
                    )}
                </h3>
                {control ?? <StateMark state={state} />}
            </div>
            {children && (
                <details
                    id={body}
                    className="guard-body"
                    open={open}
                    onToggle={(event) => setOpen(event.currentTarget.open)}
                >
                    <summary hidden>{name}</summary>
                    <div className="guard-forms">{typeof children === "function" ? open && children() : children}</div>
                </details>
            )}
        </div>
    )
}

type Edit = (key: string, value: string | boolean) => void
/** The fields of a form that holds one yes or no value, shown as the switch of its row */
export const switchField =
    (key: string, label: string) =>
    (values: Record<string, string | boolean>, edit: Edit, disabled: boolean): ReactNode => (
        <label className="guard-switch">
            <input
                type="checkbox"
                aria-label={label}
                checked={Boolean(values[key])}
                disabled={disabled}
                onChange={(event) => edit(key, event.target.checked)}
            />
        </label>
    )

/** A yes or no value with its words beside it. help is only for what someone would otherwise get wrong */
export function Check({
    label,
    help,
    checked,
    disabled,
    onChange,
}: {
    label: string
    help?: ReactNode
    checked: boolean
    disabled?: boolean | undefined
    onChange: (checked: boolean) => void
}) {
    const id = useId()
    return (
        <label className="guard-check">
            <input
                type="checkbox"
                aria-label={help ? label : undefined}
                aria-describedby={help ? id : undefined}
                checked={checked}
                disabled={disabled}
                onChange={(event) => onChange(event.target.checked)}
            />
            <span>
                {label}
                {help && <small id={id}>{help}</small>}
            </span>
        </label>
    )
}

/** A choice between a few ways, all visible at once. A slim one is a row of names, and tiles hold many names */
export function Choices({
    label,
    hideLabel = false,
    value,
    options,
    disabled,
    slim = false,
    tiles = false,
    onChange,
}: {
    label: string
    hideLabel?: boolean
    value: string
    options: ReadonlyArray<{ value: string; label: string; about?: string; tone?: "warn" | "danger" }>
    disabled?: boolean | undefined
    slim?: boolean
    tiles?: boolean
    onChange: (value: string) => void
}) {
    const name = useId()
    return (
        <fieldset className="guard-choices" data-slim={slim || undefined} data-tiles={tiles || undefined}>
            <legend className={hideLabel ? "visually-hidden" : undefined}>{label}</legend>
            <div>
                {options.map((option, index) => (
                    <label key={option.value} data-tone={option.tone}>
                        <input
                            type="radio"
                            name={name}
                            value={option.value}
                            aria-label={option.label}
                            aria-describedby={option.about ? `${name}-${index}` : undefined}
                            checked={value === option.value}
                            disabled={disabled}
                            onChange={() => onChange(option.value)}
                        />
                        <span>
                            {option.label}
                            {option.about && <small id={`${name}-${index}`}>{option.about}</small>}
                        </span>
                    </label>
                ))}
            </div>
        </fieldset>
    )
}

// Whole milliseconds, so no length is ever rounded into another one
const units = [
    { name: "day", size: 86400000 },
    { name: "hour", size: 3600000 },
    { name: "minute", size: 60000 },
    { name: "second", size: 1000 },
    { name: "millisecond", size: 1 },
] as const
const largest = (ms: number) => units.find(({ size }) => ms >= size && ms % size === 0) ?? units[3]
/** A length of time in the largest unit that says it in whole numbers, such as 15 minutes or 7 days */
export function spell(seconds: number) {
    const ms = Math.round(seconds * 1000),
        { name, size } = largest(ms),
        count = ms / size
    return `${count} ${name}${count === 1 ? "" : "s"}`
}

/** A length of time: A few usual ones to pick from, or any other in a unit of choice. The value is stored in steps of per seconds */
export function DurationField({
    label,
    value,
    onChange,
    disabled,
    min,
    max,
    choices,
    per = 1,
    zero,
}: {
    label: string
    value: string
    onChange: (value: string) => void
    disabled?: boolean | undefined
    min: number
    max: number
    choices: readonly number[]
    per?: number
    /** What a value of 0 means, when it is allowed */
    zero?: string
}) {
    const step = Math.round(per * 1000),
        amount = value === "" ? NaN : Number(value),
        ms = amount * step
    const usual = choices.includes(amount) || (zero !== undefined && amount === 0)
    const [other, setOther] = useState(!usual),
        [picked, setPicked] = useState<number>(() => largest(ms || min * step).size)
    const free = other || !usual
    // A saved length that the picked unit cannot say in whole numbers shows in one that can
    const size = Number.isFinite(ms) && ms % picked !== 0 ? largest(ms).size : picked
    const shown = Number.isFinite(ms) ? String(ms / size) : ""
    const fitting = units.filter(
        (unit) => unit.size >= step && unit.size <= max * step && (unit.size >= 1000 || size === unit.size),
    )
    return (
        <div className="guard-length">
            <label>
                {label}
                <select
                    value={free ? "other" : value}
                    disabled={disabled}
                    onChange={(event) => {
                        setOther(event.target.value === "other")
                        if (event.target.value !== "other") onChange(event.target.value)
                    }}
                >
                    {zero !== undefined && <option value="0">{zero}</option>}
                    {choices.map((choice) => (
                        <option key={choice} value={String(choice)}>
                            {spell(choice * per)}
                        </option>
                    ))}
                    <option value="other">Other</option>
                </select>
            </label>
            {free && (
                <div className="guard-length-other">
                    <input
                        type="number"
                        inputMode="numeric"
                        required
                        step={1}
                        min={Math.ceil((min * step) / size)}
                        max={Math.floor((max * step) / size)}
                        aria-label={`${label}: Amount`}
                        value={shown}
                        disabled={disabled}
                        onChange={(event) =>
                            onChange(
                                event.target.value === ""
                                    ? ""
                                    : String(Math.round((Number(event.target.value) * size) / step)),
                            )
                        }
                    />
                    <select
                        aria-label={`${label}: Unit`}
                        value={String(size)}
                        disabled={disabled}
                        onChange={(event) => {
                            const next = Number(event.target.value)
                            setPicked(next)
                            if (shown !== "") onChange(String(Math.round((Number(shown) * next) / step)))
                        }}
                    >
                        {fitting.map((unit) => (
                            <option key={unit.name} value={String(unit.size)}>
                                {unit.name}s
                            </option>
                        ))}
                    </select>
                </div>
            )}
        </div>
    )
}

/** Says a stored number of seconds, or of another unit whose seconds are per, for the list of unsaved changes */
export const lengthWords =
    (per = 1) =>
    (value: string) =>
        Number(value) > 0 ? spell(Number(value) * per) : undefined

/** Shown while a listed thing left the loaded pages and only its unsaved draft keeps it */
export function LeftPages() {
    return (
        <p className="notice" role="status">
            This is not in the loaded pages anymore. The draft stays here to copy
        </p>
    )
}
