import { useRef } from "react"
import {
    METADATA_CHANNEL_LIMIT,
    auditActionCategory,
    metadataAuditActions,
    metadataEventLabel,
    metadataGroupCategories,
} from "@neonflux/contracts/metadata-logs"
import type {
    MetadataLogsBatchRouteInput,
    MetadataLogsCategory,
    MetadataLogsEventSelector,
    MetadataLogsGroupCategory,
    MetadataLogsPreset,
    MetadataLogsSettings,
} from "@neonflux/contracts/metadata-logs"
import type {
    DashboardCatalog,
    DashboardMetadataOperation,
    DashboardMetadataQueueResult,
    DashboardMetadataSnapshot,
} from "@neonflux/backend/dashboard-contracts"
import { dashboardApi } from "./dashboard-api"
import type { SectionProps } from "./dashboard-sections"
import { useLiveQuery } from "./live-query"
import { JobStatus } from "./job-status"
import { FormInputError } from "./settings-form"
import type { FormValues } from "./settings-form"
import { QueuedForm } from "./configuration-form"
import { idValue, idsValue } from "./configuration-values"
import { SearchPicker } from "./search-picker"
import { ChoiceField } from "./configuration-fields"
import { DisclosureCollapse } from "./neonflux-art"
import { SectionSkeleton } from "./section-skeleton"
import { messageChannels, publicationChannels } from "./catalog-options"

type LogSettingsQueue = (
    operation: DashboardMetadataOperation,
    expectedConfigRevision: number,
    requestId: string,
    expectedBase?: Record<string, unknown>,
    expectedFieldRevs?: Record<string, number>,
) => Promise<DashboardMetadataQueueResult>
export interface LogSettingsProps {
    openSection?: SectionProps["openSection"] | undefined
    remote: DashboardMetadataSnapshot
    queue: LogSettingsQueue
    connected: boolean
    fresh?: boolean | undefined
    catalog?: DashboardCatalog | undefined
    catalogLoading?: boolean | undefined
    catalogError?: boolean | undefined
    defaultOwnerId?: string | undefined
}

interface GroupMeta {
    title: string
    tier: "staff" | "activity"
    summary: string
    colors: string[]
    optIn?: boolean
}

const groups: Record<MetadataLogsGroupCategory, GroupMeta> = {
    settings: {
        title: "Bot Config",
        tier: "staff",
        summary: "Setting changes, presets, and backup restores",
        colors: ["#fbbf24", "#f59e0b", "#d97706", "#b45309"],
    },
    moderation: {
        title: "Moderation",
        tier: "staff",
        summary: "Moderation cases, appeals, kicks, bans and unbans",
        colors: ["#f87171", "#ef4444", "#dc2626", "#b91c1c"],
    },
    security: {
        title: "Security",
        tier: "staff",
        summary: "Invites, unexpected bots or webhooks, privilege grants, lockdowns and anti-nuke",
        colors: ["#f472b6", "#ec4899", "#db2777", "#be185d"],
    },
    operations: {
        title: "Bot Health",
        tier: "staff",
        summary: "Bot connection and delivery issues (at most one per minute)",
        colors: ["#fb7f6b", "#f25d50", "#dc443c", "#b92f2d"],
    },
    messages: {
        title: "Messages",
        tier: "activity",
        summary: "Message edits, deletions, bulk deletes and webhook messages",
        colors: ["#22d3ee", "#06b6d4", "#0891b2", "#0e7490"],
    },
    membership: {
        title: "Members",
        tier: "activity",
        summary: "Joins, departures, nickname and role changes, prunes and bot additions",
        colors: ["#4ade80", "#22c55e", "#16a34a", "#15803d"],
    },
    resources: {
        title: "Server",
        tier: "activity",
        summary: "Channel, role, thread, stage, emoji, sticker and server configuration changes",
        colors: ["#60a5fa", "#3b82f6", "#2563eb", "#1d4ed8"],
    },
    voice: {
        title: "Voice",
        tier: "activity",
        summary: "Opt-in voice joins, leaves, channel moves and server mute or deafen changes",
        colors: ["#34d399", "#10b981", "#059669", "#047857"],
        optIn: true,
    },
}

const staffCategories: readonly MetadataLogsGroupCategory[] = ["settings", "moderation", "security", "operations"]
const activityCategories: readonly MetadataLogsGroupCategory[] = ["messages", "membership", "resources", "voice"]
const defaultPresetCategories: readonly MetadataLogsGroupCategory[] = [
    "settings",
    "moderation",
    "security",
    "operations",
    "messages",
    "membership",
    "resources",
]

const auditActionEvents = Object.fromEntries(
    metadataAuditActions.map((action) => [`audit-entry:${action}`, { category: auditActionCategory(action) }]),
) as Record<`audit-entry:${(typeof metadataAuditActions)[number]}`, { category: MetadataLogsGroupCategory }>

const events = {
    "settings-change": { category: "settings" },
    "mod-case": { category: "moderation" },
    "mod-appeal": { category: "moderation" },
    "invite-create": { category: "security" },
    "invite-delete": { category: "security" },
    "invite-used": { category: "security" },
    "bot-join": { category: "security" },
    "webhook-change": { category: "security" },
    "privilege-change": { category: "security" },
    impersonation: { category: "security" },
    "alert-action": { category: "security" },
    "lockdown-change": { category: "security" },
    "anti-nuke-incident": { category: "security" },
    "jail-change": { category: "security" },
    "bot-rights": { category: "security" },
    "backend-failure": { category: "operations" },
    "admission-failure": { category: "operations" },
    "delivery-failure": { category: "operations" },
    "gateway-discontinuity": { category: "operations" },
    "message-update": { category: "messages" },
    "message-delete": { category: "messages" },
    "message-bulk-delete": { category: "messages" },
    "webhook-message-create": { category: "messages" },
    "webhook-message-update": { category: "messages" },
    "webhook-message-delete": { category: "messages" },
    "member-add": { category: "membership" },
    "member-update": { category: "membership" },
    "member-remove": { category: "membership" },
    "role-create": { category: "resources" },
    "role-update": { category: "resources" },
    "role-delete": { category: "resources" },
    "channel-create": { category: "resources" },
    "channel-update": { category: "resources" },
    "channel-delete": { category: "resources" },
    "thread-create": { category: "resources" },
    "thread-update": { category: "resources" },
    "thread-delete": { category: "resources" },
    "stage-create": { category: "resources" },
    "stage-update": { category: "resources" },
    "stage-delete": { category: "resources" },
    "server-update": { category: "resources" },
    "audit-entry": { category: "resources" },
    "voice-join": { category: "voice" },
    "voice-leave": { category: "voice" },
    "voice-move": { category: "voice" },
    "voice-state": { category: "voice" },
    ...auditActionEvents,
} satisfies Record<MetadataLogsEventSelector, { category: MetadataLogsGroupCategory }>

const eventTypes = Object.keys(events) as MetadataLogsEventSelector[]
const LogForm = QueuedForm<DashboardMetadataOperation>

function groupLabel(category: MetadataLogsCategory): string {
    return category === "audit" ? "Audit" : groups[category].title
}

function channelName(channelId: string, catalog?: DashboardCatalog): string {
    return catalog?.channels.find((channel) => channel.id === channelId)?.name ?? `Channel ${channelId}`
}

function routeChannel(settings: MetadataLogsSettings, category: MetadataLogsGroupCategory): string {
    const route = settings.routes.find((item) => item.category === category)
    return route?.enabled && route.channelId ? route.channelId : ""
}

function inferPresetValues(settings: MetadataLogsSettings): FormValues {
    const byCategory = Object.fromEntries(
        metadataGroupCategories.map((category) => [category, routeChannel(settings, category)]),
    ) as Record<MetadataLogsGroupCategory, string>
    const coreChannels = defaultPresetCategories.map((category) => byCategory[category])
    const allCoreSet = coreChannels.every(Boolean)
    const singleChannel = allCoreSet && new Set(coreChannels).size === 1 ? coreChannels[0]! : ""
    const modChannel =
        byCategory.moderation && byCategory.moderation === byCategory.security ? byCategory.moderation : ""
    const configChannel =
        byCategory.settings && byCategory.settings === byCategory.operations ? byCategory.settings : ""
    const serverChannel =
        byCategory.messages &&
        byCategory.messages === byCategory.membership &&
        byCategory.messages === byCategory.resources
            ? byCategory.messages
            : ""
    const hasAnyRoute = metadataGroupCategories.some((category) => Boolean(byCategory[category]))
    const isThreeChannel = Boolean(modChannel && configChannel && serverChannel && !singleChannel)
    const preset: MetadataLogsPreset =
        singleChannel || !hasAnyRoute ? "single" : isThreeChannel ? "three-channel" : "custom"
    return {
        preset,
        singleChannelId: singleChannel || byCategory.settings || byCategory.moderation || "",
        modChannelId: modChannel || byCategory.moderation || byCategory.security || "",
        configChannelId: configChannel || byCategory.settings || byCategory.operations || "",
        serverChannelId: serverChannel || byCategory.messages || byCategory.membership || byCategory.resources || "",
        voiceOptIn: Boolean(byCategory.voice),
        ...Object.fromEntries(metadataGroupCategories.map((category) => [`route:${category}`, byCategory[category]])),
    }
}

function buildBatchRoutes(values: FormValues): {
    preset: MetadataLogsPreset
    routes: MetadataLogsBatchRouteInput[]
} {
    const preset = (values.preset as MetadataLogsPreset) || "custom"
    const voiceOptIn = Boolean(values.voiceOptIn)
    if (preset === "single") {
        const channelId = idValue(values.singleChannelId, "log channel")
        return {
            preset,
            routes: [
                ...defaultPresetCategories.map((category) => ({ category, enabled: true, channelId })),
                voiceOptIn
                    ? { category: "voice" as const, enabled: true, channelId }
                    : { category: "voice" as const, enabled: false },
            ],
        }
    }
    if (preset === "three-channel") {
        const modChannelId = idValue(values.modChannelId, "moderation and security channel")
        const configChannelId = idValue(values.configChannelId, "bot config and health channel")
        const serverChannelId = idValue(values.serverChannelId, "server activity channel")
        return {
            preset,
            routes: [
                { category: "settings", enabled: true, channelId: configChannelId },
                { category: "operations", enabled: true, channelId: configChannelId },
                { category: "moderation", enabled: true, channelId: modChannelId },
                { category: "security", enabled: true, channelId: modChannelId },
                { category: "messages", enabled: true, channelId: serverChannelId },
                { category: "membership", enabled: true, channelId: serverChannelId },
                { category: "resources", enabled: true, channelId: serverChannelId },
                voiceOptIn
                    ? { category: "voice", enabled: true, channelId: serverChannelId }
                    : { category: "voice", enabled: false },
            ],
        }
    }
    const routes: MetadataLogsBatchRouteInput[] = metadataGroupCategories.map((category) => {
        const raw = String(values[`route:${category}`] ?? "").trim()
        if (!raw) return { category, enabled: false }
        return { category, enabled: true, channelId: idValue(raw, `${groups[category].title} channel`) }
    })
    return { preset: "custom", routes }
}

function destination(
    settings: MetadataLogsSettings,
    category: MetadataLogsGroupCategory,
    eventType: MetadataLogsEventSelector | undefined,
    catalog?: DashboardCatalog,
): string {
    const override = eventType ? settings.eventRoutes.find((route) => route.eventType === eventType) : undefined
    const auditDefault = eventType?.startsWith("audit-entry:")
        ? settings.eventRoutes.find((route) => route.eventType === "audit-entry")
        : undefined
    const route = override ?? auditDefault ?? settings.routes.find((route) => route.category === category)
    const source = override
        ? "Event override"
        : auditDefault
          ? metadataEventLabel("audit-entry")
          : `${groups[category].title} group`
    if (!route?.enabled || !route.channelId) return `${source}: Disabled`
    return `${source}: ${channelName(route.channelId, catalog)}${settings.enabled ? "" : " (logging is disabled)"}`
}

function optionalOwnerId(raw: unknown, defaultOwnerId?: string): string | undefined {
    const trimmed = typeof raw === "string" ? raw.trim() : ""
    if (trimmed) return idValue(trimmed, "owner ID")
    return defaultOwnerId ? idValue(defaultOwnerId, "owner ID") : undefined
}

function DestinationFields({
    values,
    edit,
    disabled,
    label,
    props,
}: {
    values: FormValues
    edit: (key: string, value: string | boolean) => void
    disabled: boolean
    label: string
    props: LogSettingsProps
}) {
    return (
        <>
            <SearchPicker
                catalog
                label={`${label} destination`}
                options={publicationChannels(props.catalog)}
                loading={props.catalogLoading}
                allowManual={props.catalogError}
                disabled={disabled}
                value={values.channelId ? [String(values.channelId)] : []}
                onChange={(selected) => edit("channelId", selected[0] ?? "")}
            />
            <label>
                {label} owner ID (optional)
                <input
                    inputMode="numeric"
                    pattern="[1-9][0-9]{0,18}"
                    maxLength={19}
                    placeholder={props.defaultOwnerId || "Server owner (automatic)"}
                    value={String(values.ownerId)}
                    disabled={disabled}
                    onChange={(event) => edit("ownerId", event.target.value)}
                />
            </label>
            <p className="field-help">
                Leave blank to use the server owner, or enter another admin's ID. The bot checks permissions before
                applying
            </p>
        </>
    )
}

function requestName(operation: DashboardMetadataOperation): string {
    if (operation.type === "routes-batch") {
        if (operation.preset === "single") return "1-channel log preset"
        if (operation.preset === "three-channel") return "3-channel log preset"
        return "Log routes"
    }
    if ("eventType" in operation) return metadataEventLabel(operation.eventType)
    if ("category" in operation) return `${groupLabel(operation.category)} group`
    return operation.type === "module"
        ? "Logging enabled"
        : operation.type === "webhook-posts"
          ? "Webhook posts"
          : "Channel filters"
}

export function LogsSection({
    client,
    sessionToken,
    serverId,
    connected,
    catalog,
    catalogLoading,
    catalogError,
    openSection,
}: SectionProps) {
    const {
        data: remote,
        error,
        fresh,
    } = useLiveQuery(client, dashboardApi.metadataSnapshot, { sessionToken, serverId })
    return (
        <>
            {error && (
                <p role="alert" className="notice error">
                    Live logging settings are unavailable. Your draft has been kept. Refresh your sign-in before saving
                </p>
            )}
            {!remote && !error && <SectionSkeleton variant="form" label="Loading logging settings…" />}
            {remote && (
                <LogSettings
                    remote={remote}
                    openSection={openSection}
                    connected={connected && !error}
                    fresh={fresh}
                    catalog={catalog}
                    catalogLoading={catalogLoading}
                    catalogError={catalogError}
                    defaultOwnerId={catalog?.ownerId}
                    queue={(operation, expectedConfigRevision, requestId, expectedBase, expectedFieldRevs) =>
                        client.action(dashboardApi.queueMetadata, {
                            sessionToken,
                            serverId,
                            requestId,
                            expectedConfigRevision,
                            operation,
                            ...(expectedBase ? { expectedBase } : {}),
                            ...(expectedFieldRevs ? { expectedFieldRevs } : {}),
                        })
                    }
                />
            )}
        </>
    )
}

function GroupColorLegend() {
    const shades = ["#bfdbfe", "#93c5fd", "#60a5fa", "#2563eb"]
    return (
        <ul aria-label="Log color legend" className="request-list">
            {["Addition", "Neutral", "Change", "Deletion or failure"].map((label, index) => (
                <li key={label}>
                    <span className="role-swatch-label">
                        <span
                            aria-hidden="true"
                            style={{
                                display: "inline-block",
                                width: 14,
                                height: 14,
                                flexShrink: 0,
                                verticalAlign: "middle",
                                backgroundColor: shades[index],
                                borderRadius: 3,
                                boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 22%)",
                            }}
                        />
                        <span>{label}</span>
                    </span>
                </li>
            ))}
        </ul>
    )
}

export function LogSettings(props: LogSettingsProps) {
    const { settings, jobs } = props.remote
    const { configRevision: revision } = settings
    const moduleRevByConfigRev = useRef(new Map<number, number>())
    moduleRevByConfigRev.current.set(settings.configRevision, settings.revision)
    const moduleRevisionFor = (baseRevision: number) =>
        moduleRevByConfigRev.current.get(baseRevision) ?? settings.revision
    const common = { connected: props.connected, fresh: props.fresh ?? true, jobs, queue: props.queue }
    const picker = {
        options: messageChannels(props.catalog),
        loading: props.catalogLoading,
        allowManual: props.catalogError,
        catalog: true,
    }
    const destinationPicker = {
        options: publicationChannels(props.catalog),
        loading: props.catalogLoading,
        allowManual: props.catalogError,
        catalog: true,
    }
    const routing = useRef<HTMLDivElement>(null)
    const routeValues = inferPresetValues(settings)
    const renderTierGroup = (
        category: MetadataLogsGroupCategory,
        values: FormValues,
        edit: (key: string, value: string | boolean) => void,
        disabled: boolean,
    ) => {
        const group = groups[category]
        const selectedChannel = String(values[`route:${category}`] ?? "")
        return (
            <div key={category} className="role-section" data-preset="custom" data-category={category}>
                <SearchPicker
                    {...destinationPicker}
                    label={`${group.title} destination`}
                    disabled={disabled}
                    value={selectedChannel ? [selectedChannel] : []}
                    onChange={(selected) => edit(`route:${category}`, selected[0] ?? "")}
                />
                <p className="field-help">
                    {group.summary}. Current: {destination(settings, category, undefined, props.catalog)}
                </p>
            </div>
        )
    }

    return (
        <div className="role-section">
            <section className="panel" aria-label="Saved log destinations">
                <h2>Saved destinations · {settings.enabled ? "Logging on" : "Logging off"}</h2>
                <p className="muted">
                    Keep staff logs private. Channel visibility is unavailable here. Event overrides take priority over
                    these routes
                </p>
                <ul className="request-list">
                    {metadataGroupCategories.map((category) => {
                        const id = routeChannel(settings, category)
                        const missing =
                            id &&
                            props.catalog &&
                            !props.catalogLoading &&
                            !props.catalogError &&
                            !destinationPicker.options.some((item) => item.id === id)
                        const channel = !id
                            ? "Off"
                            : missing
                              ? `Check channel ${id} · Not in destination list`
                              : channelName(id, props.catalog)
                        return (
                            <li className="list-action-row" key={category}>
                                <span>
                                    <strong>{groups[category].title}</strong> · {channel}
                                </span>
                                <button
                                    type="button"
                                    className="secondary"
                                    aria-label={`Edit ${groups[category].title} route`}
                                    onClick={() => {
                                        const preset = routing.current?.querySelector("select")
                                        const target = routing.current?.querySelector<HTMLInputElement>(
                                            `[data-preset="${preset?.value}"][data-category~="${category}"] input[role="combobox"]`,
                                        )
                                        if (target && !target.disabled) target.focus()
                                        else preset?.focus()
                                    }}
                                >
                                    Edit
                                </button>
                            </li>
                        )
                    })}
                </ul>
                {settings.eventRoutes.length > 0 && (
                    <details>
                        <summary>Event overrides · {settings.eventRoutes.length}</summary>
                        <ul className="panel-list">
                            {settings.eventRoutes.map((route) => (
                                <li key={route.eventType}>
                                    {metadataEventLabel(route.eventType)} ·{" "}
                                    {route.enabled && route.channelId
                                        ? channelName(route.channelId, props.catalog)
                                        : "Disabled"}
                                </li>
                            ))}
                        </ul>
                    </details>
                )}
                {props.openSection && (
                    <button type="button" className="secondary" onClick={() => props.openSection?.("overview")}>
                        Open permission check in Overview
                    </button>
                )}
            </section>
            <LogForm
                {...common}
                title="Channel logs"
                description="Post server events to staff channels"
                snapshot={{
                    revision,
                    values: { enabled: settings.enabled },
                    ...(props.remote.fieldMeta ? { fieldMeta: props.remote.fieldMeta } : {}),
                }}
                submitLabel="Request logging change"
                operation={(values, meta) => ({
                    type: "module",
                    expectedRevision: moduleRevisionFor(meta.baseRevision),
                    enabled: Boolean(values.enabled),
                })}
                expectedBase={(meta) => ({ enabled: Boolean(meta.baseValues.enabled) })}
                fields={(values, edit, disabled) => (
                    <>
                        <label>
                            <input
                                type="checkbox"
                                checked={Boolean(values.enabled)}
                                disabled={disabled}
                                onChange={(event) => edit("enabled", event.target.checked)}
                            />
                            Logging enabled
                        </label>
                        <p className="field-help">
                            Turning logging off keeps existing records. Changes take effect once the bot confirms them
                        </p>
                    </>
                )}
            />
            <div ref={routing}>
                {" "}
                <LogForm
                    {...common}
                    title="Log routing"
                    description="Pick a preset or choose a channel for each log category"
                    snapshot={{ revision, values: { enabled: settings.enabled, ...routeValues } }}
                    fieldLabels={{ enabled: "Logging enabled" }}
                    submitLabel="Save log routes"
                    operation={(values, meta) => {
                        const { preset, routes } = buildBatchRoutes(values)
                        const anyEnabled = routes.some((route) => route.enabled)
                        if (preset !== "custom" && !anyEnabled)
                            throw new FormInputError("Select at least one destination channel for this preset")
                        return {
                            type: "routes-batch",
                            expectedRevision: meta.baseRevision,
                            ...(preset !== "custom" && !meta.baseValues.enabled ? { enabled: true } : {}),
                            preset,
                            routes,
                            syncModerationLogChannel: true,
                        }
                    }}
                    expectedBase={(meta) => ({
                        enabled: Boolean(meta.baseValues.enabled),
                        ...Object.fromEntries(
                            metadataGroupCategories.map((category) => {
                                const ch = String(meta.baseValues[`route:${category}`] ?? "")
                                return [`route:${category}`, { enabled: Boolean(ch), channelId: ch || null }]
                            }),
                        ),
                    })}
                    fields={(values, edit, disabled) => (
                        <>
                            <ChoiceField
                                label="Routing preset"
                                value={String(values.preset)}
                                disabled={disabled}
                                onChange={(value) => edit("preset", value)}
                                options={[
                                    { value: "single", label: "1-Channel (all standard groups in one channel)" },
                                    {
                                        value: "three-channel",
                                        label: "3-Channel (moderation, bot config and server activity)",
                                    },
                                    { value: "custom", label: "Custom (pick each group)" },
                                ]}
                            />
                            <DisclosureCollapse open={values.preset === "single"}>
                                <div data-preset="single" data-category={metadataGroupCategories.join(" ")}>
                                    <SearchPicker
                                        {...destinationPicker}
                                        label="All logs channel"
                                        disabled={disabled}
                                        value={values.singleChannelId ? [String(values.singleChannelId)] : []}
                                        onChange={(selected) => edit("singleChannelId", selected[0] ?? "")}
                                    />
                                </div>
                                <p className="field-help">
                                    Routes Bot Config, Moderation, Security, Bot Health, Messages, Members and Server to
                                    this channel
                                </p>
                                <label>
                                    <input
                                        type="checkbox"
                                        checked={Boolean(values.voiceOptIn)}
                                        disabled={disabled}
                                        onChange={(event) => edit("voiceOptIn", event.target.checked)}
                                    />
                                    Include Voice activity (opt-in)
                                </label>
                            </DisclosureCollapse>
                            <DisclosureCollapse open={values.preset === "three-channel"}>
                                <div data-preset="three-channel" data-category="moderation security">
                                    <SearchPicker
                                        {...destinationPicker}
                                        label="Moderation and Security channel"
                                        disabled={disabled}
                                        value={values.modChannelId ? [String(values.modChannelId)] : []}
                                        onChange={(selected) => edit("modChannelId", selected[0] ?? "")}
                                    />
                                </div>
                                <div data-preset="three-channel" data-category="settings operations">
                                    <SearchPicker
                                        {...destinationPicker}
                                        label="Bot Config and Bot Health channel"
                                        disabled={disabled}
                                        value={values.configChannelId ? [String(values.configChannelId)] : []}
                                        onChange={(selected) => edit("configChannelId", selected[0] ?? "")}
                                    />
                                </div>
                                <div data-preset="three-channel" data-category="messages membership resources voice">
                                    <SearchPicker
                                        {...destinationPicker}
                                        label="Server Activity channel"
                                        disabled={disabled}
                                        value={values.serverChannelId ? [String(values.serverChannelId)] : []}
                                        onChange={(selected) => edit("serverChannelId", selected[0] ?? "")}
                                    />
                                </div>
                                <p className="field-help">
                                    Routes Moderation and Security to the first channel, Bot Config and Bot Health to
                                    the second, and Messages, Members and Server to the third
                                </p>
                                <label>
                                    <input
                                        type="checkbox"
                                        checked={Boolean(values.voiceOptIn)}
                                        disabled={disabled}
                                        onChange={(event) => edit("voiceOptIn", event.target.checked)}
                                    />
                                    Include Voice activity in Server Activity channel (opt-in)
                                </label>
                            </DisclosureCollapse>
                            <DisclosureCollapse open={values.preset === "custom"}>
                                <GroupColorLegend />
                                <h3>Bot &amp; Staff</h3>
                                <p className="field-help">
                                    Bot settings, moderation cases, security alerts, and health notices
                                </p>
                                {staffCategories.map((category) => renderTierGroup(category, values, edit, disabled))}
                                <h3>Server Activity (Fluxer only)</h3>
                                <p className="field-help">
                                    Fluxer-only server events that never appear in the Dashboard Audit Log
                                </p>
                                {activityCategories.map((category) =>
                                    renderTierGroup(category, values, edit, disabled),
                                )}
                            </DisclosureCollapse>
                        </>
                    )}
                />
            </div>
            <LogForm
                {...common}
                title="Webhook posts"
                description="Also log what webhooks post. Their edits and deletions are logged whatever this says, at most 30 at once and then one a minute per server"
                snapshot={{ revision, values: { webhookPosts: settings.webhookPosts } }}
                submitLabel="Request webhook posts change"
                operation={(values, meta) => ({
                    type: "webhook-posts",
                    expectedRevision: moduleRevisionFor(meta.baseRevision),
                    enabled: Boolean(values.webhookPosts),
                })}
                expectedBase={(meta) => ({ webhookPosts: Boolean(meta.baseValues.webhookPosts) })}
                fields={(values, edit, disabled) => (
                    <>
                        <label>
                            <input
                                type="checkbox"
                                checked={Boolean(values.webhookPosts)}
                                disabled={disabled}
                                onChange={(event) => edit("webhookPosts", event.target.checked)}
                            />
                            Log what webhooks post
                        </label>
                        <p className="field-help">
                            Records up to 30 webhook posts per minute per server. The channel filters below apply, and
                            logging may pause briefly during heavy load
                        </p>
                    </>
                )}
            />
            <LogForm
                {...common}
                title="Logging channel filters"
                description="Choose the channels whose message edits and deletions are logged"
                snapshot={{
                    revision,
                    values: {
                        scope: settings.allChannels ? "all" : "listed",
                        messageChannelIds: JSON.stringify(settings.messageChannelIds),
                        excludedChannelIds: JSON.stringify(settings.excludedChannelIds),
                    },
                }}
                submitLabel="Request filter change"
                operation={(values, meta) => ({
                    type: "channels",
                    expectedRevision: moduleRevisionFor(meta.baseRevision),
                    allChannels: values.scope === "all",
                    messageChannelIds:
                        values.scope === "all"
                            ? []
                            : idsValue(values.messageChannelIds, METADATA_CHANNEL_LIMIT, "channels"),
                    excludedChannelIds: idsValue(values.excludedChannelIds, METADATA_CHANNEL_LIMIT, "channels"),
                })}
                expectedBase={(meta) => ({
                    allChannels: meta.baseValues.scope === "all",
                    messageChannelIds: JSON.parse(String(meta.baseValues.messageChannelIds)) as string[],
                    excludedChannelIds: JSON.parse(String(meta.baseValues.excludedChannelIds)) as string[],
                })}
                fields={(values, edit, disabled) => (
                    <>
                        <ChoiceField
                            label="Log messages from"
                            value={String(values.scope)}
                            disabled={disabled}
                            onChange={(value) => edit("scope", value)}
                            options={[
                                { value: "all", label: "Every channel except excluded ones" },
                                { value: "listed", label: "Only these channels" },
                            ]}
                        />
                        <DisclosureCollapse open={values.scope === "listed"}>
                            <SearchPicker
                                {...picker}
                                label="Only log messages from these channels"
                                multiple
                                disabled={disabled}
                                value={JSON.parse(String(values.messageChannelIds)) as string[]}
                                onChange={(selected) => edit("messageChannelIds", JSON.stringify(selected))}
                            />
                            <p className="field-help">With none chosen, no message events are logged</p>
                        </DisclosureCollapse>
                        <SearchPicker
                            {...picker}
                            label="Never log messages from these channels"
                            multiple
                            disabled={disabled}
                            value={JSON.parse(String(values.excludedChannelIds)) as string[]}
                            onChange={(selected) => edit("excludedChannelIds", JSON.stringify(selected))}
                        />
                        <p className="field-help">
                            Choose up to 500 channels in each list. These lists also apply to message events that have
                            their own override. DMs, ticket channels, log channels and messages from bots are never
                            logged, while webhook messages are, so exclude staff-only channels whose messages you do not
                            want in a log
                        </p>
                    </>
                )}
            />
            <details>
                <summary>Advanced per-event overrides</summary>
                <div className="role-section">
                    {metadataGroupCategories.map((category) => {
                        const group = groups[category]
                        const groupEvents = eventTypes.filter((eventType) => events[eventType].category === category)
                        return (
                            <details key={category}>
                                <summary>{group.title} event overrides</summary>
                                <div className="role-section">
                                    {groupEvents.map((eventType) => {
                                        const override = settings.eventRoutes.find(
                                                (route) => route.eventType === eventType,
                                            ),
                                            title = metadataEventLabel(eventType)
                                        const values: FormValues = {
                                            mode: !override ? "inherit" : override.enabled ? "channel" : "disabled",
                                            channelId: override?.channelId ?? "",
                                            ownerId: override?.ownerId ?? "",
                                        }
                                        const auditAction = eventType.startsWith("audit-entry:")
                                        return (
                                            <LogForm
                                                {...common}
                                                key={eventType}
                                                title={title}
                                                description={`${auditAction ? `An override here wins over ${metadataEventLabel("audit-entry")} and the ${group.title} group` : eventType === "audit-entry" ? "Sets where audit actions without their own override post" : `An override here wins over the ${group.title} group`}. Chat commands take this name or the code ${eventType}`}
                                                snapshot={{ revision, values }}
                                                submitLabel={`Request ${title.toLowerCase()} change`}
                                                operation={(values, meta) => {
                                                    if (values.mode === "inherit")
                                                        return {
                                                            type: "event-clear",
                                                            eventType,
                                                            expectedRevision: meta.baseRevision,
                                                        }
                                                    if (values.mode === "disabled")
                                                        return {
                                                            type: "event-route",
                                                            eventType,
                                                            expectedRevision: meta.baseRevision,
                                                            enabled: false,
                                                        }
                                                    const resolvedOwner = optionalOwnerId(
                                                        values.ownerId,
                                                        props.defaultOwnerId,
                                                    )
                                                    return {
                                                        type: "event-route",
                                                        eventType,
                                                        expectedRevision: meta.baseRevision,
                                                        enabled: true,
                                                        channelId: idValue(values.channelId, "destination channel"),
                                                        ...(resolvedOwner ? { ownerId: resolvedOwner } : {}),
                                                    }
                                                }}
                                                expectedBase={(meta) => ({
                                                    mode: String(meta.baseValues.mode),
                                                    channelId: meta.baseValues.channelId
                                                        ? String(meta.baseValues.channelId)
                                                        : null,
                                                    ownerId: meta.baseValues.ownerId
                                                        ? String(meta.baseValues.ownerId)
                                                        : null,
                                                })}
                                                fields={(values, edit, disabled) => (
                                                    <>
                                                        <p className="field-help">
                                                            Current destination:{" "}
                                                            {destination(settings, category, eventType, props.catalog)}
                                                        </p>
                                                        <label>
                                                            {title} routing
                                                            <select
                                                                value={String(values.mode)}
                                                                disabled={disabled}
                                                                onChange={(event) => edit("mode", event.target.value)}
                                                            >
                                                                <option value="inherit">
                                                                    {auditAction
                                                                        ? `Inherit ${metadataEventLabel("audit-entry")} or ${group.title}`
                                                                        : "Inherit group"}
                                                                </option>
                                                                <option value="disabled">Disable this event</option>
                                                                <option value="channel">Specific destination</option>
                                                            </select>
                                                        </label>
                                                        <DisclosureCollapse open={values.mode === "channel"}>
                                                            <DestinationFields
                                                                values={values}
                                                                edit={edit}
                                                                disabled={disabled}
                                                                label={title}
                                                                props={props}
                                                            />
                                                        </DisclosureCollapse>
                                                        <p className="field-help">
                                                            {auditAction
                                                                ? `Inherit follows ${metadataEventLabel("audit-entry")}, then the ${group.title} group`
                                                                : "Inherit removes this event's override"}
                                                            . Disable stops this event from posting even when the route
                                                            it would inherit is on
                                                        </p>
                                                    </>
                                                )}
                                            />
                                        )
                                    })}
                                </div>
                            </details>
                        )
                    })}
                </div>
            </details>
            <section className="panel">
                <h2>Recent logging requests</h2>
                {jobs.length ? (
                    <ul className="request-list">
                        {jobs.map((job) => (
                            <li key={job.id}>
                                <strong>{requestName(job.operation)}</strong>:{" "}
                                <JobStatus state={job.state} error={job.error} />
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p className="muted">No recent logging requests</p>
                )}
                <p className="field-help">
                    Messages logs include edited and deleted message text from allowed channels when enabled. Server
                    Activity logs stay in Fluxer channels and never appear in the Dashboard Audit Log. Who made a change
                    is shown only when a supported audit log entry names them
                </p>
                <p className="field-help">
                    Member departures have an unknown cause. Audit actions keep their own names and color shades. An
                    audit action's override wins over {metadataEventLabel("audit-entry")}, then its natural group
                </p>
            </section>
        </div>
    )
}
