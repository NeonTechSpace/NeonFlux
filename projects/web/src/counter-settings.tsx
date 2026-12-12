import type { DashboardCatalog } from "@neonflux/backend/dashboard-contracts"
import {
    COUNTER_LIMIT,
    COUNTER_NAME_MAX,
    COUNTER_PLACEHOLDER,
    counterCountProblemText,
    counterTemplate,
    isCounterTemplate,
    renderCounter,
    type Counter,
    type CounterKind,
} from "@neonflux/contracts/counters"
import { selectableRoles } from "./catalog-options"
import { ConfigForm, rowCard, savedRows } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { ChoiceField } from "./configuration-fields"
import { FluxerChannelGlyph } from "./fluxer-glyphs"
import type { FluxerChannelGlyphKind } from "./fluxer-glyphs"
import { SearchPicker } from "./search-picker"
import { DisclosureCollapse } from "./neonflux-art"
import { FormInputError } from "./settings-form"
import type { FormValues } from "./settings-form"

type CatalogChannel = DashboardCatalog["channels"][number]

const SAMPLE_MEMBER_COUNT = 1248
const SAMPLE_ROLE_COUNT = 42

// Voice, stage, text and announcement channels and categories
const counterChannels = (catalog?: DashboardCatalog) =>
    catalog?.channels.filter((channel) => [0, 2, 4, 5, 13].includes(channel.type)) ?? []

/** Maps a Fluxer catalog channel type to its sidebar glyph kind */
export function counterChannelGlyphKind(type?: number): FluxerChannelGlyphKind {
    switch (type) {
        case 0:
            return "text"
        case 2:
            return "voice"
        case 4:
            return "category"
        case 5:
            return "announcement"
        case 13:
            return "stage"
        default:
            return "voice"
    }
}

function channelTypeLabel(type?: number): string {
    switch (type) {
        case 0:
            return "Text"
        case 2:
            return "Voice"
        case 4:
            return "Category"
        case 5:
            return "Announcement"
        case 13:
            return "Stage"
        default:
            return "Channel"
    }
}

function templateValue(values: FormValues) {
    const value = counterTemplate(String(values.template ?? ""))
    if (!isCounterTemplate(value))
        throw new FormInputError(`Write the name with {count} in it, in at most ${COUNTER_NAME_MAX} characters`)
    return value
}

const problems = {
    channel: "Off: Its channel is gone. Remove this counter and add one for another channel",
    permission:
        "Off: NeonFlux cannot rename its channel. Give NeonFlux View channel and Manage channels there, then save the name below to turn it back on",
}

function CounterSidebarPreview({
    template,
    channel,
    categoryName,
    kind,
    roleName,
}: {
    template: string
    channel?: CatalogChannel | undefined
    categoryName?: string | undefined
    kind: CounterKind
    roleName?: string | undefined
}) {
    const sampleCount = kind === "role" ? SAMPLE_ROLE_COUNT : SAMPLE_MEMBER_COUNT
    const normalized = counterTemplate(template)
    const hasInput = normalized.length > 0
    const hasPlaceholder = normalized.includes(COUNTER_PLACEHOLDER)
    const fallbackName = kind === "role" ? `${roleName || "Role"}: ${sampleCount}` : `Members: ${sampleCount}`
    const renderedName = hasInput ? renderCounter(normalized, sampleCount) : fallbackName
    const glyphKind = counterChannelGlyphKind(channel?.type)
    const typeLabel = channelTypeLabel(channel?.type)
    const isCategory = channel?.type === 4

    return (
        <div className="fx-sidebar-snippet">
            <div className="fx-sidebar-snippet-head">
                <span className="fx-sidebar-snippet-caption">Fluxer sidebar preview</span>
                {hasInput && !hasPlaceholder ? (
                    <span className="fx-sidebar-chip fx-sidebar-chip--warn">Add {COUNTER_PLACEHOLDER}</span>
                ) : (
                    <span className="fx-sidebar-chip">
                        {typeLabel} · Example count {sampleCount}
                    </span>
                )}
            </div>
            {channel && (
                <p className="field-help">
                    Current name <strong>{channel.name}</strong> → Example after saving
                </p>
            )}
            <div className="fx-sidebar-frame">
                {isCategory ? (
                    <div className="fx-sidebar-category fx-sidebar-category--active">
                        <FluxerChannelGlyph kind="category" size={13} className="fx-sidebar-glyph" />
                        <span
                            className={`fx-sidebar-category-name${hasInput ? "" : " fx-sidebar-channel--placeholder"}`}
                        >
                            {renderedName}
                        </span>
                        <span className="fx-sidebar-badge">{typeLabel}</span>
                    </div>
                ) : (
                    <>
                        {categoryName && (
                            <div className="fx-sidebar-category">
                                <FluxerChannelGlyph kind="category" size={12} className="fx-sidebar-cat-glyph" />
                                <span className="fx-sidebar-category-name">{categoryName}</span>
                            </div>
                        )}
                        <div
                            className={`fx-sidebar-channel fx-sidebar-channel--active${categoryName ? " fx-sidebar-channel--nested" : ""}`}
                        >
                            <FluxerChannelGlyph kind={glyphKind} size={16} className="fx-sidebar-glyph" />
                            <span
                                className={`fx-sidebar-channel-name${hasInput ? "" : " fx-sidebar-channel--placeholder"}`}
                            >
                                {renderedName}
                            </span>
                            <span className="fx-sidebar-badge">{typeLabel}</span>
                        </div>
                    </>
                )}
            </div>
            <p className="field-help">
                Checked every 10 minutes while enabled. The channel is renamed only when the name changes
            </p>
        </div>
    )
}

export function CounterSettings(props: ConfigSectionProps<"counters">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs }
    const channelOf = (id: string) => props.catalog?.channels.find((channel) => channel.id === id)
    const categoryNameOf = (channel?: CatalogChannel) =>
        channel?.parentId
            ? props.catalog?.channels.find((item) => item.id === channel.parentId && item.type === 4)?.name
            : undefined
    const channelName = (id: string) => channelOf(id)?.name ?? `Channel ${id}`
    const roleName = (id: string) => props.catalog?.roles.find((role) => role.id === id)?.name ?? `Role ${id}`
    const counted = (row: Counter) => (row.roleId ? `Members of ${roleName(row.roleId)}` : "Server members")
    const saved = savedRows(data.counters, props.removedDefinitions, (row) => `counter:${row.channelId}`)
    const help = (
        <p className="field-help">Use {"{count}"} for the number. NeonFlux needs View channel and Manage channels</p>
    )
    return (
        <div className="role-section">
            <ConfigForm<"counters">
                {...common}
                title="Counter channels"
                description={`Keep up to ${COUNTER_LIMIT} channels named with a live count`}
                snapshot={{ revision, values: { enabled: data.enabled } }}
                submitLabel="Save counters"
                operation={(values) => ({ type: "module", enabled: Boolean(values.enabled) })}
                fields={(values, edit, disabled) => (
                    <label>
                        <input
                            type="checkbox"
                            checked={Boolean(values.enabled)}
                            disabled={disabled}
                            onChange={(event) => edit("enabled", event.target.checked)}
                        />
                        Counters on
                    </label>
                )}
            />
            {data.counters.map((row) => {
                const { card } = rowCard(common, props.removedDefinitions, `counter:${row.channelId}`)
                const channel = channelOf(row.channelId)
                const parentCategory = categoryNameOf(channel)
                const countedRole = row.roleId ? roleName(row.roleId) : undefined
                return (
                    <details key={row.channelId}>
                        <summary>
                            {channelName(row.channelId)}: {counted(row)}, {row.enabled ? "On" : "Off"}
                        </summary>
                        <div className="role-section">
                            {row.problem && (
                                <section className="panel" aria-label={`Status of ${channelName(row.channelId)}`}>
                                    <p>{problems[row.problem]}</p>
                                </section>
                            )}
                            {row.enabled && row.countProblem && (
                                <section className="panel" aria-label={`Status of ${channelName(row.channelId)}`}>
                                    <p>
                                        Its count cannot be read, so the channel keeps its name.{" "}
                                        {counterCountProblemText(row.countProblem)}
                                    </p>
                                </section>
                            )}
                            <ConfigForm<"counters">
                                {...card}
                                draftKey={`counter:${row.channelId}`}
                                title={`Name of ${channelName(row.channelId)}`}
                                description="Saving changes the name and turns the counter back on if NeonFlux turned it off"
                                submitLabel="Save name"
                                submitUnchanged={!row.enabled}
                                snapshot={{ revision, values: { template: row.template } }}
                                operation={(values) => ({
                                    type: "set",
                                    channelId: row.channelId,
                                    template: templateValue(values),
                                })}
                                fields={(values, edit, disabled) => (
                                    <>
                                        <label>
                                            Channel name
                                            <input
                                                value={String(values.template)}
                                                maxLength={200}
                                                disabled={disabled}
                                                onChange={(event) => edit("template", event.target.value)}
                                            />
                                        </label>
                                        <CounterSidebarPreview
                                            template={String(values.template ?? "")}
                                            channel={channel}
                                            categoryName={parentCategory}
                                            kind={row.kind}
                                            roleName={countedRole}
                                        />
                                        {help}
                                    </>
                                )}
                            />
                            <ConfigForm<"counters">
                                {...card}
                                draftKey={`counter-remove:${row.channelId}`}
                                title={`Stop renaming ${channelName(row.channelId)}`}
                                description="The channel keeps the name it has"
                                submitLabel="Remove counter"
                                submitUnchanged
                                snapshot={{ revision, values: {}, context: { template: row.template } }}
                                operation={() => ({ type: "remove", channelId: row.channelId })}
                                fields={() => null}
                            />
                        </div>
                    </details>
                )
            })}
            {saved.length < COUNTER_LIMIT ? (
                <ConfigForm<"counters">
                    {...common}
                    title="Add a counter"
                    description="Choose what it counts and which channel it renames"
                    submitLabel="Add counter"
                    snapshot={{ revision, values: { kind: "members", roleId: "", channelId: "", template: "" } }}
                    operation={(values) => {
                        if (typeof values.channelId !== "string" || !values.channelId)
                            throw new FormInputError("Choose a channel for the counter")
                        if (values.kind === "role" && !values.roleId)
                            throw new FormInputError("Choose the role to count")
                        return {
                            type: "add",
                            channelId: values.channelId,
                            kind: values.kind === "role" ? "role" : "members",
                            ...(values.kind === "role" ? { roleId: String(values.roleId) } : {}),
                            template: templateValue(values),
                        }
                    }}
                    fields={(values, edit, disabled) => {
                        const selectedChannel =
                            typeof values.channelId === "string" && values.channelId
                                ? channelOf(values.channelId)
                                : undefined
                        const selectedKind: CounterKind = values.kind === "role" ? "role" : "members"
                        const selectedRole =
                            selectedKind === "role" && typeof values.roleId === "string" && values.roleId
                                ? props.catalog?.roles.find((role) => role.id === values.roleId)?.name
                                : undefined
                        return (
                            <>
                                <ChoiceField
                                    label="Count"
                                    value={String(values.kind)}
                                    disabled={disabled}
                                    onChange={(value) => edit("kind", value)}
                                    options={[
                                        { value: "members", label: "Server members" },
                                        { value: "role", label: "Members of a role" },
                                    ]}
                                />
                                <DisclosureCollapse open={values.kind === "role"}>
                                    <SearchPicker
                                        catalog
                                        label="Counted role"
                                        options={selectableRoles(props.catalog)}
                                        loading={props.catalogLoading}
                                        allowManual={props.catalogError}
                                        value={values.roleId ? [String(values.roleId)] : []}
                                        disabled={disabled}
                                        onChange={(ids) => edit("roleId", ids[0] ?? "")}
                                    />
                                </DisclosureCollapse>
                                <SearchPicker
                                    catalog
                                    label="Channel to rename"
                                    options={counterChannels(props.catalog)}
                                    loading={props.catalogLoading}
                                    allowManual={props.catalogError}
                                    value={values.channelId ? [String(values.channelId)] : []}
                                    disabled={disabled}
                                    onChange={(ids) => edit("channelId", ids[0] ?? "")}
                                />
                                <label>
                                    Channel name
                                    <input
                                        value={String(values.template)}
                                        maxLength={200}
                                        disabled={disabled}
                                        onChange={(event) => edit("template", event.target.value)}
                                    />
                                </label>
                                <CounterSidebarPreview
                                    template={String(values.template ?? "")}
                                    channel={selectedChannel}
                                    categoryName={categoryNameOf(selectedChannel)}
                                    kind={selectedKind}
                                    roleName={selectedRole}
                                />
                                {help}
                            </>
                        )
                    }}
                />
            ) : (
                <section className="panel">
                    <h2>Add a counter</h2>
                    <p className="muted">
                        This server has the maximum of {COUNTER_LIMIT} counters. Remove one to add another
                    </p>
                </section>
            )}
        </div>
    )
}
