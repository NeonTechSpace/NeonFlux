import { useRef } from "react"
import type { ReactNode } from "react"
import { isName } from "@neonflux/contracts/common"
import { ONBOARDING_STEPS, ONBOARDING_TEXT } from "@neonflux/contracts/onboarding"
import type { OnboardingStep } from "@neonflux/contracts/onboarding"
import { publicationChannels, selectableRoles } from "./catalog-options"
import type { ConfigSectionProps } from "./configuration-form"
import { dashboardHref, dashboardLocationFromPath } from "./dashboard-location"
import { SearchPicker } from "./search-picker"
import { FluxerMessagePreview } from "./fluxer-preview"
import { Choices, OwnerNote, PowerForm, plainName, titleOf, useSteps, wordsOf } from "./form-parts"
import { FormInputError, SettingsForm } from "./settings-form"

type Props = ConfigSectionProps<"onboarding">
type Checklist = Props["checklist"]
type Row = { type: OnboardingStep["type"]; name: string; channelId: string; text: string }
const kinds: ReadonlyArray<{ value: Row["type"]; label: string }> = [
    { value: "rules", label: "Accept the rules" },
    { value: "panel", label: "Pick roles by reaction" },
    { value: "menu", label: "Pick roles in the role picker" },
    { value: "link", label: "Visit a channel" },
]
const deliveries = [
    { value: "welcome", label: "The channel welcome" },
    { value: "dm", label: "The direct message" },
]
const toRow = (step: OnboardingStep): Row => ({
    type: step.type,
    name: "name" in step ? step.name : "",
    channelId: step.type === "link" ? step.channelId : "",
    text: step.type === "link" ? step.text : "",
})
const rowsOf = (value: string | boolean | undefined) => JSON.parse(String(value)) as Row[]
/** The step list as the form edits it, checked like the bot checks it */
function stepsValue(value: string | boolean | undefined): OnboardingStep[] {
    return rowsOf(value).map((row, index) => {
        const position = `Step ${index + 1}`
        if (row.type === "rules") return { type: "rules" }
        if (row.type === "link") {
            if (!row.channelId) throw new FormInputError(`${position}: Choose a channel`)
            if (!row.text.trim() || row.text.trim().length > ONBOARDING_TEXT)
                throw new FormInputError(`${position}: Write what to do there, in up to ${ONBOARDING_TEXT} characters`)
            return { type: "link", channelId: row.channelId, text: row.text.trim() }
        }
        const name = row.name.trim().toLowerCase()
        if (!isName(name))
            throw new FormInputError(
                `${position}: Choose the ${row.type === "panel" ? "message" : "menu"} with the roles`,
            )
        return { type: row.type, name }
    })
}

/** The line a step shows newcomers, or why it is left out for now, which is empty while the step is not filled in. The bot leaves out a step
 *  nobody could finish */
function stepLine(row: Row, checklist: Checklist, delivery: string): { text: string } | { problem: string } {
    const name = row.name.trim().toLowerCase()
    if (row.type === "link")
        return row.channelId && row.text.trim() ? { text: `<#${row.channelId}> ${row.text.trim()}` } : { problem: "" }
    if (row.type === "menu") {
        if (!checklist?.menus) return { problem: "The role picker could not be checked" }
        const menu = checklist.menus.menus.find((item) => item.name === name)
        if (!name) return { problem: "" }
        if (!checklist.menus.enabled) return { problem: "Left out until the role picker is on" }
        return menu?.roleIds.length
            ? {
                  text: `Choose your ${menu.title ?? name} roles in the [role picker](<${window.location.origin}${dashboardHref({ server: dashboardLocationFromPath(window.location.pathname)?.server, own: "rolepicker" })}>)`,
              }
            : { problem: "Left out until this menu has roles" }
    }
    if (!checklist?.roles) return { problem: "The posted messages could not be checked" }
    const { panels, settings } = checklist.roles,
        rules = row.type === "rules"
    if (!rules && !name) return { problem: "" }
    const panel = panels.find((item) =>
        rules ? item.kind === "verification" : item.kind === "reaction" && item.name === name,
    )
    if (!(rules ? settings.verificationEnabled : settings.panelsEnabled))
        return { problem: `Left out until ${rules ? "verification is" : "reaction roles are"} on` }
    if (!panel?.enabled || panel.withdrawing || !panel.published)
        return { problem: `Left out until its message is posted` }
    if (rules && checklist.routes?.[delivery === "dm" ? "dm" : "welcome"].timing === "verified")
        return { problem: "Left out, since the greeting is sent once the rules are accepted" }
    const channel = `<#${panel.published.channelId}>`
    return {
        text: rules ? `Accept the server rules in ${channel}` : `Pick your ${panel.title ?? name} roles in ${channel}`,
    }
}

function StepsField({
    value,
    delivery,
    onChange,
    disabled,
    props,
}: {
    value: string
    delivery: string
    onChange: (next: string) => void
    disabled: boolean
    props: Props
}) {
    const rows = rowsOf(value),
        { checklist } = props
    const nextId = useRef(0),
        keys = useRef<string[]>([])
    const mint = () => `step-${++nextId.current}`
    while (keys.current.length < rows.length) keys.current.push(mint())
    if (keys.current.length > rows.length) keys.current = keys.current.slice(0, rows.length)
    const change = (next: Row[]) => onChange(JSON.stringify(next))
    const patch = (index: number, patched: Partial<Row>) =>
        change(rows.map((row, i) => (i === index ? { ...row, ...patched } : row)))
    const swap = (index: number, step: number) => {
        const next = [...rows],
            order = [...keys.current]
        for (const list of [next, order] as unknown[][])
            [list[index], list[index + step]] = [list[index + step], list[index]]
        keys.current = order
        change(next)
    }
    const pickName = (index: number, row: Row) => {
        const panel = row.type === "panel",
            label = panel ? "Message with the roles" : "Menu"
        const known = panel
            ? checklist?.roles?.panels.filter((item) => item.kind === "reaction")
            : checklist?.menus?.menus
        // Without the lists, a name can still be typed
        return known ? (
            <SearchPicker
                label={label}
                options={known.map((item) => ({ id: item.name, name: titleOf(item) }))}
                value={row.name ? [row.name] : []}
                disabled={disabled}
                onChange={(names) => patch(index, { name: names[0] ?? "" })}
            />
        ) : (
            <label>
                {label}
                <input
                    required
                    maxLength={32}
                    value={row.name}
                    disabled={disabled}
                    onChange={(event) => patch(index, { name: event.target.value })}
                />
            </label>
        )
    }
    return (
        <div className="checklist-steps" role="group" aria-label="Steps">
            <h2>Steps</h2>
            {rows.length > 0 && (
                <ol>
                    {rows.map((row, index) => {
                        const line = stepLine(row, checklist, delivery)
                        return (
                            <li key={keys.current[index]}>
                                <div className="step-main">
                                    <label>
                                        <span className="visually-hidden">Step {index + 1}</span>
                                        <select
                                            aria-label={`Step ${index + 1}`}
                                            value={row.type}
                                            disabled={disabled}
                                            onChange={(event) =>
                                                patch(index, {
                                                    type: event.target.value as Row["type"],
                                                    name: "",
                                                    ...(event.target.value === "link"
                                                        ? {}
                                                        : { channelId: "", text: "" }),
                                                })
                                            }
                                        >
                                            {kinds.map((kind) => (
                                                <option key={kind.value} value={kind.value}>
                                                    {kind.label}
                                                </option>
                                            ))}
                                        </select>
                                    </label>
                                    <span className="order-moves">
                                        {([-1, 1] as const).map((step) => (
                                            <button
                                                key={step}
                                                type="button"
                                                className="quiet"
                                                aria-label={`Move step ${index + 1} ${step < 0 ? "up" : "down"}`}
                                                disabled={
                                                    disabled || (step < 0 ? index === 0 : index === rows.length - 1)
                                                }
                                                onClick={() => swap(index, step)}
                                            >
                                                <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                                                    <path d={step < 0 ? "M6 14l6-6 6 6" : "M6 10l6 6 6-6"} />
                                                </svg>
                                            </button>
                                        ))}
                                        <button
                                            type="button"
                                            className="quiet row-remove"
                                            aria-label={`Remove step ${index + 1}`}
                                            disabled={disabled}
                                            onClick={() => {
                                                keys.current = keys.current.filter((_, i) => i !== index)
                                                change(rows.filter((_, i) => i !== index))
                                            }}
                                        >
                                            ×
                                        </button>
                                    </span>
                                </div>
                                {(row.type === "panel" || row.type === "menu") && pickName(index, row)}
                                {row.type === "link" && (
                                    <div className="field-pair">
                                        <SearchPicker
                                            catalog
                                            label="Channel"
                                            options={publicationChannels(props.catalog)}
                                            loading={props.catalogLoading}
                                            allowManual={props.catalogError}
                                            value={row.channelId ? [row.channelId] : []}
                                            disabled={disabled}
                                            onChange={(ids) => patch(index, { channelId: ids[0] ?? "" })}
                                        />
                                        <label>
                                            What to do there
                                            <input
                                                required
                                                maxLength={ONBOARDING_TEXT}
                                                placeholder="Say hello"
                                                value={row.text}
                                                disabled={disabled}
                                                onChange={(event) => patch(index, { text: event.target.value })}
                                            />
                                        </label>
                                    </div>
                                )}
                                {"problem" in line && line.problem && checklist && (
                                    <p className="step-problem">{line.problem}</p>
                                )}
                            </li>
                        )
                    })}
                </ol>
            )}
            {rows.length < ONBOARDING_STEPS ? (
                <button
                    type="button"
                    className="secondary"
                    disabled={disabled}
                    onClick={() => {
                        keys.current = [...keys.current, mint()]
                        // The first kind that is not in the list yet is the likeliest next step
                        const type = kinds.find((kind) => !rows.some((row) => row.type === kind.value))?.value ?? "link"
                        change([...rows, { type, name: "", channelId: "", text: "" }])
                    }}
                >
                    Add a step
                </button>
            ) : (
                <p className="field-help">{`${ONBOARDING_STEPS} steps is the most a checklist can have`}</p>
            )}
        </div>
    )
}

const stepName = (row: Row) =>
    `${kinds.find((kind) => kind.value === row.type)!.label}${row.name ? ` (${plainName(row.name)})` : ""}`
export function OnboardingSettings(props: Props) {
    const { data, configRevision: revision, jobs } = props.remote,
        { settings } = data,
        run = useSteps(props),
        prefix = props.prefix ?? "!"
    const roles = selectableRoles(props.catalog),
        welcomeId = props.checklist?.routes?.welcome.channelId,
        welcomeChannel = props.catalog?.channels.find((channel) => channel.id === welcomeId)?.name ?? "welcome"
    /** Whether the greeting that carries the checklist is on, and the way to it when it is not */
    const greeting = (delivery: string): ReactNode => {
        const route = delivery === "dm" ? "dm" : "welcome",
            current = props.checklist?.routes?.[route]
        if (current?.enabled || (!current && props.checklist)) return null
        return (
            <div className="notice" role="status" aria-busy={!current || undefined} inert={!current}>
                <span>
                    {route === "dm" ? "The direct message to newcomers" : "The welcome in a channel"} is off, so nobody
                    gets this
                </span>
                {(props.openGreetingTask || props.openSection) && (
                    <button
                        type="button"
                        className="secondary"
                        onClick={() =>
                            props.openGreetingTask
                                ? props.openGreetingTask("greetings", { route })
                                : props.openSection?.("greetings")
                        }
                    >
                        Open Greetings
                    </button>
                )}
            </div>
        )
    }
    return (
        <div className="role-section own-heads">
            <PowerForm
                section={props}
                title="Newcomer checklist"
                on={settings.enabled}
                operation={(enabled) => ({ type: "module", enabled })}
            />
            <OwnerNote section={props} />
            {props.checklist?.error && (
                <p className="notice" role="status">
                    Some steps could not be checked. Reload the page to try again
                </p>
            )}
            <SettingsForm
                title="Checklist"
                description=""
                connected={props.connected}
                jobs={jobs}
                resetAfterApplied
                fieldLabels={{ steps: "Steps", delivery: "Sent with", roleId: "Role at the end" }}
                fieldWords={{
                    delivery: wordsOf(deliveries),
                    steps: (value, name) =>
                        rowsOf(value)
                            .map((row) => (row.type === "link" ? `${name(row.channelId)} ${row.text}` : stepName(row)))
                            .join(", ") || "None",
                }}
                snapshot={{
                    revision,
                    values: {
                        steps: JSON.stringify(settings.steps.map(toRow)),
                        delivery: settings.delivery,
                        roleId: settings.completionRoleId ?? "",
                    },
                }}
                save={(values, expectedRevision, { baseValues: base }) => {
                    const steps = stepsValue(values.steps)
                    return run(
                        [
                            () => (values.steps === base.steps ? undefined : { type: "steps", steps }),
                            () =>
                                values.delivery === base.delivery
                                    ? undefined
                                    : { type: "delivery", delivery: values.delivery === "dm" ? "dm" : "welcome" },
                            () =>
                                values.roleId === base.roleId
                                    ? undefined
                                    : { type: "role", roleId: values.roleId ? String(values.roleId) : null },
                        ],
                        expectedRevision,
                    )
                }}
                fields={(values, edit, disabled) => {
                    const lines = rowsOf(values.steps)
                        .map((row) => stepLine(row, props.checklist, String(values.delivery)))
                        .flatMap((line) => ("text" in line ? [line.text] : []))
                    return (
                        <div className="with-preview">
                            <div>
                                <StepsField
                                    value={String(values.steps)}
                                    delivery={String(values.delivery)}
                                    onChange={(next) => edit("steps", next)}
                                    disabled={disabled}
                                    props={props}
                                />
                                <Choices
                                    label="Sent with"
                                    value={String(values.delivery)}
                                    onChange={(value) => edit("delivery", value)}
                                    disabled={disabled}
                                    options={deliveries}
                                />
                                {greeting(String(values.delivery))}
                                <SearchPicker
                                    catalog
                                    label="Role once everything is done"
                                    options={roles}
                                    loading={props.catalogLoading}
                                    allowManual={props.catalogError}
                                    value={values.roleId ? [String(values.roleId)] : []}
                                    disabled={disabled}
                                    onChange={(ids) => edit("roleId", ids[0] ?? "")}
                                />
                            </div>
                            <div>
                                {lines.length > 0 && (
                                    <FluxerMessagePreview
                                        channelLabel={values.delivery === "dm" ? "Direct message" : welcomeChannel}
                                        channelPrefix={values.delivery === "dm" ? "" : undefined}
                                        showDisclaimer={false}
                                        names={props.catalog}
                                        message={{
                                            content: [
                                                "**Getting started**",
                                                ...lines.map((line, index) => `${index + 1}. ${line}`),
                                                `Send ${prefix}onboarding in the server to see what is left`,
                                            ].join("\n"),
                                        }}
                                    />
                                )}
                                {data.completions > 0 && (
                                    <p className="muted">
                                        {data.completions === 1 ? "1 member" : `${data.completions} members`} finished
                                        it in the last 7 days
                                    </p>
                                )}
                            </div>
                        </div>
                    )
                }}
            />
        </div>
    )
}
