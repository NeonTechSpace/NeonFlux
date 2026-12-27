import { ownFeature, ownPath, type OwnFeature } from "@neonflux/contracts/own-pages"
import { fuzzyOptions } from "./fuzzy.ts"
/** The dashboard's map: five areas, each with a few features. A feature with several sections shows them as tabs */
export const areas = [
    {
        id: "protect",
        name: "Protect",
        features: [
            {
                name: "Moderation",
                tabs: [
                    ["moderation", "Rules"],
                    ["reports", "Reports"],
                    ["private", "Cases"],
                    ["rights", "Staff rights"],
                ],
            },
            {
                name: "Raid protection",
                tabs: [
                    ["antinuke", "Anti-nuke"],
                    ["lockdown", "Lockdown"],
                    ["alerts", "Alerts"],
                    ["jail", "Jail"],
                ],
            },
            { name: "Logs", tabs: [["logs", "Logs"]] },
            { name: "Cleanup", tabs: [["cleanup", "Cleanup"]] },
        ],
    },
    {
        id: "welcome",
        name: "Welcome",
        features: [
            {
                name: "Greetings",
                tabs: [["greetings", "Greetings"]],
            },
            {
                name: "Verification",
                tabs: [["verification", "Verification"]],
            },
            {
                name: "Roles",
                tabs: [
                    ["autorole", "On joining"],
                    ["reaction", "By reaction"],
                    ["rolepicker", "Role picker"],
                    ["temproles", "Temporary"],
                    ["memberlist", "Member list order"],
                ],
            },
            {
                name: "Newcomer checklist",
                tabs: [["onboarding", "Newcomer checklist"]],
            },
        ],
    },
    {
        id: "talk",
        name: "Talk",
        features: [
            {
                name: "Messages",
                tabs: [
                    ["messages", "Send"],
                    ["publishing", "Saved"],
                    ["schedules", "Scheduled"],
                    ["sticky", "Sticky"],
                ],
            },
            {
                name: "Commands",
                tabs: [
                    ["custom", "Custom commands"],
                    ["auto", "Automatic replies"],
                    ["commandrules", "Who may use what"],
                ],
            },
            {
                name: "Feeds",
                tabs: [
                    ["youtube", "YouTube"],
                    ["twitch", "Twitch"],
                    ["freegames", "Free games"],
                    ["feeds", "Bluesky and X"],
                    ["links", "Link previews"],
                ],
            },
            {
                name: "Support",
                tabs: [
                    ["tickets", "Tickets"],
                    ["helpdesk", "Help desk"],
                    ["suggestions", "Suggestions"],
                ],
            },
        ],
    },
    {
        id: "play",
        name: "Play",
        features: [
            { name: "Levels", tabs: [["leveling", "Levels"]] },
            {
                name: "Events",
                tabs: [
                    ["events", "Events"],
                    ["giveaways", "Giveaways"],
                    ["lfg", "Looking for group"],
                ],
            },
            {
                name: "Profiles",
                tabs: [
                    ["profile", "Profiles"],
                    ["milestones", "Birthdays and anniversaries"],
                ],
            },
            {
                name: "Highlights",
                tabs: [
                    ["boards", "Boards"],
                    ["showcase", "Showcases"],
                ],
            },
            { name: "Voice rooms", tabs: [["voice", "Voice rooms"]] },
            {
                name: "Counters and reminders",
                tabs: [
                    ["counters", "Counters"],
                    ["reminders", "Reminders"],
                ],
            },
        ],
    },
    {
        id: "run",
        name: "Run",
        features: [
            {
                name: "General",
                tabs: [
                    ["general", "General"],
                    ["sidebar", "Dashboard link"],
                ],
            },
            { name: "Presets", tabs: [["presets", "Presets"]] },
            {
                name: "Channels",
                tabs: [["structure", "Channels"]],
            },
            { name: "Statistics", tabs: [["analytics", "Statistics"]] },
            {
                name: "History",
                tabs: [
                    ["audit", "Changes"],
                    ["recovery", "Problems"],
                ],
            },
            {
                name: "Backups",
                tabs: [
                    ["backup", "Backups"],
                    ["templates", "Copy to a server"],
                    ["export", "Download"],
                ],
            },
            { name: "AI access", tabs: [["mcp", "AI access"]] },
        ],
    },
] as const satisfies readonly Area[]

export interface Feature {
    name: string
    tabs: ReadonlyArray<readonly [string, string]>
}
export interface Area {
    id: string
    name: string
    features: readonly Feature[]
}
export type AreaId = (typeof areas)[number]["id"]
type FeatureSection = (typeof areas)[number]["features"][number]["tabs"][number][0]

/** Every section is the overview or a tab of a feature */
export type SectionId = "overview" | FeatureSection
export type NavigationGroup = (typeof areas)[number]["name"]

/** The full name of each section, for search, links and messages that name a section outside its area */
export const sectionNames: Record<SectionId, string> = {
    overview: "Home",
    general: "General",
    presets: "Presets",
    structure: "Channels",
    sidebar: "Dashboard link",
    custom: "Custom commands",
    auto: "Automatic replies",
    commandrules: "Who may use commands",
    moderation: "Moderation",
    verification: "Verification",
    antinuke: "Anti-nuke",
    lockdown: "Lockdown",
    alerts: "Alerts",
    jail: "Jail",
    reports: "Reports",
    private: "Cases",
    rights: "Staff rights",
    cleanup: "Cleanup",
    logs: "Logs",
    autorole: "Roles on joining",
    reaction: "Roles by reaction",
    rolepicker: "Role picker",
    temproles: "Temporary roles",
    onboarding: "Newcomer checklist",
    memberlist: "Member list order",
    messages: "Send a message",
    publishing: "Saved messages",
    schedules: "Scheduled messages",
    sticky: "Sticky messages",
    greetings: "Greetings",
    youtube: "YouTube",
    twitch: "Twitch",
    freegames: "Free games",
    feeds: "Bluesky and X",
    links: "Link previews",
    leveling: "Levels",
    profile: "Profiles",
    milestones: "Birthdays and anniversaries",
    boards: "Boards",
    showcase: "Showcases",
    events: "Events",
    giveaways: "Giveaways",
    lfg: "Looking for group",
    voice: "Voice rooms",
    tickets: "Tickets",
    helpdesk: "Help desk",
    suggestions: "Suggestions",
    reminders: "Reminders",
    counters: "Counters",
    analytics: "Statistics",
    audit: "Changes",
    recovery: "Problems",
    backup: "Backups",
    templates: "Copy to a server",
    export: "Download your settings",
    mcp: "AI access",
}

/** Each area with its sections and their full names, in the order of the areas */
export const navigation = areas.map(
    ({ name, features }) =>
        [name, features.flatMap(({ tabs }) => tabs.map(([id]) => [id, sectionNames[id]] as const))] as const,
)

const sectionIds: readonly SectionId[] = ["overview", ...navigation.flatMap(([, items]) => items.map(([id]) => id))]

export const isSectionId = (value: unknown): value is SectionId =>
    typeof value === "string" && (sectionIds as readonly string[]).includes(value)
export const isAreaId = (value: unknown): value is AreaId => areas.some((area) => area.id === value)

const places = new Map(
    areas.flatMap((area) =>
        area.features.flatMap((feature) => feature.tabs.map(([id]) => [id as SectionId, { area, feature }] as const)),
    ),
)
/** The area and feature a section belongs to. The overview belongs to none */
export const placeOf = (id: SectionId) => places.get(id)

export const sectionGroups: Record<Exclude<SectionId, "overview">, NavigationGroup> = Object.fromEntries(
    navigation.flatMap(([group, items]) => items.map(([id]) => [id, group] as const)),
) as Record<Exclude<SectionId, "overview">, NavigationGroup>

/** Words the search finds a section by, besides its name and tasks. No page shows them */
const searchWords: Record<Exclude<SectionId, "overview">, string> = {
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
    reports: "Let members report a message to staff, who act on it with one reaction",
    links: "Answer posts with a link that shows its picture or video",
    private: "Review private moderation cases, warnings, notes, and member appeals",
    cleanup: "Bulk-delete messages and schedule recurring channel cleanup rules",
    logs: "Route moderation, message, member, and server events to log channels",
    reaction: "Let members pick roles by clicking emoji reactions on a message",
    autorole: "Assign starter roles automatically when new members join the server",
    verification: "Let members in once they accept the rules and pass a web check",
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
    freegames: "Post limited-time PC games from Steam and Epic Games Store with verified claim deadlines",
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

export const AUTH_ERRORS = ["state", "denied", "configuration", "unavailable", "busy", "address"] as const
export type AuthError = (typeof AUTH_ERRORS)[number]
const authErrorSet = new Set<string>(AUTH_ERRORS)
export const parseAuthError = (value: unknown): AuthError | undefined =>
    typeof value === "string" && authErrorSet.has(value) ? (value as AuthError) : undefined

/** Where the dashboard is, read from the page path so every server and section has its own link.
 *  Single-server mode needs no server, and the overview is the section when none is named */
export interface DashboardLocation {
    server?: string | undefined
    section?: SectionId | undefined
    /** An area's own page, while no section is open */
    area?: AreaId | undefined
    /** A page of the person who is signed in, such as their roles, while no section is open */
    own?: OwnFeature | undefined
    target?: string | undefined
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
    const area = !section && isAreaId(location.area) ? location.area : undefined
    const anchor = location.target && /^(?:form|preset)-[a-z0-9-]+$/.test(location.target) ? "#" + location.target : ""
    if (location.own) return `${server ? `/servers/${server}` : ""}/${ownPath(location.own)}`
    if (server && section) return `/servers/${server}/${section}` + anchor
    if (server) return `/servers/${server}` + (area ? `/${area}` : "")
    if (section) return `/${section}` + anchor
    if (area) return `/${area}`
    return "/"
}

export function dashboardLocationFromPath(pathname: string): DashboardLocation | undefined {
    if (pathname === "/") return {}
    if (!pathname.startsWith("/") || pathname.startsWith("//") || pathname.includes("\\")) return undefined
    const segments = pathname.slice(1).split("/")
    if (segments.some((segment) => !segment)) return undefined
    const own = segments.at(-2) === "me" ? ownFeature(segments.at(-1)) : undefined
    if (own && segments.length === 2) return { own }
    if (own && segments.length === 4 && segments[0] === "servers" && isServerId(segments[1]))
        return { server: segments[1], own }
    if (segments.length === 1) {
        const [section] = segments
        if (isAreaId(section)) return { area: section }
        if (!isSectionId(section)) return undefined
        return { section: section === "overview" ? undefined : section }
    }
    if (segments[0] === "servers" && segments.length === 2) {
        const server = segments[1]
        return isServerId(server) ? { server } : undefined
    }
    if (segments[0] === "servers" && segments.length === 3) {
        const [, server, section] = segments
        if (isServerId(server) && isAreaId(section)) return { server, area: section }
        if (!isServerId(server) || !isSectionId(section)) return undefined
        return { server, section: section === "overview" ? undefined : section }
    }
    return undefined
}

// A task can lead to a specific control. Server names are searched separately.
const tasks: Partial<Record<SectionId, readonly string[]>> = {
    overview: ["overview", "health", "setup", "permissions"],
    general: ["prefix", "reply style"],
    presets: ["setup presets", "starter kits", "safety baseline", "support desk"],
    moderation: ["moderation and safety", "mod", "ban", "kick", "warn", "mute", "timeout", "slowmode"],
    reports: ["member reports", "report", "flag a message"],
    links: ["embeds", "fix links", "previews", "tiktok", "instagram", "reddit"],
    private: ["private cases", "appeals", "cases", "warnings", "notes"],
    rights: ["bot-only staff rights", "staff permissions"],
    alerts: ["security alerts", "invites", "webhooks", "impersonation"],
    antinuke: ["anti nuke", "mass bans"],
    verification: ["verify", "captcha", "rules gate"],
    cleanup: ["message cleanup", "purge", "delete messages"],
    logs: ["channel logs", "logging", "log channel"],
    autorole: ["autorole", "join roles", "starter roles"],
    reaction: ["reaction roles", "emoji roles"],
    rolepicker: ["self roles", "choose roles"],
    onboarding: ["checklist"],
    greetings: ["welcome", "welcome message", "join message"],
    messages: ["messages", "send message", "message", "embed", "announce"],
    publishing: ["drafts and templates", "publish", "template", "draft", "saved messages"],
    schedules: ["schedules", "schedule", "scheduled messages", "recurring posts"],
    auto: ["autoresponders", "autoresponder", "auto reply", "triggers"],
    milestones: ["milestones", "birthday", "birthdays", "anniversary"],
    leveling: ["leveling", "xp", "rank", "levels", "rewards"],
    boards: ["starboard"],
    tickets: ["ticket", "support"],
    lfg: ["lfg"],
    voice: ["temporary voice", "voice rooms", "join to create"],
    freegames: ["free games", "steam deals", "epic games", "steam", "freebies", "game deals", "free weekend"],
    feeds: ["bluesky and x feeds", "bluesky", "twitter"],
    audit: ["audit log", "history", "who changed"],
    recovery: ["recovery inbox", "failed jobs", "errors"],
    templates: ["settings templates", "import settings", "copy settings"],
    mcp: ["mcp access", "token", "tokens", "api key", "ai assistant"],
    structure: ["server structure"],
    commandrules: ["command rules"],
    lockdown: ["server-wide lockdown"],
    youtube: ["youtube alerts"],
    twitch: ["twitch alerts"],
    reminders: ["personal reminders"],
    counters: ["counter channels"],
    analytics: ["analytics"],
    backup: ["backup restore"],
    export: ["server export"],
}

export const taskTargets: Partial<Record<SectionId, Record<string, string>>> = {
    greetings: { "welcome dm": "welcome-by-direct-message", goodbye: "goodbye", farewell: "goodbye" },
    general: { nickname: "bot-nickname" },
    moderation: {
        automod: "spam-and-link-filters",
        spam: "spam-and-link-filters",
        filters: "spam-and-link-filters",
        "automod rules": "new-filter",
        security: "join-checks",
        "raid protection": "join-checks",
        "alt guard": "signs-of-a-fake-account",
        probation: "the-first-minutes-of-a-new-member",
        defcon: "emergency-level",
        watchlist: "watch-someone",
        "warning limit": "how-many-warnings-are-too-many",
    },
}

const normalize = (text: string) =>
    text
        .normalize("NFC")
        .toLowerCase()
        .trim()
        .replace(/^[!/#]+/, "")
        .replace(/[-_\s]+/g, " ")
        .replace(/^(?:set up|create|add|send|enable|disable|edit|manage) (?:an? )?/, "")
export function taskTarget(id: SectionId, query: string): string | undefined {
    const targets = taskTargets[id],
        key = normalize(query)
    return targets && Object.hasOwn(targets, key) ? "form-" + targets[key] : undefined
}

export function searchSections(query: string): SectionId[] {
    const needle = normalize(query)
    if (!needle) return []
    const score = (id: SectionId) => {
        const name = normalize(sectionNames[id])
        if (id === needle || name === needle) return 0
        const aliases = [...(tasks[id] ?? []), ...Object.keys(taskTargets[id] ?? {})]
        if (aliases.includes(needle)) return 1
        if (name.startsWith(needle)) return 2
        if (
            (needle.length >= 3 ? name.includes(needle) : name.split(" ").some((word) => word.startsWith(needle))) ||
            aliases.some((task) => task.startsWith(needle))
        )
            return 3
        if (id === "overview" || needle.length < 3) return Infinity
        const text = normalize([name, sectionGroups[id], ...aliases, searchWords[id]].join(" "))
        if (needle.split(" ").every((word) => text.split(" ").some((part) => part.startsWith(word)))) return 4
        return Infinity
    }
    const matches = sectionIds.map((id) => ({ id, rank: score(id) })).filter(({ rank }) => Number.isFinite(rank))
    if (matches.length || needle.length < 3)
        return matches
            .sort((a, b) => a.rank - b.rank || sectionNames[a.id].localeCompare(sectionNames[b.id]))
            .map(({ id }) => id)
    // Only fall back to subsequences when no recognizable name or task matched
    return fuzzyOptions(
        sectionIds.map((id) => ({ id, name: sectionNames[id] })),
        needle,
    ).map(({ id }) => id as SectionId)
}

export function searchServers<T extends { id: string; name: string }>(servers: T[], query: string): T[] {
    const byId = new Map(servers.map((server) => [server.id, server]))
    return fuzzyOptions(servers, query).map(({ id }) => byId.get(id)!)
}

export const RECENT_TASKS_PREFIX = "neonflux.recent:"
export const recentTasksKey = (userId: string, serverId: string) => RECENT_TASKS_PREFIX + userId + ":" + serverId
export function readRecentTasks(userId: string, serverId: string): SectionId[] {
    try {
        const ids: unknown = JSON.parse(window.sessionStorage.getItem(recentTasksKey(userId, serverId)) ?? "[]")
        return Array.isArray(ids)
            ? ids
                  .filter(isSectionId)
                  .filter((id) => id !== "overview")
                  .slice(0, 4)
            : []
    } catch {
        return []
    }
}
