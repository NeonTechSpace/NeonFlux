import { useRef } from "react"
import { ONBOARDING_STEPS, ONBOARDING_TEXT } from "@neonflux/contracts/onboarding"
import { isName } from "@neonflux/contracts/common"
import type { OnboardingStep } from "@neonflux/contracts/onboarding"
import { ConfigForm } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { ChoiceField } from "./configuration-fields"
import { idsValue } from "./configuration-values"
import { FormInputError } from "./settings-form"
import { SearchPicker } from "./search-picker"
import { publicationChannels, selectableRoles } from "./catalog-options"

type Row = { type: OnboardingStep["type"]; name: string; channelId: string; text: string }
const kinds = [
    { value: "rules", label: "Accept the rules" },
    { value: "panel", label: "Pick roles from a reaction panel" },
    { value: "menu", label: "Pick roles from a role picker menu" },
    { value: "link", label: "Visit a channel" },
]
const toRow = (step: OnboardingStep): Row => ({
    type: step.type,
    name: "name" in step ? step.name : "",
    channelId: step.type === "link" ? step.channelId : "",
    text: step.type === "link" ? step.text : "",
})
/** The step list as the form edits it, checked like the bot checks it */
function stepsValue(value: string | boolean | undefined): OnboardingStep[] {
    const rows = JSON.parse(String(value)) as Row[]
    return rows.map((row, index) => {
        const position = `Step ${index + 1}`
        if (row.type === "rules") return { type: "rules" }
        if (row.type === "link") {
            if (!row.channelId) throw new FormInputError(`${position}: Choose a channel`)
            if (!row.text.trim() || row.text.trim().length > ONBOARDING_TEXT)
                throw new FormInputError(`${position}: Write a line of 1 to ${ONBOARDING_TEXT} characters`)
            return { type: "link", channelId: row.channelId, text: row.text.trim() }
        }
        const name = row.name.trim().toLowerCase()
        if (!isName(name))
            throw new FormInputError(`${position}: Enter the ${row.type === "panel" ? "panel" : "menu"} name`)
        return { type: row.type, name }
    })
}

function ChecklistPreview({
    rows,
    checklist,
    channels,
}: {
    rows: Row[]
    checklist: ConfigSectionProps<"onboarding">["checklist"]
    channels: ReturnType<typeof publicationChannels>
}) {
    if (!checklist || !rows.length) return null
    const { roles, menus } = checklist
    const channel = (id: string) => "#" + (channels.find((channel) => channel.id === id)?.name ?? id)
    const visible: string[] = [],
        skipped: string[] = []
    for (const [index, row] of rows.entries()) {
        const name = row.name.trim().toLowerCase()
        const step = "Step " + (index + 1)
        if (row.type === "link") {
            if (row.channelId && row.text.trim()) visible.push(channel(row.channelId) + " " + row.text.trim())
            else skipped.push(step + " needs a channel and a line")
        } else if (row.type === "menu") {
            if (!menus) skipped.push(step + " awaits a role picker check")
            else if (menus.enabled && menus.menus.some((menu) => menu.name === name && menu.roleIds.length))
                visible.push("Choose your " + name + " roles in the role picker on the NeonFlux website")
            else skipped.push(step + " needs an enabled role picker and a menu with roles")
        } else if (!roles) skipped.push(step + " awaits a panel check")
        else {
            const rules = row.type === "rules"
            const panel = roles.panels.find((panel) =>
                rules ? panel.kind === "verification" : panel.kind === "reaction" && panel.name === name,
            )
            const enabled = rules ? roles.settings.verificationEnabled : roles.settings.panelsEnabled
            if (enabled && panel?.enabled && !panel.withdrawing && panel.published) {
                visible.push(
                    (rules ? "Accept the server rules in " : "Pick your " + name + " roles in ") +
                        channel(panel.published.channelId),
                )
            } else skipped.push(step + " needs an enabled, published " + (rules ? "rules panel" : "reaction panel"))
        }
    }
    return (
        <div aria-live="polite">
            <h3>Member preview</h3>
            {visible.length ? (
                <ol>
                    {visible.map((step, index) => (
                        <li key={index}>{step}</li>
                    ))}
                </ol>
            ) : (
                <p>No confirmed steps to show</p>
            )}
            {skipped.map((note) => (
                <p className="field-help" key={note}>
                    {note}
                </p>
            ))}
            <p className="field-help">Long greetings may leave room for only a reminder or no checklist</p>
        </div>
    )
}

function OnboardingStepsField({
    value,
    onChange,
    disabled,
    channels,
    picks,
    checklist,
}: {
    checklist: ConfigSectionProps<"onboarding">["checklist"]
    value: string
    onChange: (next: string) => void
    disabled: boolean
    channels: ReturnType<typeof publicationChannels>
    picks: { loading?: boolean | undefined; allowManual?: boolean | undefined; catalog?: boolean | undefined }
}) {
    const rows = JSON.parse(value) as Row[]
    const nextIdRef = useRef(0)
    const keysRef = useRef<string[]>([])
    const mint = () => `step-${++nextIdRef.current}`
    while (keysRef.current.length < rows.length) keysRef.current.push(mint())
    if (keysRef.current.length > rows.length) keysRef.current = keysRef.current.slice(0, rows.length)
    const change = (next: Row[]) => onChange(JSON.stringify(next))
    const patch = (index: number, patchValue: Partial<Row>) =>
        change(rows.map((row, i) => (i === index ? { ...row, ...patchValue } : row)))
    const changeType = (index: number, nextType: Row["type"]) => {
        if (nextType === "rules") {
            patch(index, { type: nextType, name: "", channelId: "", text: "" })
        } else if (nextType === "link") {
            patch(index, { type: nextType, name: "" })
        } else {
            patch(index, { type: nextType, channelId: "", text: "" })
        }
    }
    return (
        <fieldset className="mapping-row">
            <legend>Steps</legend>
            {rows.map((row, index) => (
                <div className="list-row" key={keysRef.current[index]}>
                    <ChoiceField
                        label={`Step ${index + 1}`}
                        value={row.type}
                        onChange={(nextType) => changeType(index, nextType as Row["type"])}
                        disabled={disabled}
                        options={kinds}
                    />
                    {(row.type === "panel" || row.type === "menu") && (
                        <label>
                            {row.type === "panel" ? "Panel name" : "Menu name"}
                            <input
                                required
                                maxLength={32}
                                value={row.name}
                                disabled={disabled}
                                onChange={(event) => patch(index, { name: event.target.value })}
                            />
                        </label>
                    )}
                    {row.type === "link" && (
                        <>
                            <SearchPicker
                                {...picks}
                                label={`Step ${index + 1} channel`}
                                options={channels}
                                value={row.channelId ? [row.channelId] : []}
                                disabled={disabled}
                                onChange={(ids) => patch(index, { channelId: ids[0] ?? "" })}
                            />
                            <label>
                                Line
                                <input
                                    required
                                    maxLength={ONBOARDING_TEXT}
                                    value={row.text}
                                    disabled={disabled}
                                    onChange={(event) => patch(index, { text: event.target.value })}
                                />
                            </label>
                        </>
                    )}
                    <button
                        type="button"
                        className="secondary"
                        disabled={disabled}
                        onClick={() => {
                            keysRef.current = keysRef.current.filter((_, i) => i !== index)
                            change(rows.filter((_, i) => i !== index))
                        }}
                    >
                        Remove step {index + 1}
                    </button>
                </div>
            ))}
            {!rows.length && <p className="muted">No steps yet</p>}
            <button
                type="button"
                className="secondary"
                disabled={disabled || rows.length >= ONBOARDING_STEPS}
                onClick={() => {
                    keysRef.current = [...keysRef.current, mint()]
                    change([...rows, { type: "rules", name: "", channelId: "", text: "" }])
                }}
            >
                Add step
            </button>
            <p className="field-help">
                A link step is guidance that never needs finishing. A panel, menu or rules step that is not published or
                turned off is left out until it is
            </p>
            <ChecklistPreview rows={rows} checklist={checklist} channels={channels} />
        </fieldset>
    )
}

export function OnboardingSettings(props: ConfigSectionProps<"onboarding">) {
    const { data, configRevision: revision, jobs } = props.remote,
        { settings } = data,
        common = { queue: props.queue, connected: props.connected, jobs }
    const channels = publicationChannels(props.catalog),
        roles = selectableRoles(props.catalog),
        picks = { loading: props.catalogLoading, allowManual: props.catalogError, catalog: true }
    return (
        <div className="role-section">
            <section className="panel" aria-labelledby="onboarding-summary">
                <h2 id="onboarding-summary">Newcomer checklist</h2>
                <p className="muted">
                    New members see these steps in their greeting and can check progress with{" "}
                    <code>{props.prefix ?? "!"}onboarding</code>. Finishing all steps can award a completion role
                </p>
                {props.checklist?.error && <p role="status">Some delivery or step checks are unavailable</p>}
                <p>{`Members who finished it in the last 7 days: ${data.completions}`}</p>
            </section>
            <ConfigForm<"onboarding">
                {...common}
                title="Checklist"
                description="Turning it on does not message existing members"
                snapshot={{ revision, values: { enabled: settings.enabled } }}
                operation={(values) => ({ type: "module", enabled: Boolean(values.enabled) })}
                fields={(values, edit, disabled) => (
                    <label>
                        <input
                            type="checkbox"
                            checked={Boolean(values.enabled)}
                            disabled={disabled}
                            onChange={(event) => edit("enabled", event.target.checked)}
                        />
                        Newcomer checklist enabled
                    </label>
                )}
            />
            <ConfigForm<"onboarding">
                {...common}
                title="Delivery"
                description="The greeting route that carries the checklist. Configure that route in Greetings"
                snapshot={{ revision, values: { delivery: settings.delivery } }}
                operation={(values) => ({ type: "delivery", delivery: values.delivery === "dm" ? "dm" : "welcome" })}
                fields={(values, edit, disabled) => {
                    const route = values.delivery === "dm" ? "dm" : "welcome"
                    const current = props.checklist?.routes?.[route]
                    const destination = route === "welcome" ? "channel welcome" : "DM welcome"
                    return (
                        <>
                            <ChoiceField
                                label="Send the checklist with"
                                value={String(values.delivery)}
                                onChange={(value) => edit("delivery", value)}
                                disabled={disabled}
                                options={[
                                    { value: "welcome", label: "The channel welcome" },
                                    { value: "dm", label: "The DM greeting" },
                                ]}
                            />
                            {current && (
                                <p role="status">
                                    {!current.templateName ||
                                    !current.templateRevision ||
                                    (route === "welcome" && !current.channelId)
                                        ? "Set up the " + destination + " first"
                                        : !current.enabled
                                          ? "Turn on the " + destination + " before delivery"
                                          : "Greeting enabled" +
                                            (current.channelId
                                                ? " in #" +
                                                  (channels.find((channel) => channel.id === current.channelId)?.name ??
                                                      current.channelId)
                                                : "")}
                                </p>
                            )}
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
                                    Open {destination}
                                </button>
                            )}
                        </>
                    )
                }}
            />
            <ConfigForm<"onboarding">
                {...common}
                title="Steps"
                description={`Up to ${ONBOARDING_STEPS} steps, in order. Panel and menu steps name an existing reaction panel or role picker menu`}
                snapshot={{ revision, values: { steps: JSON.stringify(settings.steps.map(toRow)) } }}
                operation={(values) => ({ type: "steps", steps: stepsValue(values.steps) })}
                fields={(values, edit, disabled) => (
                    <OnboardingStepsField
                        value={String(values.steps)}
                        onChange={(next) => edit("steps", next)}
                        disabled={disabled}
                        channels={channels}
                        picks={picks}
                        checklist={props.checklist}
                    />
                )}
            />
            <ConfigForm<"onboarding">
                {...common}
                title="Completion role"
                description="Given once to a member who finishes every step, through the same checks as other role features. Changing it later does not take the old role away"
                snapshot={{
                    revision,
                    values: { roleId: JSON.stringify(settings.completionRoleId ? [settings.completionRoleId] : []) },
                }}
                operation={(values) => ({
                    type: "role",
                    roleId: idsValue(values.roleId, 1, "completion role")[0] ?? null,
                })}
                fields={(values, edit, disabled) => (
                    <SearchPicker
                        {...picks}
                        label="Completion role"
                        options={roles}
                        value={JSON.parse(String(values.roleId)) as string[]}
                        disabled={disabled}
                        onChange={(next) => edit("roleId", JSON.stringify(next))}
                    />
                )}
            />
        </div>
    )
}
