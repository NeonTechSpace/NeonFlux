import type { ConvexReactClient } from "convex/react"
import type { ComponentType } from "react"
import { useEffect, useRef, useState } from "react"
import type {
    DashboardCatalog,
    DashboardConfigurationFamily,
    DashboardConfigurationOperationMap,
    DashboardConfigurationRequest,
    DashboardConfigurationSnapshot,
    DashboardTemplatesView,
} from "@neonflux/backend/dashboard-contracts"
import { ConfigurationFreshContext } from "./configuration-form"
import { useLiveQuery, registerLiveCacheCleaner } from "./live-query"
import type { ConfigSectionProps, ConfigurationQueue, GreetingTask, TemplateOption } from "./configuration-form"
import { dashboardApi, sessionIdentity } from "./dashboard-api"
import { lazyComponents, memberViews, sectionNames, useMemberView } from "./dashboard-sections"
import type { SectionProps } from "./dashboard-sections"
import { identitiesOf, PAGE_WINDOW, useConfigurationState } from "./configuration-live"
import { clearRowDrafts, hasRowDraft, useDraftScope, useDraftVersion } from "./drafts"
import { JobStatus } from "./job-status"
import { useAnimatedMount } from "./neonflux-art"
import { preserveRemovedDefinitions } from "./configuration-retained"
import { SectionSkeleton } from "./section-skeleton"

const configurationSections = {
    custom: { family: "responses" },
    auto: { family: "responses" },
    moderation: { family: "moderation" },
    publishing: { family: "publishing" },
    greetings: { family: "greetings" },
    tickets: { family: "tickets" },
    leveling: { family: "leveling" },
    milestones: { family: "milestones" },
    suggestions: { family: "suggestions" },
    cleanup: { family: "cleanup" },
    events: { family: "events" },
    schedules: { family: "schedules" },
    voice: { family: "voice" },
    lfg: { family: "lfg" },
    rolepicker: { family: "rolepicker" },
    temproles: { family: "temproles" },
    onboarding: { family: "onboarding" },
    presets: { family: "presets" },
    sticky: { family: "sticky" },
    sidebar: { family: "sidebar" },
    memberlist: { family: "memberlist" },
    alerts: { family: "alerts" },
    lockdown: { family: "lockdown" },
    antinuke: { family: "antinuke" },
    jail: { family: "jail" },
    rights: { family: "rights" },
    helpdesk: { family: "helpdesk" },
    showcase: { family: "showcase" },
    profile: { family: "profile" },
    youtube: { family: "youtube" },
    twitch: { family: "twitch" },
    commandrules: { family: "commandrules" },
    freegames: { family: "feeds" },
    feeds: { family: "feeds" },
    links: { family: "links" },
    reports: { family: "moderation" },
    counters: { family: "counters" },
    boards: { family: "boards" },
    reminders: { family: "reminders" },
    giveaways: { family: "giveaways" },
} satisfies Record<string, { family: DashboardConfigurationFamily }>
type ConfigurationSectionId = keyof typeof configurationSections
interface ConfigurationSectionProps {
    section: ConfigurationSectionId
    client: ConvexReactClient
    sessionToken: string
    serverId: string
    /** The signed-in user, so owner-only settings can say who may change them */
    userId?: string | undefined
    connected: boolean
    catalog?: DashboardCatalog | undefined
    catalogLoading: boolean
    catalogError: boolean
    prefix?: string | undefined
    templates?: TemplateOption[] | undefined
    templatesLoading?: boolean | undefined
    templatesError?: boolean | undefined
    templatesHasMore?: boolean | undefined
    loadTemplatesPage?: (() => void) | undefined
    refreshCatalog?: (() => void) | undefined
    openSection?: SectionProps["openSection"] | undefined
}
type SectionFamily = (typeof configurationSections)[ConfigurationSectionId]["family"]
type Form = ComponentType<
    ConfigSectionProps<SectionFamily> & {
        kind: "auto" | "custom"
        gameAlerts?: boolean
        refreshCatalog?: (() => void) | undefined
    }
>
const form = <C,>(component: C) => component as unknown as Form
// Each family's form loads with its section the first time it opens, so a section never loads the code of the others. Each form
// receives its own family's snapshot. Responses read kind, and voice and member list order read refreshCatalog
// Reports are moderation settings with a page of their own
const formOf = (section: ConfigurationSectionId): SectionFamily | "reports" =>
    section === "reports" ? "reports" : configurationSections[section].family
const forms = lazyComponents<SectionFamily | "reports", Form>({
    links: () => import("./link-previews-settings").then((module) => form(module.LinkPreviewSettings)),
    reports: () => import("./report-settings").then((module) => form(module.ReportSettings)),
    responses: () => import("./response-settings").then((module) => form(module.ResponseSettings)),
    moderation: () => import("./safety-settings").then((module) => form(module.SafetySettings)),
    publishing: () => import("./publishing-settings").then((module) => form(module.PublishingSettings)),
    greetings: () => import("./greeting-settings").then((module) => form(module.GreetingSettings)),
    tickets: () => import("./ticket-settings").then((module) => form(module.TicketSettings)),
    leveling: () => import("./community-settings").then((module) => form(module.LevelingSettings)),
    milestones: () => import("./community-settings").then((module) => form(module.MilestoneSettings)),
    suggestions: () => import("./suggestion-settings").then((module) => form(module.SuggestionSettings)),
    cleanup: () => import("./cleanup-settings").then((module) => form(module.CleanupSettings)),
    events: () => import("./calendar-settings").then((module) => form(module.EventSettings)),
    schedules: () => import("./schedule-settings").then((module) => form(module.ScheduleSettings)),
    voice: () => import("./voice-settings").then((module) => form(module.VoiceSettings)),
    rolepicker: () => import("./role-picker-settings").then((module) => form(module.RolePickerSettings)),
    sticky: () => import("./sticky-settings").then((module) => form(module.StickySettings)),
    sidebar: () => import("./sidebar-settings").then((module) => form(module.SidebarSettings)),
    memberlist: () => import("./memberlist-settings").then((module) => form(module.MemberListSettings)),
    temproles: () => import("./temporary-role-settings").then((module) => form(module.TemporaryRoleSettings)),
    alerts: () => import("./alerts-settings").then((module) => form(module.AlertsSettings)),
    lockdown: () => import("./lockdown-settings").then((module) => form(module.LockdownSettings)),
    antinuke: () => import("./antinuke-settings").then((module) => form(module.AntiNukeSettings)),
    jail: () => import("./jail-settings").then((module) => form(module.JailSettings)),
    rights: () => import("./rights-settings").then((module) => form(module.RightsSettings)),
    helpdesk: () => import("./helpdesk-settings").then((module) => form(module.HelpDeskSettings)),
    onboarding: () => import("./onboarding-checklist").then((module) => form(module.OnboardingSettings)),
    presets: () => import("./preset-settings").then((module) => form(module.PresetSettings)),
    lfg: () => import("./lfg-settings").then((module) => form(module.LfgSettings)),
    showcase: () => import("./showcase-settings").then((module) => form(module.ShowcaseSettings)),
    profile: () => import("./showcase-settings").then((module) => form(module.ProfileSettings)),
    youtube: () => import("./youtube-settings").then((module) => form(module.YoutubeSettings)),
    twitch: () => import("./twitch-settings").then((module) => form(module.TwitchSettings)),
    commandrules: () => import("./command-rules-settings").then((module) => form(module.CommandRulesSettings)),
    feeds: () => import("./feed-settings").then((module) => form(module.FeedSettings)),
    counters: () => import("./counter-settings").then((module) => form(module.CounterSettings)),
    boards: () => import("./board-settings").then((module) => form(module.BoardSettings)),
    reminders: () => import("./reminder-settings").then((module) => form(module.ReminderSettingsSection)),
    giveaways: () => import("./giveaway-settings").then((module) => form(module.GiveawaySettingsSection)),
})
const formFamilies = new Set<string>(Object.values(configurationSections).map((entry) => entry.family))
/** Prefetches the lazy inner form bundle for a configuration section ID or family name */
export function prefetchForm(sectionOrFamily: string): Promise<void> {
    const family = (
        sectionOrFamily in configurationSections
            ? formOf(sectionOrFamily as ConfigurationSectionId)
            : formFamilies.has(sectionOrFamily)
              ? sectionOrFamily
              : undefined
    ) as SectionFamily | "reports" | undefined
    if (!family || forms.loaded.has(family)) return Promise.resolve()
    return forms
        .load(family)
        .then(() => undefined)
        .catch(() => undefined)
}
/** Loads every configuration form and member view ahead of use, for tests that render without waiting */
export const preloadForms = () => Promise.all([forms.preload(), memberViews.preload()]).then(() => undefined)
// Families whose forms choose a saved template revision
const templateFamilies = new Set<DashboardConfigurationFamily>([
    "greetings",
    "tickets",
    "milestones",
    "events",
    "schedules",
])
// Template choices load page by page with live updates, and loading more adds the next page of names
export function useTemplateOptions(client: ConvexReactClient, sessionToken: string, serverId: string, active: boolean) {
    const sessionScope = sessionIdentity(sessionToken)
    const [pages, setPages] = useState(1),
        [state, setState] = useState<{ templates?: TemplateOption[]; more: boolean; error: boolean; current: boolean }>(
            { more: false, error: false, current: false },
        )
    const loadingMoreRef = useRef(false)
    const settledScopeRef = useRef<
        { client: ConvexReactClient; sessionScope: string; serverId: string; pages: number } | undefined
    >(undefined)
    useEffect(() => {
        loadingMoreRef.current = false
        settledScopeRef.current = undefined
        setPages(1)
        setState({ more: false, error: false, current: false })
    }, [client, sessionScope, serverId])
    useEffect(() => {
        if (!active) {
            loadingMoreRef.current = false
            return
        }
        let disposed = false
        let silentResubscribe =
            settledScopeRef.current !== undefined &&
            settledScopeRef.current.client === client &&
            settledScopeRef.current.sessionScope === sessionScope &&
            settledScopeRef.current.serverId === serverId &&
            settledScopeRef.current.pages === pages
        const subscriptions = new Map<
            string,
            { watch: ReturnType<ConvexReactClient["watchQuery"]>; unsubscribe: () => void }
        >()
        function update() {
            if (disposed) return
            try {
                const used = new Set<string>(),
                    templates: TemplateOption[] = []
                let cursor: string | null = null,
                    complete = true
                for (let page = 0; page < pages; page++) {
                    const key = cursor ?? ""
                    used.add(key)
                    let subscription = subscriptions.get(key)
                    if (!subscription) {
                        const watch = client.watchQuery(dashboardApi.templates, { sessionToken, serverId, cursor })
                        subscription = { watch, unsubscribe: watch.onUpdate(update) }
                        subscriptions.set(key, subscription)
                    }
                    const result = subscription.watch.localQueryResult() as DashboardTemplatesView | undefined
                    if (!result) {
                        complete = false
                        break
                    }
                    templates.push(...result.templates)
                    cursor = result.cursor
                    if (cursor === null) break
                }
                for (const [key, subscription] of subscriptions)
                    if (!used.has(key)) {
                        subscription.unsubscribe()
                        subscriptions.delete(key)
                    }
                if (complete) {
                    silentResubscribe = false
                    loadingMoreRef.current = false
                    settledScopeRef.current = { client, sessionScope, serverId, pages }
                    setState({ templates, more: cursor !== null, error: false, current: true })
                } else if (!silentResubscribe) {
                    setState((current) => ({ ...current, current: false }))
                }
            } catch {
                silentResubscribe = false
                loadingMoreRef.current = false
                setState((current) => ({ ...current, error: true }))
            }
        }
        update()
        return () => {
            disposed = true
            subscriptions.forEach((subscription) => subscription.unsubscribe())
        }
    }, [client, sessionToken, sessionScope, serverId, active, pages])
    return {
        ...state,
        loadMore: () => {
            if (loadingMoreRef.current || !state.more || !state.current) return
            loadingMoreRef.current = true
            setPages((current) => current + 1)
        },
    }
}
/** A configuration section of the dashboard. Template consumers also subscribe to template names and revisions, without content */
export function ConfigurationView(props: SectionProps & { section: ConfigurationSectionId }) {
    const { client, sessionToken, serverId, section } = props,
        consumer = templateFamilies.has(configurationSections[section].family)
    const general = useLiveQuery(
        client,
        dashboardApi.general,
        ["custom", "auto", "commandrules", "sidebar", "reports"].includes(section)
            ? { sessionToken, serverId }
            : undefined,
    )
    const templates = useTemplateOptions(client, sessionToken, serverId, consumer)
    return (
        <ConfigurationSection
            section={section}
            client={client}
            sessionToken={sessionToken}
            serverId={serverId}
            userId={props.userId}
            connected={props.connected}
            catalog={props.catalog}
            catalogLoading={props.catalogLoading}
            catalogError={props.catalogError}
            refreshCatalog={props.refreshCatalog}
            openSection={props.openSection}
            prefix={general.fresh ? general.data?.prefix : undefined}
            templates={templates.templates}
            templatesLoading={consumer && !templates.current}
            templatesError={templates.error}
            templatesHasMore={templates.more}
            loadTemplatesPage={templates.loadMore}
        />
    )
}
function LazyMemberPanel({
    feature,
    client,
    sessionToken,
    serverId,
    connected,
    title,
}: Pick<ConfigurationSectionProps, "client" | "sessionToken" | "serverId" | "connected"> & {
    feature: "rolepicker" | "voice" | "showcase" | "profile"
    title?: string
}) {
    const { component: View, failed, retry } = useMemberView(feature)
    if (View)
        return (
            <View
                client={client}
                sessionToken={sessionToken}
                serverId={serverId}
                connected={connected}
                {...(title ? { title } : {})}
            />
        )
    if (failed)
        return (
            <section className="panel">
                <p className="notice error" role="alert">
                    <span>This member view could not be loaded. Check your connection</span>
                    <button type="button" className="secondary" onClick={retry}>
                        Try again
                    </button>
                </p>
            </section>
        )
    return <SectionSkeleton label="Loading…" />
}
// The member page opens only on request, since it queues a role check by itself when none is recent
function ManagerRolePicker(
    props: Pick<ConfigurationSectionProps, "client" | "sessionToken" | "serverId" | "connected">,
) {
    const [open, setOpen] = useState(false)
    const presence = useAnimatedMount(open, 260)
    return (
        <details
            open={presence.mounted}
            onToggle={(event) => {
                if (presence.isClosing) return
                const nextOpen = event.currentTarget.open
                if (nextOpen !== open) setOpen(nextOpen)
            }}
        >
            <summary
                onClick={(event) => {
                    event.preventDefault()
                    setOpen((value) => !value)
                }}
            >
                Choose my roles
            </summary>
            {presence.mounted && (
                <div
                    className="disclosure-collapse"
                    data-state={presence.state}
                    aria-hidden={presence.isClosing || undefined}
                    inert={presence.isClosing ? true : undefined}
                    onTransitionEnd={presence.onTransitionEnd}
                >
                    <div className="disclosure-collapse-inner">
                        <LazyMemberPanel
                            feature="rolepicker"
                            client={props.client}
                            sessionToken={props.sessionToken}
                            serverId={props.serverId}
                            connected={props.connected}
                            title="Choose my roles"
                        />
                    </div>
                </div>
            )}
        </details>
    )
}
// The member page opens only on request, since it queues a read of the room by itself when none is recent
function ManagerVoiceRoom(
    props: Pick<ConfigurationSectionProps, "client" | "sessionToken" | "serverId" | "connected">,
) {
    const [open, setOpen] = useState(false)
    const presence = useAnimatedMount(open, 260)
    return (
        <details
            open={presence.mounted}
            onToggle={(event) => {
                if (presence.isClosing) return
                const nextOpen = event.currentTarget.open
                if (nextOpen !== open) setOpen(nextOpen)
            }}
        >
            <summary
                onClick={(event) => {
                    event.preventDefault()
                    setOpen((value) => !value)
                }}
            >
                Control my voice room
            </summary>
            {presence.mounted && (
                <div
                    className="disclosure-collapse"
                    data-state={presence.state}
                    aria-hidden={presence.isClosing || undefined}
                    inert={presence.isClosing ? true : undefined}
                    onTransitionEnd={presence.onTransitionEnd}
                >
                    <div className="disclosure-collapse-inner">
                        <LazyMemberPanel
                            feature="voice"
                            client={props.client}
                            sessionToken={props.sessionToken}
                            serverId={props.serverId}
                            connected={props.connected}
                        />
                    </div>
                </div>
            )}
        </details>
    )
}
// Only navigation metadata crosses sections. The form draft keeps the route, timing and channel.
const greetingTasks = new WeakMap<
    ConvexReactClient,
    {
        session: string
        serverId: string
        section: "publishing" | "greetings"
        task: GreetingTask
    }
>()
registerLiveCacheCleaner((client) => {
    greetingTasks.delete(client)
})
export function ConfigurationSection(props: ConfigurationSectionProps) {
    const { client, sessionToken, serverId, section } = props
    const state = useConfigurationState(client, sessionToken, serverId, configurationSections[section].family)
    const session = sessionIdentity(sessionToken)
    const [target] = useState(() => greetingTasks.get(client))
    const greetingTask =
        target?.session === session && target.serverId === serverId && target.section === section
            ? target.task
            : undefined
    useEffect(() => {
        if (target && greetingTasks.get(client) === target) greetingTasks.delete(client)
    }, [client, target])
    const [check, setCheck] = useState<{
        session: string
        serverId: string
        data: ConfigSectionProps<"onboarding">["checklist"]
        prefix?: string | undefined
    }>()
    // These are point-in-time checks, not three additional live subscriptions.
    const checkRevision = section === "onboarding" && state.fresh ? state.remote?.configRevision : undefined
    useEffect(() => {
        if (checkRevision === undefined) return
        let disposed = false
        const args = { sessionToken, serverId }
        void Promise.allSettled([
            client.query(dashboardApi.roles, args),
            client.query(dashboardApi.configurationSnapshot, { ...args, family: "rolepicker" }),
            client.query(dashboardApi.configurationSnapshot, { ...args, family: "greetings" }),
        ]).then(([roles, menus, routes]) => {
            if (disposed) return
            const panels = roles.status === "fulfilled" ? roles.value : undefined
            const picker =
                menus.status === "fulfilled" && menus.value?.family === "rolepicker"
                    ? menus.value.data.settings
                    : undefined
            const greetings =
                routes.status === "fulfilled" && routes.value?.family === "greetings"
                    ? routes.value.data.settings.routes
                    : undefined
            setCheck({
                session,
                serverId,
                prefix: panels?.general.prefix,
                data: {
                    roles: panels?.roles,
                    menus: picker,
                    routes: greetings,
                    error: !panels || !picker || !greetings,
                },
            })
        })
        return () => {
            disposed = true
        }
    }, [client, sessionToken, serverId, checkRevision])
    const checklist =
        check?.serverId === serverId && check.session === session && checkRevision !== undefined ? check : undefined
    const scope = useDraftScope(),
        drafts = useDraftVersion()
    const [memory, setMemory] = useState<{
        source: DashboardConfigurationSnapshot
        drafts: number
        start: string
        view: DashboardConfigurationSnapshot
        missing: string[]
    }>()
    // A row removed from the snapshot stays while one of its forms holds an unsaved edit, and goes when the last of them ends.
    // Rows of pages that left the loaded window are not kept as removed definitions
    const retention = state.remote
        ? memory?.source === state.remote && (!memory.missing.length || memory.drafts === drafts)
            ? memory
            : {
                  source: state.remote,
                  drafts,
                  start: state.start,
                  ...preserveRemovedDefinitions(
                      state.remote,
                      memory?.start === state.start ? memory.view : undefined,
                      (row) => hasRowDraft(scope, row),
                  ),
              }
        : undefined
    if (retention && retention !== memory) setMemory(retention)
    const common = {
        connected: props.connected && !state.error && !state.loadingPage,
        userId: props.userId,
        catalog: props.catalog,
        catalogLoading: props.catalogLoading,
        catalogError: props.catalogError,
        defaultOwnerId: props.catalog?.ownerId,
        loadPage: state.loadPage,
        loadingPage: state.loadingPage,
        templates: props.templates,
        templatesLoading: props.templatesLoading,
        templatesError: props.templatesError,
        templatesHasMore: props.templatesHasMore,
        loadTemplatesPage: props.loadTemplatesPage,
        removedDefinitions: retention?.missing,
        openSection: props.openSection,
        prefix: props.prefix ?? checklist?.prefix,
        greetingTask,
        openGreetingTask: props.openSection
            ? (destination: "publishing" | "greetings", task: GreetingTask) => {
                  greetingTasks.set(client, { session, serverId, section: destination, task })
                  const id =
                      task.route === "welcome"
                          ? "welcome-in-a-channel"
                          : task.route === "dm"
                            ? "welcome-by-direct-message"
                            : "goodbye"
                  props.openSection?.(destination, destination === "greetings" ? "form-" + id : undefined)
              }
            : undefined,
        previewConnection: ["greetings", "publishing", "schedules"].includes(section)
            ? { client, sessionToken }
            : undefined,
        checklist: checklist?.data,
    }
    function queue<F extends DashboardConfigurationFamily>(family: F): ConfigurationQueue<F> {
        return (
            operation: DashboardConfigurationOperationMap[F],
            expectedConfigRevision: number,
            requestId: string,
            expectedBase?: Record<string, unknown>,
            expectedFieldRevs?: Record<string, number>,
        ) =>
            client.action(dashboardApi.queueConfiguration, {
                sessionToken,
                serverId,
                family,
                operation,
                expectedConfigRevision,
                requestId,
                ...(expectedBase ? { expectedBase } : {}),
                ...(expectedFieldRevs ? { expectedFieldRevs } : {}),
            } as DashboardConfigurationRequest)
    }
    // An applied change shows in the settings themselves. Only what waits or failed is worth a word
    const waiting = retention?.view.jobs.filter((job) => job.state !== "applied").slice(0, 3) ?? []
    const remote = retention?.view,
        { component: Form, failed, retry } = forms.use(formOf(section))
    return (
        <div className="role-section">
            {state.error && (
                <p className="notice error" role="alert">
                    Live configuration is unavailable. Your draft is kept. Refresh sign-in or check server permission
                    before saving
                </p>
            )}
            {remote && !Form && failed ? (
                <section className="panel">
                    <p className="notice error" role="alert">
                        <span>This section could not be loaded. Check your connection</span>
                        <button type="button" className="secondary" onClick={retry}>
                            Try again
                        </button>
                    </p>
                </section>
            ) : (
                (!remote || !Form) && !state.error && <SectionSkeleton label={`Loading ${sectionNames[section]}…`} />
            )}
            {retention?.missing.length ? (
                <div className="notice" role="alert">
                    {identitiesOf(configurationSections[section].family) ? (
                        <p>Some items are not on this page anymore. Your drafts stay below to copy</p>
                    ) : (
                        <p>
                            Items were removed. Their forms and drafts are kept below for copying, with saves disabled
                        </p>
                    )}
                    <button
                        type="button"
                        className="secondary"
                        onClick={() => {
                            if (scope) for (const row of retention.missing) clearRowDrafts(scope, row)
                            if (state.remote)
                                setMemory({
                                    source: state.remote,
                                    drafts,
                                    start: state.start,
                                    view: state.remote,
                                    missing: [],
                                })
                        }}
                    >
                        Dismiss
                    </button>
                </div>
            ) : null}
            {state.skipped.map((collection) => (
                <p className="notice" role="status" key={collection}>
                    <span>
                        Showing the latest {PAGE_WINDOW} pages of {collection}. Drafts on earlier pages are kept
                    </span>
                    <button
                        type="button"
                        className="secondary"
                        disabled={state.loadingPage}
                        onClick={() => state.firstPages(collection)}
                    >
                        Show {collection} from the start
                    </button>
                </p>
            ))}
            {remote && Form && (
                <ConfigurationFreshContext.Provider value={state.fresh}>
                    <Form
                        {...common}
                        remote={remote as ConfigSectionProps<SectionFamily>["remote"]}
                        queue={queue(remote.family as SectionFamily)}
                        gameAlerts={section === "freegames"}
                        kind={section === "auto" ? "auto" : "custom"}
                        refreshCatalog={props.refreshCatalog}
                    />
                </ConfigurationFreshContext.Provider>
            )}
            {/* Managers use the member page too, once the feature is on */}
            {remote?.family === "voice" && remote.data.generators.length > 0 && (
                <ManagerVoiceRoom
                    client={client}
                    sessionToken={sessionToken}
                    serverId={serverId}
                    connected={props.connected}
                />
            )}
            {remote?.family === "rolepicker" && remote.data.settings.enabled && (
                <ManagerRolePicker
                    client={client}
                    sessionToken={sessionToken}
                    serverId={serverId}
                    connected={props.connected}
                />
            )}
            {remote?.family === "showcase" && remote.data.settings.enabled && (
                <LazyMemberPanel
                    feature="showcase"
                    client={client}
                    sessionToken={sessionToken}
                    serverId={serverId}
                    connected={props.connected}
                />
            )}
            {remote?.family === "profile" && remote.data.settings.enabled && (
                <LazyMemberPanel
                    feature="profile"
                    client={client}
                    sessionToken={sessionToken}
                    serverId={serverId}
                    connected={props.connected}
                />
            )}
            {waiting.length > 0 && (
                <section className="notice" aria-label="Changes on their way">
                    {waiting.map((job) => (
                        <p key={job.id}>
                            <JobStatus state={job.state} error={job.error} />
                        </p>
                    ))}
                </section>
            )}
        </div>
    )
}
