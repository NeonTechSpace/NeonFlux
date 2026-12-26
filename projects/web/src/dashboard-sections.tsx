import type { ConvexReactClient } from "convex/react"
import type { ComponentType, MouseEvent } from "react"
import { memo, useEffect, useState } from "react"
import type { DashboardCatalog, DashboardMemberFeature } from "@neonflux/backend/dashboard-contracts"
import { isSectionId, navigation, sectionNames, type AreaId, type SectionId } from "./dashboard-location"
import type { ConnectionStatus } from "./live-client"
import { OverviewSection } from "./overview"
import { reloadForRelease } from "./release-reload"

export { isSectionId, navigation, sectionNames, type SectionId }
export const sectionIcons: Record<SectionId, string> = {
    overview: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
    general: "M4 6h9M17 6h3M15 4v4M4 12h3M11 12h9M9 10v4M4 18h11M19 18h1M17 16v4",
    custom: "M4 17l6-5-6-5M12 19h8",
    auto: "M13 2L4 14h7l-1 8 9-12h-7z",
    moderation: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z",
    reports: "M5 21V4M5 4h13l-3 4.5 3 4.5H5",
    links: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
    private: "M6 11h12v10H6zM8 11V8a4 4 0 0 1 8 0v3M12 15v2",
    cleanup: "M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6",
    logs: "M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01",
    reaction: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01",
    autorole: "M15 20c0-3-2.5-5-6-5s-6 2-6 5M9 12a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM19 8v6M16 11h6",
    verification: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM8 12l3 3 5-6",
    rolepicker: "M10 6h10M10 12h10M10 18h10M4 6l1.5 1.5L8 5M4 12l1.5 1.5L8 11M4 18l1.5 1.5L8 17",
    temproles: "M7 3h10M7 21h10M8 3c0 5 8 4 8 9s-8 4-8 9M16 3c0 5-8 4-8 9s8 4 8 9",
    onboarding: "M9 6h11M9 12h11M9 18h11M4 6l1 1 2-2M4 12l1 1 2-2M4 18h2",
    presets: "M4 4h7v7H4zM13 13h7v7h-7zM14.5 4.5l5 5M19.5 4.5l-5 5M4.5 14.5h6v6h-6z",
    messages: "M4 5h16v11H9l-5 4z",
    publishing: "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6",
    greetings: "M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1",
    schedules: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM12 7v5l3 2",
    youtube: "M3 7a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3zM10 9l5 3-5 3z",
    twitch: "M4 4h16v11l-4 4h-4l-3 3v-3H4V4zm6 4v4m5-4v4",
    counters: "M4 5h16v14H4zM9 9v6M9 9l-2 2M14 9h3v3h-3v3h3",
    boards: "M12 4l2.5 5 5.5.8-4 3.9.9 5.5-4.9-2.6-4.9 2.6.9-5.5-4-3.9 5.5-.8z",
    reminders: "M12 3a6 6 0 0 0-6 6c0 6-2 8-2 8h16s-2-2-2-8a6 6 0 0 0-6-6zM10 21h4",
    giveaways: "M4 11h16v10H4zM3 7h18v4H3zM12 7v14M12 7c-1-4-6-4-6-1 0 2 3 1 6 1zM12 7c1-4 6-4 6-1 0 2-3 1-6 1z",
    freegames: "M5 6h14l3 11-2 2-5-4H9l-5 4-2-2zM6 10h4M8 8v4M16 11h.1M18 9h.1",
    feeds: "M5 19a1 1 0 1 0 0.01 0zM4 12a8 8 0 0 1 8 8M4 5a15 15 0 0 1 15 15",
    tickets: "M3 7h18v3a2 2 0 0 0 0 4v3H3v-3a2 2 0 0 0 0-4zM14 7v10",
    leveling: "M3 17l6-6 4 4 8-8M15 7h6v6",
    milestones: "M5 21V4M5 4h11l-2 4 2 4H5",
    showcase: "M4 5h16v14H4zM4 15l5-5 4 4 3-3 4 4M15 9h.01",
    profile: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 3.5-6 8-6s8 2 8 6",
    suggestions: "M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5c.7.7 1 1.5 1 2.5h6c0-1 .3-1.8 1-2.5A6 6 0 0 0 12 3z",
    events: "M4 6h16v15H4zM4 10h16M8 3v5M16 3v5",
    voice: "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3",
    commandrules: "M4 6h16M4 12h10M4 18h6M17 15l2 2 3-4",
    lfg: "M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM16 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM2 20c0-3 2.5-5 6-5s6 2 6 5M14 15.5c.6-.3 1.3-.5 2-.5 3.5 0 6 2 6 5",
    analytics: "M4 20h16M6 20v-6M11 20V6M16 20v-9",
    audit: "M9 3h6v4H9zM7 5H5v16h14V5h-2M8 12h8M8 16h5",
    export: "M12 3v12M7 10l5 5 5-5M5 21h14",
    templates: "M8 4h11v12H8zM5 8v12h11M11 8h5M11 12h5",
    sticky: "M5 4h14v16H5zM8 16h8M8 12h8",
    structure: "M4 4h7v4H4zM8 8v11h5M8 13h5M13 11h7v4h-7zM13 17h7v4h-7z",
    sidebar: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
    memberlist: "M8 6h12M8 12h12M8 18h12M3 8l2-2 2 2M3 16l2 2 2-2",
    alerts: "M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4",
    lockdown: "M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3",
    antinuke: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 9l6 6M15 9l-6 6",
    jail: "M5 4h14v16H5zM9 4v16M12 4v16M15 4v16",
    rights: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4",
    helpdesk: "M4 5h16v11H9l-5 4zM9 9h6M9 12h4",
    recovery: "M4 12a8 8 0 1 0 2.3-5.7M4 4v4h4M12 8v4l3 2",
    backup: "M4 7h16v13H4zM4 7l2-3h12l2 3M9 12h6",
    mcp: "M12 3v4M12 17v4M4.9 6.5l3.5 2M15.6 15.5l3.5 2M19.1 6.5l-3.5 2M8.4 15.5l-3.5 2M12 9a3 3 0 1 0 0 6 3 3 0 1 0 0-6z",
}
export const Icon = memo(function Icon({ path }: { path: string }) {
    return (
        <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
            <path d={path} />
        </svg>
    )
})

/** What every section receives. Each section owns its live subscriptions, so only the open section is subscribed */
export interface SectionProps {
    turnstileSiteConfigured?: boolean
    section: SectionId
    client: ConvexReactClient
    sessionToken: string
    serverId: string
    userId: string
    connected: boolean
    connectionStatus?: ConnectionStatus | undefined
    catalog?: DashboardCatalog | undefined
    catalogLoading: boolean
    catalogError: boolean
    refreshCatalog: () => void
    /** Whether the bot serves several servers, so a DM command names its server. Pages that print DM commands read it */
    multi?: boolean
    /** The link to another section of the same server, and navigation to it */
    sectionHref: (section: SectionId) => string
    openSection: (section: SectionId, target?: string) => void
    /** The props of a link to an area's own page */
    openArea?: (area: AreaId) => { href: string; onClick: (event: MouseEvent) => void }
    openSearch?: (() => void) | undefined
    searchKey?: string | undefined
}
type Section = ComponentType<SectionProps>
// Sections load their code the first time they open. Each configuration section kicks off configuration-section and
// its inner form bundle in parallel using the same module specifiers as configuration-section so Vite shares chunks
const configFormModules = {
    custom: () => import("./response-settings"),
    auto: () => import("./response-settings"),
    moderation: () => import("./safety-settings"),
    publishing: () => import("./publishing-settings"),
    greetings: () => import("./greeting-settings"),
    tickets: () => import("./ticket-settings"),
    leveling: () => import("./community-settings"),
    milestones: () => import("./community-settings"),
    suggestions: () => import("./suggestion-settings"),
    cleanup: () => import("./cleanup-settings"),
    events: () => import("./calendar-settings"),
    schedules: () => import("./schedule-settings"),
    voice: () => import("./voice-settings"),
    lfg: () => import("./lfg-settings"),
    rolepicker: () => import("./role-picker-settings"),
    temproles: () => import("./temporary-role-settings"),
    onboarding: () => import("./onboarding-checklist"),
    presets: () => import("./preset-settings"),
    sticky: () => import("./sticky-settings"),
    sidebar: () => import("./sidebar-settings"),
    memberlist: () => import("./memberlist-settings"),
    alerts: () => import("./alerts-settings"),
    lockdown: () => import("./lockdown-settings"),
    antinuke: () => import("./antinuke-settings"),
    jail: () => import("./jail-settings"),
    rights: () => import("./rights-settings"),
    helpdesk: () => import("./helpdesk-settings"),
    showcase: () => import("./showcase-settings"),
    profile: () => import("./showcase-settings"),
    youtube: () => import("./youtube-settings"),
    twitch: () => import("./twitch-settings"),
    commandrules: () => import("./command-rules-settings"),
    freegames: () => import("./feed-settings"),
    feeds: () => import("./feed-settings"),
    links: () => import("./link-previews-settings"),
    reports: () => import("./report-settings"),
    counters: () => import("./counter-settings"),
    boards: () => import("./board-settings"),
    reminders: () => import("./reminder-settings"),
    giveaways: () => import("./giveaway-settings"),
} satisfies Partial<Record<SectionId, () => Promise<unknown>>>
type ConfigSectionId = keyof typeof configFormModules
const configurationFor =
    (id: ConfigSectionId): (() => Promise<Section>) =>
    () =>
        Promise.all([import("./configuration-section"), configFormModules[id]()]).then(async ([module]) => {
            await module.prefetchForm?.(id)
            return module.ConfigurationView as Section
        })
const roles = () => import("./role-settings").then((module) => module.RolesSection as Section)
const loaders: Record<SectionId, () => Promise<Section>> = {
    overview: () => Promise.resolve(OverviewSection),
    general: () => import("./general-settings").then((module) => module.GeneralSection),
    custom: configurationFor("custom"),
    auto: configurationFor("auto"),
    moderation: configurationFor("moderation"),
    cleanup: configurationFor("cleanup"),
    rolepicker: configurationFor("rolepicker"),
    temproles: configurationFor("temproles"),
    onboarding: configurationFor("onboarding"),
    presets: configurationFor("presets"),
    showcase: configurationFor("showcase"),
    profile: configurationFor("profile"),
    publishing: configurationFor("publishing"),
    greetings: configurationFor("greetings"),
    schedules: configurationFor("schedules"),
    tickets: configurationFor("tickets"),
    leveling: configurationFor("leveling"),
    milestones: configurationFor("milestones"),
    suggestions: configurationFor("suggestions"),
    events: configurationFor("events"),
    voice: configurationFor("voice"),
    commandrules: configurationFor("commandrules"),
    lfg: configurationFor("lfg"),
    sticky: configurationFor("sticky"),
    sidebar: configurationFor("sidebar"),
    memberlist: configurationFor("memberlist"),
    alerts: configurationFor("alerts"),
    lockdown: configurationFor("lockdown"),
    antinuke: configurationFor("antinuke"),
    jail: configurationFor("jail"),
    rights: configurationFor("rights"),
    helpdesk: configurationFor("helpdesk"),
    youtube: configurationFor("youtube"),
    twitch: configurationFor("twitch"),
    freegames: configurationFor("freegames"),
    feeds: configurationFor("feeds"),
    links: configurationFor("links"),
    reports: configurationFor("reports"),
    counters: configurationFor("counters"),
    boards: configurationFor("boards"),
    reminders: configurationFor("reminders"),
    giveaways: configurationFor("giveaways"),
    logs: () => import("./log-settings").then((module) => module.LogsSection),
    reaction: roles,
    autorole: roles,
    verification: roles,
    messages: () => import("./messages").then((module) => module.MessagesSection),
    analytics: () => import("./analytics-settings").then((module) => module.AnalyticsSection as Section),
    audit: () => import("./audit-log").then((module) => module.AuditLogSection),
    private: () => import("./private-cases").then((module) => module.PrivateCasesSection),
    recovery: () => import("./recovery-inbox").then((module) => module.RecoverySection),
    backup: () => import("./backup-restore").then((module) => module.BackupSection),
    structure: () => import("./structure-editor").then((module) => module.StructureSection),
    export: () => import("./server-export").then((module) => module.ServerExportSection),
    templates: () => import("./templates-settings").then((module) => module.TemplatesSettingsSection),
    mcp: () => import("./mcp-settings").then((module) => module.McpSection),
}
/** Components that load their code the first time they are used and stay loaded. Sections and configuration forms load this way */
export function lazyComponents<K extends string, C>(loaders: Record<K, () => Promise<C>>) {
    const loaded = new Map<K, C>()
    const load = (id: K) =>
        loaders[id]().then((component) => {
            loaded.set(id, component)
            return component
        })
    function use(id: K): { component?: C | undefined; failed: boolean; retry: () => void } {
        const [state, setState] = useState<{ id: K; failed: boolean; attempt: number }>({
            id,
            failed: false,
            attempt: 0,
        })
        const component = loaded.get(id)
        useEffect(() => {
            if (component) return
            let active = true
            // Code that is still missing on the second try is gone with a release, which a reload fixes
            void load(id)
                .catch(() => load(id))
                .then(
                    () => true,
                    async () => !active || (await reloadForRelease()),
                )
                .then((loading) => {
                    if (active) setState((current) => ({ ...current, id, failed: !loading }))
                })
            return () => {
                active = false
            }
        }, [id, component, state.attempt])
        return {
            component,
            failed: state.id === id && state.failed,
            retry: () => setState((current) => ({ id, failed: false, attempt: current.attempt + 1 })),
        }
    }
    return {
        loaded,
        load,
        use,
        preload: () => Promise.all((Object.keys(loaders) as K[]).map(load)).then(() => undefined),
    }
}
export interface MemberViewProps {
    client: ConvexReactClient
    sessionToken: string
    serverId: string
    connected: boolean
    connectionStatus?: ConnectionStatus | undefined
    title?: string
}
type MemberView = ComponentType<MemberViewProps>
const memberView = <C,>(component: C) => component as unknown as MemberView
/** Lazy member feature views shared between the member dashboard and manager configuration sections */
export const memberViews = lazyComponents<DashboardMemberFeature, MemberView>({
    rolepicker: () => import("./role-picker-member").then((module) => memberView(module.RolePickerMember)),
    showcase: () => import("./showcase-member").then((module) => memberView(module.ShowcaseMember)),
    profile: () => import("./profile-member").then((module) => memberView(module.ProfileMember)),
    voice: () => import("./voice-room-member").then((module) => memberView(module.VoiceRoomMember)),
    private: () => import("./private-cases").then((module) => memberView(module.PrivateCasesSection)),
})
export const preloadMemberViews = memberViews.preload
export const useMemberView = memberViews.use

const sections = lazyComponents(loaders)
sections.loaded.set("overview", OverviewSection)
/** Loads every section, member view and configuration form ahead of use, for tests that render without waiting */
export const preloadSections = () =>
    Promise.all([
        sections.preload(),
        memberViews.preload(),
        import("./configuration-section").then((module) => module.preloadForms()),
    ]).then(() => undefined)
/** Starts loading a section early, such as when its link gets focus */
export const prefetchSection = (id: SectionId) => {
    if (!sections.loaded.has(id)) {
        void sections.load(id).catch(() => {})
        return
    }
    if (id in configFormModules) {
        void configFormModules[id as ConfigSectionId]().catch(() => {})
        void import("./configuration-section").then((module) => module.prefetchForm?.(id)).catch(() => {})
    }
}
/** Props for a link to a section. A plain click navigates in place, while modified clicks keep the browser's own behavior */
export function sectionLink(id: SectionId, href: (section: SectionId) => string, open: (section: SectionId) => void) {
    return {
        href: href(id),
        onFocus: () => prefetchSection(id),
        onMouseEnter: () => prefetchSection(id),
        onClick: (event: {
            button: number
            metaKey: boolean
            ctrlKey: boolean
            shiftKey: boolean
            altKey: boolean
            preventDefault: () => void
        }) => {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
            event.preventDefault()
            open(id)
        },
    }
}
export const useSection = sections.use
