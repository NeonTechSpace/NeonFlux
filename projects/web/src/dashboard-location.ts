import { fuzzyOptions } from "./fuzzy.ts"
export const navigation = [
    [
        "Basics",
        [
            ["general", "General"],
            ["presets", "Setup presets"],
            ["structure", "Server structure"],
            ["sidebar", "Dashboard link"],
            ["custom", "Custom commands"],
            ["auto", "Autoresponders"],
            ["commandrules", "Command rules"],
        ],
    ],
    [
        "Moderation",
        [
            ["moderation", "Moderation and safety"],
            ["verification", "Verification"],
            ["antinuke", "Anti-nuke"],
            ["lockdown", "Server-wide lockdown"],
            ["alerts", "Security alerts"],
            ["jail", "Jail"],
            ["private", "Private cases"],
            ["rights", "Bot-only staff rights"],
            ["cleanup", "Message cleanup"],
            ["logs", "Channel logs"],
        ],
    ],
    [
        "Roles",
        [
            ["autorole", "Autorole"],
            ["reaction", "Reaction roles"],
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
            ["publishing", "Drafts and templates"],
            ["schedules", "Schedules"],
            ["sticky", "Sticky messages"],
            ["greetings", "Greetings"],
            ["youtube", "YouTube alerts"],
            ["twitch", "Twitch alerts"],
            ["freegames", "Free games"],
            ["feeds", "Bluesky and X feeds"],
        ],
    ],
    [
        "Community",
        [
            ["leveling", "Leveling"],
            ["profile", "Profiles"],
            ["milestones", "Milestones"],
            ["boards", "Boards"],
            ["showcase", "Showcases"],
            ["events", "Events"],
            ["giveaways", "Giveaways"],
            ["lfg", "Looking for group"],
            ["voice", "Temporary voice"],
            ["tickets", "Tickets"],
            ["helpdesk", "Help desk"],
            ["suggestions", "Suggestions"],
            ["reminders", "Personal reminders"],
            ["counters", "Counter channels"],
        ],
    ],
    [
        "Insights",
        [
            ["analytics", "Analytics"],
            ["audit", "Audit log"],
            ["recovery", "Recovery inbox"],
            ["backup", "Backup restore"],
            ["templates", "Settings templates"],
            ["export", "Server export"],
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
    const anchor = location.target && /^(?:form|preset)-[a-z0-9-]+$/.test(location.target) ? "#" + location.target : ""
    if (server && section) return `/servers/${server}/${section}` + anchor
    if (server) return `/servers/${server}`
    if (section) return `/${section}` + anchor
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

// A task can lead to a specific control. Server names are searched separately.
const tasks: Partial<Record<SectionId, readonly string[]>> = {
    overview: ["health", "setup", "permissions"],
    general: ["prefix", "reply style"],
    presets: ["starter kits", "safety baseline", "support desk"],
    moderation: ["mod"],
    private: ["appeals", "cases", "warnings", "notes"],
    rights: ["staff permissions"],
    alerts: ["invites", "webhooks", "impersonation"],
    antinuke: ["anti nuke", "mass bans"],
    verification: ["verify", "captcha", "rules gate"],
    cleanup: ["purge", "delete messages"],
    logs: ["logging", "log channel"],
    autorole: ["join roles", "starter roles"],
    reaction: ["emoji roles"],
    rolepicker: ["self roles", "choose roles"],
    onboarding: ["checklist"],
    greetings: ["welcome", "welcome message", "join message"],
    messages: ["send message", "message", "embed", "announce"],
    publishing: ["publish", "template", "draft", "saved messages"],
    schedules: ["schedule", "scheduled messages", "recurring posts"],
    auto: ["autoresponder", "auto reply", "triggers"],
    milestones: ["birthday", "birthdays", "anniversary"],
    leveling: ["xp", "rank", "levels", "rewards"],
    boards: ["starboard"],
    tickets: ["ticket", "support"],
    lfg: ["lfg"],
    voice: ["voice rooms", "join to create"],
    freegames: ["free games", "steam deals", "epic games", "steam", "freebies", "game deals", "free weekend"],
    feeds: ["bluesky", "twitter"],
    audit: ["history", "who changed"],
    recovery: ["failed jobs", "errors"],
    templates: ["import settings", "copy settings"],
    mcp: ["token", "tokens", "api key", "ai assistant"],
}

const taskTargets: Partial<Record<SectionId, Record<string, string>>> = {
    greetings: { "welcome dm": "direct-message-welcome-route", goodbye: "goodbye-route", farewell: "goodbye-route" },
    general: { nickname: "bot-nickname" },
    moderation: {
        automod: "automod-policy",
        spam: "automod-policy",
        filters: "automod-policy",
        "automod rules": "create-automod-rule",
        security: "security-policy",
        "raid protection": "security-policy",
        "alt guard": "alt-account-guard",
        probation: "new-member-probation",
        defcon: "defcon",
        watchlist: "add-watchlist-user",
        "warning limit": "warning-limit",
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
        const text = normalize([name, sectionGroups[id], ...aliases, sectionDescriptions[id]].join(" "))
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
