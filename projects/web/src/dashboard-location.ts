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

const sectionIds: readonly SectionId[] = ["overview", ...navigation.flatMap(([, items]) => items.map(([id]) => id))]

export const isSectionId = (value: unknown): value is SectionId =>
    typeof value === "string" && (sectionIds as readonly string[]).includes(value)

export const sectionNames: Record<SectionId, string> = Object.fromEntries([
    ["overview", "Overview"],
    ...navigation.flatMap(([, items]): ReadonlyArray<readonly [string, string]> => items),
]) as Record<SectionId, string>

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
