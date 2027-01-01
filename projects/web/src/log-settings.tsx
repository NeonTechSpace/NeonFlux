import { useRef } from "react"
import {
    METADATA_CHANNEL_LIMIT,
    METADATA_JOIN_PINGS,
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
    MetadataLogsSettings,
} from "@neonflux/contracts/metadata-logs"
import type {
    DashboardCatalog,
    DashboardMetadataOperation,
    DashboardMetadataQueueResult,
    DashboardMetadataSnapshot,
} from "@neonflux/backend/dashboard-contracts"
import { messageChannels, publicationChannels, selectableRoles } from "./catalog-options"
import { QueuedForm } from "./configuration-form"
import { IdList, MemberField } from "./configuration-fields"
import { idValue, idsValue } from "./configuration-values"
import { dashboardApi } from "./dashboard-api"
import type { SectionProps } from "./dashboard-sections"
import { FluxerMessagePreview } from "./fluxer-preview"
import { wordsOf } from "./form-parts"
import { RequestNotices } from "./job-status"
import { useLiveQuery } from "./live-query"
import { LoadProblem } from "./load-problem"
import { NewItem } from "./page-parts"
import { Check, Choices, Guard, Guards, switchField } from "./protect-parts"
import { SearchPicker } from "./search-picker"
import { SectionSkeleton } from "./section-skeleton"
import { FormInputError } from "./settings-form"
import type { FormValues } from "./settings-form"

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

type Edit = (key: string, value: string | boolean) => void
interface Topic {
    title: string
    /** What its channel receives, as the name of the field that picks it */
    holds: string
    /** The color of its posts */
    color: string
}
const topics: Record<MetadataLogsGroupCategory, Topic> = {
    messages: { title: "Messages", holds: "Edited and deleted messages", color: "#0891b2" },
    membership: { title: "Members", holds: "Members who join, leave or change", color: "#16a34a" },
    resources: { title: "Server", holds: "Changed channels, roles and settings", color: "#2563eb" },
    voice: { title: "Voice", holds: "Voice channels", color: "#059669" },
    moderation: { title: "Moderation", holds: "Cases, kicks and bans", color: "#dc2626" },
    security: {
        title: "Security",
        holds: "Alerts and invite codes, for staff only",
        color: "#db2777",
    },
    settings: { title: "NeonFlux settings", holds: "Changes to NeonFlux", color: "#d97706" },
    operations: {
        title: "NeonFlux health",
        holds: "Problems of NeonFlux",
        color: "#dc443c",
    },
}
const topicOrder = Object.keys(topics) as MetadataLogsGroupCategory[]
/** What one channel for everything holds. Voice fills a channel fast, so it is asked for on its own */
const usual = metadataGroupCategories.filter((category) => category !== "voice")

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
const topicTitle = (category: MetadataLogsCategory) => (category === "audit" ? "Audit log" : topics[category].title)
const listOf = (value: FormValues[string] | undefined) => JSON.parse(String(value)) as string[]
const channelName = (id: string, catalog?: DashboardCatalog) => {
    const name = catalog?.channels.find((channel) => channel.id === id)?.name
    return name ? `#${name}` : `Channel ${id}`
}
function topicChannel(settings: MetadataLogsSettings, category: MetadataLogsGroupCategory): string {
    const route = settings.routes.find((item) => item.category === category)
    return route?.enabled && route.channelId ? route.channelId : ""
}

/** One channel holds everything, or each topic has its own. The words are the values, so the save bar reads well */
const ONE = "One channel",
    EACH = "A channel for each topic"
function placeValues(settings: MetadataLogsSettings): FormValues {
    const chosen = usual.map((category) => topicChannel(settings, category)),
        single = chosen.every((id) => id && id === chosen[0])
    return {
        way: single || !metadataGroupCategories.some((category) => topicChannel(settings, category)) ? ONE : EACH,
        channelId: single ? chosen[0]! : "",
        voice: Boolean(topicChannel(settings, "voice")),
        ...Object.fromEntries(
            metadataGroupCategories.map((category) => [`route:${category}`, topicChannel(settings, category)]),
        ),
    }
}
function placeRoutes(values: FormValues): MetadataLogsBatchRouteInput[] {
    if (values.way === ONE) {
        const channelId = idValue(values.channelId, "log channel")
        return metadataGroupCategories.map((category) =>
            category === "voice" && !values.voice
                ? { category, enabled: false }
                : { category, enabled: true, channelId },
        )
    }
    return metadataGroupCategories.map((category) => {
        const raw = String(values[`route:${category}`] ?? "").trim()
        return raw
            ? { category, enabled: true, channelId: idValue(raw, `channel for ${topics[category].title}`) }
            : { category, enabled: false }
    })
}

/** Where an event goes while it has no place of its own. An audit entry follows the audit log's own place first, then its topic */
function inherited(settings: MetadataLogsSettings, eventType: MetadataLogsEventSelector, catalog?: DashboardCatalog) {
    const category = events[eventType].category,
        audit = eventType.startsWith("audit-entry:")
            ? settings.eventRoutes.find((route) => route.eventType === "audit-entry")
            : undefined,
        route = audit ?? settings.routes.find((item) => item.category === category),
        follows = audit ? metadataEventLabel("audit-entry") : topicTitle(category)
    return `Like ${follows}: ${route?.enabled && route.channelId ? channelName(route.channelId, catalog) : "Not logged"}`
}
function optionalOwnerId(raw: unknown, defaultOwnerId?: string): string | undefined {
    const trimmed = typeof raw === "string" ? raw.trim() : ""
    if (trimmed) return idValue(trimmed, "member ID")
    return defaultOwnerId ? idValue(defaultOwnerId, "member ID") : undefined
}
const scopes = [
    { value: "all", label: "Every channel" },
    { value: "listed", label: "Only some channels" },
]
const JOIN_PINGS = "Notify when someone joins",
    FOLLOW = "Like its topic",
    NEVER = "Not logged",
    OWN = "Its own channel"

function requestName(operation: DashboardMetadataOperation): string {
    if (operation.type === "routes-batch") return "Log channels"
    if ("eventType" in operation) return metadataEventLabel(operation.eventType)
    if ("category" in operation) return topicTitle(operation.category)
    return operation.type === "module"
        ? "Logs"
        : operation.type === "webhook-posts"
          ? "Webhook posts"
          : operation.type === "join-pings"
            ? JOIN_PINGS
            : "Message logs"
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
            {error && <LoadProblem>The log settings could not be loaded. Unsaved changes are kept</LoadProblem>}
            {!remote && !error && <SectionSkeleton label="Loading logs…" />}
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

export function LogSettings(props: LogSettingsProps) {
    const { settings, jobs } = props.remote
    const { configRevision: revision } = settings
    const moduleRevByConfigRev = useRef(new Map<number, number>())
    moduleRevByConfigRev.current.set(settings.configRevision, settings.revision)
    const moduleRevisionFor = (baseRevision: number) =>
        moduleRevByConfigRev.current.get(baseRevision) ?? settings.revision
    const common = { connected: props.connected, fresh: props.fresh ?? true, jobs, queue: props.queue, description: "" }
    const picks = { loading: props.catalogLoading, allowManual: props.catalogError, catalog: true }
    const places = { ...picks, options: publicationChannels(props.catalog) }
    // A saved channel that is gone, or cannot take a post, is worth a word beside its topic
    const lost = (id: string) =>
        Boolean(
            id &&
            props.catalog &&
            !props.catalogLoading &&
            !props.catalogError &&
            !places.options.some((channel) => channel.id === id),
        )

    const taken = new Set(settings.eventRoutes.map((route) => route.eventType)),
        pings = settings.joinPings ?? { userIds: [], roleIds: [] },
        joinRoute = settings.eventRoutes.find((route) => route.eventType === "member-add"),
        joinsLogged =
            settings.enabled && (joinRoute ? joinRoute.enabled : Boolean(topicChannel(settings, "membership")))
    /** The form of one event's own place. A new one names its event, a saved one keeps it */
    const eventForm = (eventType?: MetadataLogsEventSelector) => {
        const own = eventType && settings.eventRoutes.find((route) => route.eventType === eventType)
        const title = eventType ? metadataEventLabel(eventType) : "One event of its own"
        return (
            <LogForm
                {...common}
                title={title}
                draftKey={eventType ? `event:${eventType}` : "new-event"}
                {...(eventType ? { row: `event:${eventType}` } : { submitLabel: "Add event" })}
                fieldLabels={{
                    eventType: "Event",
                    mode: "Where",
                    channelId: "Channel",
                    ownerId: "Responsible admin",
                }}
                snapshot={{
                    revision,
                    values: {
                        ...(eventType ? {} : { eventType: "" }),
                        mode: eventType && !own ? FOLLOW : own?.enabled ? OWN : NEVER,
                        channelId: own?.channelId ?? "",
                        ownerId: own?.ownerId ?? "",
                    },
                }}
                operation={(values, meta) => {
                    const event = eventType ?? (values.eventType as MetadataLogsEventSelector)
                    if (!event) throw new FormInputError("Choose an event")
                    if (values.mode === FOLLOW)
                        return { type: "event-clear", eventType: event, expectedRevision: meta.baseRevision }
                    if (values.mode === NEVER)
                        return {
                            type: "event-route",
                            eventType: event,
                            expectedRevision: meta.baseRevision,
                            enabled: false,
                        }
                    const ownerId = optionalOwnerId(values.ownerId, props.defaultOwnerId)
                    return {
                        type: "event-route",
                        eventType: event,
                        expectedRevision: meta.baseRevision,
                        enabled: true,
                        channelId: idValue(values.channelId, "channel"),
                        ...(ownerId ? { ownerId } : {}),
                    }
                }}
                // An event without a place of its own is stored as following its topic
                expectedBase={(meta) => {
                    const mode = eventType ? String(meta.baseValues.mode) : FOLLOW
                    return {
                        mode: mode === FOLLOW ? "inherit" : mode === NEVER ? "disabled" : "channel",
                        channelId: meta.baseValues.channelId ? String(meta.baseValues.channelId) : null,
                        ownerId: meta.baseValues.ownerId ? String(meta.baseValues.ownerId) : null,
                    }
                }}
                fields={(values, edit, disabled) => (
                    <>
                        {!eventType && (
                            <SearchPicker
                                label="Event"
                                options={eventTypes
                                    .filter((event) => !taken.has(event))
                                    .map((event) => ({ id: event, name: metadataEventLabel(event) }))}
                                value={values.eventType ? [String(values.eventType)] : []}
                                disabled={disabled}
                                onChange={(ids) => edit("eventType", ids[0] ?? "")}
                            />
                        )}
                        <Choices
                            label="Where it goes"
                            value={String(values.mode)}
                            onChange={(mode) => edit("mode", mode)}
                            disabled={disabled}
                            options={[
                                ...(eventType
                                    ? [
                                          {
                                              value: FOLLOW,
                                              label: FOLLOW,
                                              about: inherited(settings, eventType, props.catalog),
                                          },
                                      ]
                                    : []),
                                { value: NEVER, label: NEVER },
                                { value: OWN, label: OWN },
                            ]}
                        />
                        {values.mode === OWN && (
                            <>
                                <SearchPicker
                                    {...places}
                                    label="Channel"
                                    disabled={disabled}
                                    value={values.channelId ? [String(values.channelId)] : []}
                                    onChange={(ids) => edit("channelId", ids[0] ?? "")}
                                />
                                <details>
                                    <summary>More options</summary>
                                    <MemberField
                                        label="Responsible admin"
                                        placeholder="The server owner"
                                        value={String(values.ownerId)}
                                        disabled={disabled}
                                        onChange={(value) => edit("ownerId", value)}
                                    />
                                </details>
                            </>
                        )}
                    </>
                )}
            />
        )
    }

    return (
        <div className="role-section">
            <LogForm
                {...common}
                power
                title="Logs"
                snapshot={{
                    revision,
                    values: { enabled: settings.enabled },
                    ...(props.remote.fieldMeta ? { fieldMeta: props.remote.fieldMeta } : {}),
                }}
                operation={(values, meta) => ({
                    type: "module",
                    expectedRevision: moduleRevisionFor(meta.baseRevision),
                    enabled: Boolean(values.enabled),
                })}
                expectedBase={(meta) => ({ enabled: Boolean(meta.baseValues.enabled) })}
                fields={switchField("enabled", "Logs")}
            />
            <Guards name="Where logs go">
                <div className="guard-part">
                    <LogForm
                        {...common}
                        title="Log channels"
                        snapshot={{ revision, values: { enabled: settings.enabled, ...placeValues(settings) } }}
                        fieldLabels={{
                            enabled: "Logs",
                            way: "Where logs go",
                            channelId: "Channel",
                            voice: "Voice too",
                            ...Object.fromEntries(
                                topicOrder.map((category) => [`route:${category}`, topicTitle(category)]),
                            ),
                        }}
                        fieldWords={Object.fromEntries(
                            topicOrder.map((category) => [`route:${category}`, { "": NEVER }]),
                        )}
                        operation={(values, meta) => {
                            const single = values.way === ONE,
                                named = (state: FormValues) =>
                                    metadataGroupCategories.some((category) => state[`route:${category}`])
                            return {
                                type: "routes-batch",
                                expectedRevision: meta.baseRevision,
                                // A first channel also starts the logs, for everything or for one topic
                                ...(!meta.baseValues.enabled &&
                                (single || (named(values) && !named(meta.baseValues) && !meta.baseValues.channelId))
                                    ? { enabled: true }
                                    : {}),
                                preset: single ? "single" : "custom",
                                routes: placeRoutes(values),
                                syncModerationLogChannel: true,
                            }
                        }}
                        expectedBase={(meta) => ({
                            enabled: Boolean(meta.baseValues.enabled),
                            ...Object.fromEntries(
                                metadataGroupCategories.map((category) => {
                                    const id = String(meta.baseValues[`route:${category}`] ?? "")
                                    return [`route:${category}`, { enabled: Boolean(id), channelId: id || null }]
                                }),
                            ),
                        })}
                        fields={(values, edit, disabled) => (
                            <PlaceFields
                                values={values}
                                edit={edit}
                                disabled={disabled}
                                places={places}
                                lost={lost}
                                catalog={props.catalog}
                            />
                        )}
                    />
                </div>
            </Guards>

            <Guards name="Which messages">
                <Guard
                    name="Channels"
                    value={
                        settings.allChannels
                            ? settings.excludedChannelIds.length
                                ? `All but ${settings.excludedChannelIds.length}`
                                : "All"
                            : settings.messageChannelIds.length || "None"
                    }
                >
                    <LogForm
                        {...common}
                        title="Channels whose messages are logged"
                        snapshot={{
                            revision,
                            values: {
                                scope: settings.allChannels ? "all" : "listed",
                                messageChannelIds: JSON.stringify(settings.messageChannelIds),
                                excludedChannelIds: JSON.stringify(settings.excludedChannelIds),
                            },
                        }}
                        fieldLabels={{
                            scope: "Messages from",
                            messageChannelIds: "Only from these channels",
                            excludedChannelIds: "Never from these channels",
                        }}
                        fieldWords={{ scope: wordsOf(scopes) }}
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
                            messageChannelIds: listOf(meta.baseValues.messageChannelIds),
                            excludedChannelIds: listOf(meta.baseValues.excludedChannelIds),
                        })}
                        fields={(values, edit, disabled) => (
                            <>
                                <Choices
                                    label="Messages from"
                                    value={String(values.scope)}
                                    disabled={disabled}
                                    onChange={(value) => edit("scope", value)}
                                    options={scopes}
                                />
                                {values.scope === "listed" && (
                                    <SearchPicker
                                        {...picks}
                                        options={messageChannels(props.catalog)}
                                        label="Only from these channels"
                                        multiple
                                        disabled={disabled}
                                        value={listOf(values.messageChannelIds)}
                                        onChange={(ids) => edit("messageChannelIds", JSON.stringify(ids))}
                                    />
                                )}
                                <SearchPicker
                                    {...picks}
                                    options={messageChannels(props.catalog)}
                                    label="Never from these channels"
                                    multiple
                                    disabled={disabled}
                                    value={listOf(values.excludedChannelIds)}
                                    onChange={(ids) => edit("excludedChannelIds", JSON.stringify(ids))}
                                />
                            </>
                        )}
                    />
                </Guard>
                <Guard
                    name="New posts by webhooks too"

                    control={
                        <LogForm
                            {...common}
                            title="Webhook posts"
                            snapshot={{ revision, values: { webhookPosts: settings.webhookPosts } }}
                            operation={(values, meta) => ({
                                type: "webhook-posts",
                                expectedRevision: moduleRevisionFor(meta.baseRevision),
                                enabled: Boolean(values.webhookPosts),
                            })}
                            expectedBase={(meta) => ({ webhookPosts: Boolean(meta.baseValues.webhookPosts) })}
                            fields={switchField("webhookPosts", "Webhook posts")}
                        />
                    }
                />
                <Guard name="Single events" value={settings.eventRoutes.length || undefined}>
                    {settings.eventRoutes.map((route) => (
                        <Guard
                            key={route.eventType}
                            row={`event:${route.eventType}`}
                            name={metadataEventLabel(route.eventType)}
                            value={
                                route.enabled && route.channelId ? channelName(route.channelId, props.catalog) : NEVER
                            }
                        >
                            {() => eventForm(route.eventType)}
                        </Guard>
                    ))}
                    <NewItem label="Pick an event" draftKey="new-event">
                        {eventForm()}
                    </NewItem>
                </Guard>
            </Guards>

            <Guards name="New members">
                <Guard name={JOIN_PINGS} value={pings.userIds.length + pings.roleIds.length || undefined}>
                    <LogForm
                        {...common}
                        title={JOIN_PINGS}
                        snapshot={{
                            revision,
                            values: {
                                userIds: JSON.stringify(pings.userIds),
                                roleIds: JSON.stringify(pings.roleIds),
                            },
                        }}
                        fieldLabels={{ userIds: "Members to notify", roleIds: "Roles to notify" }}
                        operation={(values, meta) => ({
                            type: "join-pings",
                            expectedRevision: moduleRevisionFor(meta.baseRevision),
                            userIds: idsValue(values.userIds, METADATA_JOIN_PINGS, "members"),
                            roleIds: idsValue(values.roleIds, METADATA_JOIN_PINGS, "roles"),
                        })}
                        // Nobody to notify is stored as no choice at all
                        expectedBase={(meta) => {
                            const userIds = listOf(meta.baseValues.userIds),
                                roleIds = listOf(meta.baseValues.roleIds)
                            return { joinPings: userIds.length || roleIds.length ? { userIds, roleIds } : null }
                        }}
                        fields={(values, edit, disabled) => (
                            <>
                                <IdList
                                    label="Members"
                                    value={String(values.userIds)}
                                    onChange={(value) => edit("userIds", value)}
                                    max={METADATA_JOIN_PINGS}
                                    disabled={disabled}
                                />
                                <SearchPicker
                                    {...picks}
                                    options={selectableRoles(props.catalog)}
                                    label="Roles"
                                    multiple
                                    disabled={disabled}
                                    value={listOf(values.roleIds)}
                                    onChange={(ids) => edit("roleIds", JSON.stringify(ids))}
                                />
                                {!joinsLogged && (
                                    <p className="field-help">Joins are not logged yet, so nobody is notified</p>
                                )}
                            </>
                        )}
                    />
                </Guard>
            </Guards>

            <RequestNotices jobs={jobs} title={(job) => requestName(job.operation)} />
        </div>
    )
}

function PlaceFields({
    values,
    edit,
    disabled,
    places,
    lost,
    catalog,
}: {
    values: FormValues
    edit: Edit
    disabled: boolean
    places: Omit<Parameters<typeof SearchPicker>[0], "label" | "value" | "onChange">
    lost: (id: string) => boolean
    catalog?: DashboardCatalog | undefined
}) {
    const single = values.way === ONE
    const choose = (way: string) => {
        edit("way", way)
        // Coming from one channel, every topic starts there instead of empty
        if (way === EACH && values.channelId && !topicOrder.some((category) => values[`route:${category}`]))
            for (const category of values.voice ? topicOrder : usual) edit(`route:${category}`, values.channelId)
    }
    const picker = (label: string, key: string) => {
        const id = String(values[key] ?? "")
        return (
            <>
                <SearchPicker
                    {...places}
                    label={label}
                    disabled={disabled}
                    value={id ? [id] : []}
                    onChange={(ids) => edit(key, ids[0] ?? "")}
                />
                {lost(id) && <p className="field-help error-text">This channel is gone or cannot take logs</p>}
            </>
        )
    }
    const way = (
        <Choices
            hideLabel
            label="Where logs go"
            value={String(values.way)}
            disabled={disabled}
            onChange={choose}
            options={[
                { value: ONE, label: "One channel for everything" },
                { value: EACH, label: EACH },
            ]}
        />
    )
    return (
        <>
            {way}
            {!single ? (
                <ul className="log-topics">
                    {topicOrder.map((category) => (
                        <li key={category} style={{ borderColor: topics[category].color }}>
                            {picker(topics[category].holds, `route:${category}`)}
                        </li>
                    ))}
                </ul>
            ) : (
                <div className="with-preview">
                    <div>
                        {picker("Channel", "channelId")}
                        {!values.channelId && (
                            <p className="field-help">Pick one only staff can see. Logs repeat deleted messages</p>
                        )}
                        <Check
                            label="Voice channels too"
                            checked={Boolean(values.voice)}
                            disabled={disabled}
                            onChange={(checked) => edit("voice", checked)}
                        />
                    </div>
                    <div>
                        <FluxerMessagePreview
                            heading="Example"
                            showDisclaimer={false}
                            channelLabel={
                                values.channelId ? channelName(String(values.channelId), catalog) : "staff-logs"
                            }
                            message={{
                                content: "",
                                embed: {
                                    title: "Message deleted",
                                    description:
                                        "Author: @Robin\nChannel: #general\nText:\n```\nIs anyone up for a game tonight?\n```\nWhen: 6:42 PM · Record #1042",
                                    color: 0x0e7490,
                                },
                            }}
                        />
                    </div>
                </div>
            )}
        </>
    )
}
