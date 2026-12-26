import { isId } from "@neonflux/contracts/common"
import { format } from "@neontechspace/fluxerly/core"
import { MEMBER_ACCESS_ROLES, MEMBER_ACCESS_USERS, type MemberAccessLists } from "@neonflux/contracts/shared"
import type { DashboardListedJob, DashboardConfigurationOperationMap } from "@neonflux/backend/dashboard-contracts"
import { useEffect, useId, useRef, useState } from "react"
import { ConfigForm } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { idsValue, nameFrom } from "./configuration-values"
import type { FormValues } from "./settings-form"
import { MemberPicker, useMemberSearch } from "./member-search"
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
/** The name of something in chat commands. It takes any wording, and what commands use instead shows below the field */
export function NameField({
    label,
    value,
    onChange,
    disabled,
    placeholder,
    command,
    required = false,
}: Field & {
    placeholder?: string | undefined
    /** What stands before the name in the command, such as !answer */
    command?: string | undefined
    required?: boolean | undefined
}) {
    const help = useId(),
        typed = value.trim(),
        name = nameFrom(typed),
        differs = typed !== "" && name !== typed
    const field = (
        <input
            aria-label={label}
            aria-describedby={differs ? help : undefined}
            required={required}
            maxLength={64}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            placeholder={placeholder}
            value={value}
            disabled={disabled}
            onChange={(event) => onChange(event.target.value)}
        />
    )
    return (
        <label>
            {label}
            {command === undefined ? (
                field
            ) : (
                <span className="prefixed">
                    <span aria-hidden="true">{command}</span>
                    {field}
                </span>
            )}
            {differs && (
                <span className="field-help" id={help}>
                    {name ? `In commands it is ${name}` : "Use letters from a to z or digits"}
                </span>
            )}
        </label>
    )
}
const COPY_ID = "In Fluxer, open the member's menu and choose Copy user ID"
/** How to get the ID of a member, for a place that cannot search for names */
export function MemberHelp({ id }: { id: string }) {
    return (
        <span className="field-help" id={id}>
            {COPY_ID}
        </span>
    )
}
/**
 * One person, found by name where the dashboard can search. Elsewhere it takes an ID or a pasted mention and says where the ID comes from,
 * since Fluxer shows none by itself
 */
export function MemberField({
    label,
    value,
    onChange,
    disabled,
    placeholder,
    required = false,
    helpId,
}: Omit<Field, "label"> & {
    label?: string | undefined
    placeholder?: string | undefined
    required?: boolean | undefined
    /** The ID of a MemberHelp that stands elsewhere, such as below the buttons beside the field */
    helpId?: string | undefined
}) {
    const own = useId(),
        help = helpId ?? own,
        search = useMemberSearch()
    if (search)
        return (
            <MemberPicker
                search={search}
                label={label ?? "Member"}
                value={value ? [value] : []}
                onChange={([id]) => onChange(id ?? "")}
                disabled={disabled}
                required={required}
                placeholder={placeholder}
            />
        )
    const named = label ?? "Member ID"
    return (
        <label>
            {named}
            <input
                aria-label={named}
                aria-describedby={help}
                required={required}
                inputMode="numeric"
                maxLength={24}
                placeholder={placeholder ?? "Member ID"}
                value={value}
                disabled={disabled}
                onChange={(event) => {
                    const mention = format.tryParseMention(event.target.value.trim())
                    onChange(mention.ok && mention.value.kind === "user" ? mention.value.id : event.target.value)
                }}
            />
            {!helpId && <MemberHelp id={own} />}
        </label>
    )
}
/** Where a voice room runs. Empty leaves the choice to Fluxer. Without a list from Fluxer, a region is typed */
export function RegionField({
    value,
    onChange,
    disabled,
    regions,
}: Omit<Field, "label"> & { regions: readonly { id: string; name: string }[] | undefined }) {
    const label = "Voice region, empty for automatic"
    if (regions?.length)
        return (
            <SearchPicker
                label={label}
                options={[...regions]}
                value={value ? [value] : []}
                disabled={disabled}
                onChange={(ids) => onChange(ids[0] ?? "")}
            />
        )
    return (
        <label>
            {label}
            <input
                maxLength={64}
                autoCapitalize="none"
                value={value}
                disabled={disabled}
                onChange={(event) => onChange(event.target.value)}
            />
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
    const box = useRef<HTMLTextAreaElement>(null),
        about = useId()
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
                aria-label={label}
                aria-describedby={problem || help ? about : undefined}
                rows={3}
                value={text}
                disabled={disabled}
                placeholder={placeholder ?? (ids ? "IDs or mentions, one per line" : "One per line")}
                spellCheck={!ids}
                onChange={(event) => change(event.target.value)}
            />
            {(problem || help) && (
                <span
                    id={about}
                    className={problem ? "field-help error-text" : "field-help"}
                    role={problem ? "status" : undefined}
                >
                    {problem || help}
                </span>
            )}
        </label>
    )
}
/** More people than this stay a list of IDs, which is quicker to read through and to paste */
const NAMED_PEOPLE = 50
/** A list of exact IDs. people says that they are members, who are found by name where the dashboard can search */
export function IdList({ people = true, ...props }: Field & { max: number; people?: boolean | undefined }) {
    const search = useMemberSearch(),
        chosen = JSON.parse(props.value || "[]") as string[]
    return people && search && chosen.length <= NAMED_PEOPLE ? (
        <MemberPicker
            search={search}
            label={props.label}
            value={chosen}
            onChange={(ids) => props.onChange(JSON.stringify(ids))}
            max={props.max}
            disabled={props.disabled}
        />
    ) : (
        <TextList {...props} help={people ? COPY_ID : undefined} maxLength={19} ids />
    )
}
export function StringList(
    props: Field & { max: number; maxLength: number; placeholder?: string | undefined; help?: string | undefined },
) {
    return <TextList {...props} />
}

const ids = (value: string | boolean | undefined) => JSON.parse(String(value)) as string[]
/** Who may use a member feature: the allow and block lists of the role picker, showcases or profiles, saved for that feature only */
export function AccessForm<F extends "rolepicker" | "showcase" | "profile">(
    props: ConfigSectionProps<F> & { access: MemberAccessLists; what: string },
) {
    const roles = selectableRoles(props.catalog),
        picks = { loading: props.catalogLoading, allowManual: props.catalogError, catalog: true },
        { access } = props
    const remote: { configRevision: number; jobs: DashboardListedJob[] } = props.remote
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
