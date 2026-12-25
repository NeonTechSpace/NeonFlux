import { isId } from "@neonflux/contracts/common"
import { format } from "@neontechspace/fluxerly/core"
import type { PublishingKind } from "@neonflux/contracts/publishing-base"
import { MEMBER_ACCESS_ROLES, MEMBER_ACCESS_USERS, type MemberAccessLists } from "@neonflux/contracts/shared"
import type {
    DashboardConfigurationJob,
    DashboardConfigurationOperationMap,
} from "@neonflux/backend/dashboard-contracts"
import { useEffect, useRef, useState } from "react"
import { ConfigForm } from "./configuration-form"
import type { ConfigSectionProps, TemplateOption } from "./configuration-form"
import { idsValue } from "./configuration-values"
import type { FormValues } from "./settings-form"
import { SearchPicker } from "./search-picker"
import { selectableRoles } from "./catalog-options"

interface Field {
    label: string
    value: string
    onChange: (value: string) => void
    disabled?: boolean | undefined
}
export function NumberField({
    label,
    value,
    onChange,
    disabled,
    min,
    max,
    required = true,
}: Field & { min: number; max: number; required?: boolean }) {
    return (
        <label>
            {label}
            <input
                type="number"
                inputMode="numeric"
                step={1}
                required={required}
                min={min}
                max={max}
                value={value}
                disabled={disabled}
                onChange={(event) => onChange(event.target.value)}
            />
        </label>
    )
}
export function ChoiceField({
    label,
    value,
    onChange,
    disabled,
    options,
}: Field & { options: ReadonlyArray<{ value: string; label: string }> }) {
    return (
        <label>
            {label}
            <select value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
                {options.map((option) => (
                    <option key={option.value} value={option.value}>
                        {option.label}
                    </option>
                ))}
            </select>
        </label>
    )
}
/** Many short entries in one text box, one per line. IDs may also be apart or split by commas, and a mention counts as its ID */
function TextList({
    label,
    value,
    onChange,
    disabled,
    max,
    maxLength,
    ids = false,
    placeholder,
    help,
}: Field & {
    max: number
    maxLength: number
    ids?: boolean
    placeholder?: string | undefined
    help?: string | undefined
}) {
    const box = useRef<HTMLTextAreaElement>(null)
    const [text, setText] = useState(() => (JSON.parse(value || "[]") as string[]).join("\n"))
    const written = useRef(value)
    // A saved or restored value replaces the text, while typing keeps its own line breaks
    useEffect(() => {
        if (value === written.current) return
        written.current = value
        setText((JSON.parse(value || "[]") as string[]).join("\n"))
    }, [value])
    const entries = JSON.parse(value || "[]") as string[]
    const wrong = entries.filter((entry) => (ids ? !isId(entry) : entry.length > maxLength))
    const problem = wrong.length
        ? `${wrong.length === 1 ? `“${wrong[0]}” is` : `${wrong.length} entries are`} ${ids ? "not an ID" : `longer than ${maxLength} characters`}`
        : entries.length > max
          ? `${entries.length} entries, and ${max} fit`
          : ""
    useEffect(() => box.current?.setCustomValidity(problem), [problem])
    const change = (next: string) => {
        const parsed = ids
            ? next.split(/[\s,]+/).map((entry) => {
                  const mention = format.tryParseMention(entry)
                  return mention.ok && mention.value.kind === "user" ? mention.value.id : entry
              })
            : next.split(/\r?\n/).map((line) => line.trim())
        written.current = JSON.stringify([...new Set(parsed)].filter(Boolean))
        setText(next)
        onChange(written.current)
    }
    return (
        <label>
            {label}
            <textarea
                ref={box}
                rows={3}
                value={text}
                disabled={disabled}
                placeholder={placeholder ?? (ids ? "IDs or mentions, one per line" : "One per line")}
                spellCheck={!ids}
                onChange={(event) => change(event.target.value)}
            />
            {(problem || help) && (
                <span
                    className={problem ? "field-help error-text" : "field-help"}
                    role={problem ? "status" : undefined}
                >
                    {problem || help}
                </span>
            )}
        </label>
    )
}
/** A list of exact user IDs */
export function IdList(props: Field & { max: number; help?: string | undefined }) {
    return <TextList {...props} maxLength={19} ids />
}
export function StringList(
    props: Field & { max: number; maxLength: number; placeholder?: string | undefined; help?: string | undefined },
) {
    return <TextList {...props} />
}

interface TemplateBinding {
    kind: PublishingKind
    name: string
    revision: number
}
export function TemplatePicker({
    label,
    value,
    onChange,
    disabled,
    templates,
    loading = false,
    error = false,
    kinds = ["template"],
    loadMore,
    hasMore = false,
    follows = false,
    createTemplate,
    initialSelection,
}: Field & {
    templates?: TemplateOption[] | undefined
    createTemplate?: (() => void) | undefined
    initialSelection?: TemplateOption | undefined
    /** The route sends the template's latest content, so the chosen version only confirms the template */
    follows?: boolean | undefined
    loading?: boolean | undefined
    error?: boolean | undefined
    kinds?: PublishingKind[]
    loadMore?: (() => void) | undefined
    hasMore?: boolean | undefined
}) {
    const selected = value ? (JSON.parse(value) as TemplateBinding) : undefined
    const key = (row: TemplateBinding) => JSON.stringify({ kind: row.kind, name: row.name, revision: row.revision })
    // The form hydrates its stored draft when the first fresh snapshot arrives. Wait for the edit to survive hydration.
    const restored = useRef(false)
    useEffect(() => {
        if (initialSelection && !disabled && !restored.current) {
            if (value === key(initialSelection)) restored.current = true
            else onChange(key(initialSelection))
        }
    }, [initialSelection, disabled, onChange, value])
    const options = (templates ?? [])
        .filter((row) => kinds.includes(row.kind))
        .map((row) => ({ id: key(row), name: kinds.length > 1 ? `${row.name} (${row.kind})` : row.name }))
    const current = selected
        ? templates?.find((row) => row.kind === selected.kind && row.name === selected.name)
        : undefined
    // A place that follows its message always sends the newest one, so that is the one shown as chosen
    const chosen = selected && key(follows && current ? current : selected)
    if (selected && chosen && !options.some((option) => option.id === chosen))
        options.unshift({
            id: chosen,
            name: current && !follows ? `${selected.name} (as it was before)` : selected.name,
        })
    return (
        <div>
            {createTemplate && !options.length && !loading && !error && !hasMore ? (
                <p className="field-help">No saved messages yet</p>
            ) : (
                <SearchPicker
                    label={label}
                    options={options}
                    value={chosen ? [chosen] : []}
                    onChange={(values) => onChange(values[0] ?? "")}
                    disabled={disabled}
                    loading={loading && !selected}
                />
            )}
            {createTemplate && (
                <button type="button" className="secondary" disabled={disabled} onClick={createTemplate}>
                    Write one
                </button>
            )}
            {!follows && current && selected && current.revision > selected.revision && (
                <p className="notice" role="status">
                    {selected.name} was changed since you chose it.{" "}
                    <button
                        type="button"
                        className="secondary"
                        disabled={disabled}
                        onClick={() => onChange(key(current))}
                    >
                        Use the new one
                    </button>
                </p>
            )}
            {error && (
                <p className="notice error" role="status">
                    Saved messages could not be loaded. Your choice is kept
                </p>
            )}
            {hasMore && loadMore && (
                <button type="button" className="secondary" disabled={disabled || loading} onClick={loadMore}>
                    Load more
                </button>
            )}
        </div>
    )
}

const ids = (value: string | boolean | undefined) => JSON.parse(String(value)) as string[]
/** Who may use a member feature: the allow and block lists of the role picker, showcases or profiles, saved for that feature only */
export function AccessForm<F extends "rolepicker" | "showcase" | "profile">(
    props: ConfigSectionProps<F> & { access: MemberAccessLists; what: string },
) {
    const roles = selectableRoles(props.catalog),
        picks = { loading: props.catalogLoading, allowManual: props.catalogError, catalog: true },
        { access } = props
    const remote: { configRevision: number; jobs: DashboardConfigurationJob[] } = props.remote
    return (
        <ConfigForm<F>
            queue={props.queue}
            connected={props.connected}
            jobs={remote.jobs}
            title={`Who may ${props.what}`}
            description=""
            snapshot={{
                revision: remote.configRevision,
                values: {
                    allowRoleIds: JSON.stringify(access.allowRoleIds),
                    blockRoleIds: JSON.stringify(access.blockRoleIds),
                    allowUserIds: JSON.stringify(access.allowUserIds),
                    blockUserIds: JSON.stringify(access.blockUserIds),
                },
            }}
            operation={(values: FormValues) =>
                ({
                    type: "access-set",
                    allowRoleIds: idsValue(values.allowRoleIds, MEMBER_ACCESS_ROLES, "allowed roles"),
                    blockRoleIds: idsValue(values.blockRoleIds, MEMBER_ACCESS_ROLES, "blocked roles"),
                    allowUserIds: idsValue(values.allowUserIds, MEMBER_ACCESS_USERS, "allowed user IDs"),
                    blockUserIds: idsValue(values.blockUserIds, MEMBER_ACCESS_USERS, "blocked user IDs"),
                }) as DashboardConfigurationOperationMap[F]
            }
            fields={(values, edit, disabled) => (
                <>
                    <SearchPicker
                        {...picks}
                        label="Only these roles"
                        options={roles}
                        multiple
                        value={ids(values.allowRoleIds)}
                        disabled={disabled}
                        onChange={(next) => edit("allowRoleIds", JSON.stringify(next))}
                    />
                    <SearchPicker
                        {...picks}
                        label="Never these roles"
                        options={roles}
                        multiple
                        value={ids(values.blockRoleIds)}
                        disabled={disabled}
                        onChange={(next) => edit("blockRoleIds", JSON.stringify(next))}
                    />
                    <details>
                        <summary>Single people</summary>
                        <div className="field-pair">
                            <IdList
                                label="Only these people"
                                value={String(values.allowUserIds)}
                                onChange={(value) => edit("allowUserIds", value)}
                                disabled={disabled}
                                max={MEMBER_ACCESS_USERS}
                            />
                            <IdList
                                label="Never these people"
                                value={String(values.blockUserIds)}
                                onChange={(value) => edit("blockUserIds", value)}
                                disabled={disabled}
                                max={MEMBER_ACCESS_USERS}
                            />
                        </div>
                    </details>
                </>
            )}
        />
    )
}
