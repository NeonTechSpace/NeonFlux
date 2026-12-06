export const navigation = [
    [
        "Basics",
        [
            ["general", "General"],
            ["presets", "Setup presets"],
            ["sidebar", "Dashboard link"],
            ["structure", "Server structure"],
            ["custom", "Custom commands"],
            ["auto", "Autoresponders"],
        ],
    ],
    [
        "Moderation",
        [
            ["moderation", "Moderation and safety"],
            ["alerts", "Security alerts"],
            ["lockdown", "Server-wide lockdown"],
            ["antinuke", "Anti-nuke"],
            ["jail", "Jail"],
            ["rights", "Bot-only staff rights"],
            ["private", "Private cases"],
            ["cleanup", "Message cleanup"],
            ["logs", "Channel logs"],
        ],
    ],
    [
        "Roles",
        [
            ["reaction", "Reaction roles"],
            ["autorole", "Autorole"],
            ["verification", "Verification"],
            ["rolepicker", "Role picker"],
            ["temproles", "Temporary roles"],
            ["onboarding", "Newcomer checklist"],
            ["memberlist", "Member list order"],
        ],
    ],
    [
        "Messaging",
        [
            ["messages", "Messages"],
            ["sticky", "Sticky messages"],
            ["publishing", "Drafts and templates"],
            ["greetings", "Greetings"],
            ["schedules", "Schedules"],
            ["youtube", "YouTube alerts"],
            ["twitch", "Twitch alerts"],
            ["feeds", "Bluesky and X feeds"],
        ],
    ],
    [
        "Community",
        [
            ["tickets", "Tickets"],
            ["helpdesk", "Help desk"],
            ["showcase", "Showcases"],
            ["profile", "Profiles"],
            ["leveling", "Leveling"],
            ["milestones", "Milestones"],
            ["suggestions", "Suggestions"],
            ["events", "Events"],
            ["counters", "Counter channels"],
            ["boards", "Boards"],
            ["reminders", "Personal reminders"],
            ["giveaways", "Giveaways"],
            ["voice", "Temporary voice"],
            ["lfg", "Looking for group"],
            ["commandrules", "Command rules"],
        ],
    ],
    [
        "Insights",
        [
            ["analytics", "Analytics"],
            ["recovery", "Recovery inbox"],
            ["audit", "Audit log"],
            ["backup", "Backup restore"],
            ["export", "Server export"],
            ["templates", "Settings templates"],
            ["mcp", "MCP access"],
        ],
    ],
] as const satisfies ReadonlyArray<readonly [string, ReadonlyArray<readonly [string, string]>]>

/** Every section is the overview or a navigation entry */
export type SectionId = "overview" | (typeof navigation)[number][1][number][0]

export type NavigationGroup = (typeof navigation)[number][0]

const sectionIds: readonly SectionId[] = ["overview", ...navigation.flatMap(([, items]) => items.map(([id]) => id))]

export const isSectionId = (value: unknown): value is SectionId =>
    typeof value === "string" && (sectionIds as readonly string[]).includes(value)

export const sectionNames: Record<SectionId, string> = Object.fromEntries([
    ["overview", "Overview"],
    ...navigation.flatMap(([, items]): ReadonlyArray<readonly [string, string]> => items),
]) as Record<SectionId, string>

export const sectionGroups: Record<Exclude<SectionId, "overview">, NavigationGroup> = Object.fromEntries(
    navigation.flatMap(([group, items]) => items.map(([id]) => [id, group] as const)),
) as Record<Exclude<SectionId, "overview">, NavigationGroup>

export const sectionDescriptions: Record<Exclude<SectionId, "overview">, string> = {
    general: "Command prefix, reply style, and bot nickname for this server",
    presets: "Turn on a starter bundle of community or safety features at once",
    sidebar: "Pin a direct link to this dashboard inside the server channel list",
    structure: "Rename and reorder categories and channels from one tree view",
    custom: "Create custom chat commands that reply with saved text or embeds",
    auto: "Reply automatically when messages match chosen words or phrases",
    moderation: "Moderation actions, spam filters, link checks, and raid protection",
    alerts: "Send security alerts and raid notices to a chosen staff channel",
    lockdown: "Freeze channels quickly during raids and unlock them afterward",
    antinuke: "Stop sudden mass deletions, bans, or channel changes automatically",
    jail: "Move rule-breaking members into a private review channel with staff",
    rights: "Grant rate-limited bot moderation commands without full server permissions",
    private: "Review private moderation cases, warnings, notes, and member appeals",
    cleanup: "Bulk-delete messages and schedule recurring channel cleanup rules",
    logs: "Route moderation, message, member, and server events to log channels",
    reaction: "Let members pick roles by clicking emoji reactions on a message",
    autorole: "Assign starter roles automatically when new members join the server",
    verification: "Gate new members behind rules checks or an interactive challenge",
    rolepicker: "Offer a self-service web page where members choose their roles",
    temproles: "Grant roles that expire and get removed automatically on schedule",
    onboarding: "Guide newcomers through rules, role pickers, and starter channels",
    memberlist: "Reorder separately displayed roles in the server member sidebar",
    messages: "Compose, preview, send, and edit rich messages in any channel",
    sticky: "Keep an important notice pinned at the bottom of active channels",
    publishing: "Save reusable message drafts and templates for announcements and routes",
    greetings: "Welcome new members, send DMs, and post farewell notes",
    schedules: "Send recurring or one-off scheduled posts to chosen channels",
    youtube: "Post alerts automatically when tracked YouTube channels upload videos",
    twitch: "Announce automatically when tracked Twitch streamers go live",
    feeds: "Share new posts from tracked Bluesky and X accounts in channels",
    tickets: "Private support channels with categories, panels, and transcripts",
    helpdesk: "Answer forum questions faster with saved replies and staff triage",
    showcase: "Let members share projects and links in a moderated showcase channel",
    profile: "Give members customizable server profile cards and bio pages",
    leveling: "Reward active members with message XP, levels, and role rewards",
    milestones: "Celebrate opt-in member birthdays and join anniversaries automatically",
    suggestions: "Collect member ideas with voting and staff status updates",
    events: "Schedule community events with RSVPs, reminders, and recurring dates",
    counters: "Display live member or channel counts in locked status channels",
    boards: "Highlight popular messages once they reach a chosen reaction count",
    reminders: "Let members set personal timed reminders in chat or DMs",
    giveaways: "Run timed giveaways with automatic winner picks and rerolls",
    voice: "Create temporary voice rooms on demand and clean them up afterward",
    lfg: "Help members form groups for games or activities with seat limits",
    commandrules: "Limit which channels or roles can use specific bot commands",
    analytics: "View member joins, leaves, and channel message activity over time",
    recovery: "Review stopped tasks, permission issues, and failed bot actions",
    audit: "Inspect a history of setting changes made in chat or this dashboard",
    backup: "Create configuration snapshots and restore settings with a preview",
    export: "Download a portable copy of server settings and stored records",
    templates: "Export and import portable settings templates across servers",
    mcp: "Connect AI assistants to read or update selected server settings",
}

export const isServerId = (value: unknown): value is string =>
    typeof value === "string" && /^[1-9]\d{0,18}$/.test(value)

export const AUTH_ERRORS = ["state", "denied", "configuration", "unavailable"] as const
export type AuthError = (typeof AUTH_ERRORS)[number]
const authErrorSet = new Set<string>(AUTH_ERRORS)
export const parseAuthError = (value: unknown): AuthError | undefined =>
    typeof value === "string" && authErrorSet.has(value) ? (value as AuthError) : undefined

/** Where the dashboard is, read from the page path so every server and section has its own link.
 *  Single-server mode needs no server, and the overview is the section when none is named */
export interface DashboardLocation {
    server?: string | undefined
    section?: SectionId | undefined
}

/** Parses legacy query parameters on `/` so older links redirect cleanly to path routes */
export function dashboardSearch(search: Record<string, unknown>): DashboardLocation {
    return {
        server: isServerId(search.server) ? search.server : undefined,
        section: isSectionId(search.section) && search.section !== "overview" ? search.section : undefined,
    }
}

export function dashboardHref(location: DashboardLocation): string {
    const server = isServerId(location.server) ? location.server : undefined
    const section = isSectionId(location.section) && location.section !== "overview" ? location.section : undefined
    if (server && section) return `/servers/${server}/${section}`
    if (server) return `/servers/${server}`
    if (section) return `/${section}`
    return "/"
}

export function dashboardLocationFromPath(pathname: string): DashboardLocation | undefined {
    if (pathname === "/") return {}
    if (!pathname.startsWith("/") || pathname.startsWith("//") || pathname.includes("\\")) return undefined
    const segments = pathname.slice(1).split("/")
    if (segments.some((segment) => !segment)) return undefined
    if (segments.length === 1) {
        const [section] = segments
        if (!isSectionId(section)) return undefined
        return { section: section === "overview" ? undefined : section }
    }
    if (segments[0] === "servers" && segments.length === 2) {
        const server = segments[1]
        return isServerId(server) ? { server } : undefined
    }
    if (segments[0] === "servers" && segments.length === 3) {
        const [, server, section] = segments
        if (!isServerId(server) || !isSectionId(section)) return undefined
        return { server, section: section === "overview" ? undefined : section }
    }
    return undefined
}
