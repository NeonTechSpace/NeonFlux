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
import { Item, Items } from "./page-parts"
import { Adder, channelName, Choices, Gone, Mark, PowerForm, roleName, snapshotOf, Split } from "./form-parts"
import { FluxerChannelGlyph } from "./fluxer-glyphs"
import type { FluxerChannelGlyphKind } from "./fluxer-glyphs"
import { SearchPicker } from "./search-picker"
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

function templateValue(values: FormValues) {
    const value = counterTemplate(String(values.template ?? ""))
    if (!isCounterTemplate(value))
        throw new FormInputError(`Write the name with {count} in it, in at most ${COUNTER_NAME_MAX} characters`)
    return value
}

const problems = {
    channel: "Its channel is gone. Remove this counter and add one for another channel",
    permission:
        "NeonFlux cannot rename its channel. Give NeonFlux View channel and Manage channels there, then save to turn it back on",
    role: "The role it counts was deleted. Remove this counter and add one for another role",
}
const nameLabel = "Channel name"
const usualName = (kind: CounterKind, role?: string) =>
    `${kind === "role" ? role || "Role" : "Members"}: ${COUNTER_PLACEHOLDER}`

/** The channel list with the counter in it, under its category and with a made-up number */
function CounterPreview({
    template,
    channel,
    category,
    kind,
}: {
    template: string
    channel?: CatalogChannel | undefined
    category?: string | undefined
    kind: CounterKind
}) {
    const count = kind === "role" ? SAMPLE_ROLE_COUNT : SAMPLE_MEMBER_COUNT,
        name = counterTemplate(template),
        shown = name ? renderCounter(name, count) : "Name the channel",
        glyph = counterChannelGlyphKind(channel?.type)
    return (
        <div className="fx-sidebar-frame play-sidebar-preview" role="img" aria-label={`Channel list with ${shown}`}>
            {glyph === "category" ? (
                <div className="fx-sidebar-category fx-sidebar-category--active">
                    <FluxerChannelGlyph kind="category" size={14} className="fx-sidebar-glyph" />
                    <span className="fx-sidebar-category-name">{shown}</span>
                </div>
            ) : (
                <>
                    {category && (
                        <div className="fx-sidebar-category">
                            <FluxerChannelGlyph kind="category" size={14} className="fx-sidebar-cat-glyph" />
                            <span className="fx-sidebar-category-name">{category}</span>
                        </div>
                    )}
                    <div className="fx-sidebar-channel fx-sidebar-channel--active">
                        <FluxerChannelGlyph kind={glyph} size={18} className="fx-sidebar-glyph" />
                        <span className={`fx-sidebar-channel-name${name ? "" : " fx-sidebar-channel--placeholder"}`}>
                            {shown}
                        </span>
                    </div>
                </>
            )}
            {name && !name.includes(COUNTER_PLACEHOLDER) && <p>Add {COUNTER_PLACEHOLDER} where the number belongs</p>}
        </div>
    )
}

export function CounterSettings(props: ConfigSectionProps<"counters">) {
    const { data, jobs } = props.remote,
        snapshot = snapshotOf(props.remote),
        common = { queue: props.queue, connected: props.connected, jobs }
    const channelOf = (id: string) => props.catalog?.channels.find((channel) => channel.id === id)
    const categoryNameOf = (channel?: CatalogChannel) =>
        channel?.parentId
            ? props.catalog?.channels.find((item) => item.id === channel.parentId && item.type === 4)?.name
            : undefined
    const counted = (row: Counter) =>
        row.roleId ? `Counts members with ${roleName(props.catalog, row.roleId)}` : undefined
    const saved = savedRows(data.counters, props.removedDefinitions, (row) => `counter:${row.channelId}`)
    const nameField = (value: string, edit: (key: string, value: string) => void, disabled: boolean) => (
        <label>
            {nameLabel}
            <input
                value={value}
                maxLength={200}
                disabled={disabled}
                onChange={(event) => edit("template", event.target.value)}
            />
        </label>
    )
    return (
        <div className="role-section">
            <PowerForm<"counters">
                section={props}
                title="Counters"
                on={data.enabled}
                operation={(enabled) => ({ type: "module", enabled })}
            />
            {data.counters.length > 0 && (
                <Items label="Counters">
                    {data.counters.map((row) => {
                        const key = `counter:${row.channelId}`,
                            { missing, card } = rowCard(common, props.removedDefinitions, key),
                            channel = channelOf(row.channelId),
                            name = channelName(props.catalog, row.channelId)
                        return (
                            <Item
                                key={row.channelId}
                                row={key}
                                name={
                                    <span className="play-named-channel">
                                        <FluxerChannelGlyph kind={counterChannelGlyphKind(channel?.type)} size={20} />
                                        {name}
                                    </span>
                                }
                                about={counted(row)}
                                {...(row.problem || (row.enabled && row.countProblem)
                                    ? { mark: <Mark tone="setup">{row.problem ? "Stopped" : "Needs a look"}</Mark> }
                                    : { state: data.enabled && row.enabled ? ("on" as const) : ("off" as const) })}
                            >
                                {() => (
                                    <>
                                        <Gone missing={missing} />
                                        {row.problem && <p className="notice">{problems[row.problem]}</p>}
                                        {row.enabled && row.countProblem && (
                                            <p className="notice">
                                                Its count cannot be read, so the channel keeps its name.{" "}
                                                {counterCountProblemText(row.countProblem)}
                                            </p>
                                        )}
                                        <ConfigForm<"counters">
                                            {...card}
                                            embedded
                                            draftKey={key}
                                            title={`Name of ${name}`}
                                            description=""
                                            submitLabel={row.enabled ? "Save changes" : "Save and turn on"}
                                            submitUnchanged={!row.enabled}
                                            fieldLabels={{ template: nameLabel }}
                                            snapshot={{ ...snapshot, values: { template: row.template } }}
                                            operation={(values) => ({
                                                type: "set",
                                                channelId: row.channelId,
                                                template: templateValue(values),
                                            })}
                                            fields={(values, edit, disabled) => (
                                                <Split
                                                    preview={
                                                        <CounterPreview
                                                            template={String(values.template ?? "")}
                                                            channel={channel}
                                                            category={categoryNameOf(channel)}
                                                            kind={row.kind}
                                                        />
                                                    }
                                                >
                                                    {nameField(String(values.template), edit, disabled)}
                                                </Split>
                                            )}
                                        />
                                        <div className="play-acts">
                                            <ConfigForm<"counters">
                                                {...card}
                                                embedded
                                                draftKey={`counter-remove:${row.channelId}`}
                                                title={`Stop renaming ${name}`}
                                                description=""
                                                submitLabel="Remove counter"
                                                submitUnchanged
                                                snapshot={{
                                                    ...snapshot,
                                                    values: {},
                                                    context: { template: row.template },
                                                }}
                                                operation={() => ({ type: "remove", channelId: row.channelId })}
                                                fields={() => null}
                                            />
                                        </div>
                                    </>
                                )}
                            </Item>
                        )
                    })}
                </Items>
            )}
            {saved.length < COUNTER_LIMIT ? (
                <Adder label="New counter" open={!data.counters.length} draftKey="Add a counter" made={saved.length}>
                    <ConfigForm<"counters">
                        {...common}
                        embedded
                        title="Add a counter"
                        description=""
                        submitLabel="Create counter"
                        fieldLabels={{
                            kind: "Count",
                            roleId: "Role",
                            channelId: "Channel to rename",
                            template: nameLabel,
                        }}
                        snapshot={{
                            ...snapshot,
                            values: { kind: "members", roleId: "", channelId: "", template: usualName("members") },
                        }}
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
                            const channel = values.channelId ? channelOf(String(values.channelId)) : undefined,
                                kind: CounterKind = values.kind === "role" ? "role" : "members",
                                role = values.roleId ? roleName(props.catalog, String(values.roleId)) : undefined
                            /** The suggested name follows the choice until someone writes their own */
                            const suggest = (nextKind: CounterKind, nextRole?: string) => {
                                if (values.template === usualName(kind, role))
                                    edit("template", usualName(nextKind, nextRole))
                            }
                            return (
                                <Split
                                    preview={
                                        <CounterPreview
                                            template={String(values.template ?? "")}
                                            channel={channel}
                                            category={categoryNameOf(channel)}
                                            kind={kind}
                                        />
                                    }
                                >
                                    <Choices
                                        label="Count"
                                        value={kind}
                                        disabled={disabled}
                                        onChange={(value) => {
                                            suggest(value as CounterKind, role)
                                            edit("kind", value)
                                        }}
                                        options={[
                                            { value: "members", label: "Every member" },
                                            { value: "role", label: "Members with a role" },
                                        ]}
                                    />
                                    {kind === "role" && (
                                        <SearchPicker
                                            catalog
                                            label="Role"
                                            options={selectableRoles(props.catalog)}
                                            loading={props.catalogLoading}
                                            allowManual={props.catalogError}
                                            value={values.roleId ? [String(values.roleId)] : []}
                                            disabled={disabled}
                                            onChange={(ids) => {
                                                suggest(kind, ids[0] ? roleName(props.catalog, ids[0]) : undefined)
                                                edit("roleId", ids[0] ?? "")
                                            }}
                                        />
                                    )}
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
                                    {nameField(String(values.template), edit, disabled)}
                                </Split>
                            )
                        }}
                    />
                </Adder>
            ) : (
                <p className="notice">A server can have {COUNTER_LIMIT} counters. Remove one to add another</p>
            )}
        </div>
    )
}
