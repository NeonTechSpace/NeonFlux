import type { BackupConfigFamily } from "@neonflux/contracts/backup"
import type { MentionNames } from "./mentions"
import { capital } from "./change-table"
import { sectionNames } from "./dashboard-location"
import { mentionText } from "./mentions"

/** What the parts of a backup and of a settings file are called, with the names of their pages. A part that is one of several, such as a
 *  filter, has a name of its own */
export const settingNames: Record<BackupConfigFamily, string> = {
    moderation: sectionNames.moderation,
    responses: "Custom commands and automatic replies",
    response: "Answer",
    automod: "Filter",
    publishing: sectionNames.publishing,
    draft: "Saved message",
    roles: "Roles on joining, by reaction and verification",
    panel: "Message with roles",
    greetings: sectionNames.greetings,
    tickets: sectionNames.tickets,
    ticketCategory: "Ticket category",
    leveling: sectionNames.leveling,
    milestones: sectionNames.milestones,
    milestoneRoute: "Celebration",
    suggestions: sectionNames.suggestions,
    cleanup: sectionNames.cleanup,
    cleanupPolicy: "Cleaned channel",
    metadata: sectionNames.logs,
    events: sectionNames.events,
    event: "Event",
    schedules: sectionNames.schedules,
    schedule: "Scheduled message",
    general: "Prefix, reply style and nickname",
    analytics: sectionNames.analytics,
    voiceGenerator: "Channel that opens rooms",
    lfg: sectionNames.lfg,
    rolepicker: sectionNames.rolepicker,
    access: "Who may use member pages",
    temproles: sectionNames.temproles,
    onboarding: sectionNames.onboarding,
    sticky: "Sticky message",
    commandRule: "Who may use a command",
    alerts: sectionNames.alerts,
    lockdown: sectionNames.lockdown,
    antinuke: sectionNames.antinuke,
    helpdesk: sectionNames.helpdesk,
    helpdeskAnswer: "Ready answer",
    showcase: sectionNames.showcase,
    profile: sectionNames.profile,
    youtube: sectionNames.youtube,
    twitch: sectionNames.twitch,
    counters: sectionNames.counters,
    counter: "Counter",
    boards: sectionNames.boards,
    board: "Board",
    feeds: "Bluesky, X and free games",
}
// These belong to one channel, whose name says more than its ID
const channelSettings: Partial<Record<BackupConfigFamily, string>> = {
    cleanupPolicy: "Cleanup in",
    voiceGenerator: "Rooms opened by",
    sticky: "Sticky message in",
    counter: "Counter in",
}
const accessNames: Partial<Record<string, string>> = {
    rolepicker: "Who may use the role picker",
    showcase: "Who may post showcases",
    profile: "Who may have a profile",
}
/** One part by its name, with what tells it from others of its kind. id is that part's own name or channel, or its kind when there is one */
export function settingName(family: string, id: string, names?: MentionNames) {
    const kind = family as BackupConfigFamily,
        channel = channelSettings[kind]
    if (channel) return `${channel} ${mentionText(`<#${id}>`, names)}`
    if (family === "access") return accessNames[id] ?? `${capital(id)} access`
    const name = settingNames[kind] ?? capital(family)
    return id === family ? name : `${name} ${id}`
}
const leftOut: Record<string, string> = {
    "roles.reservations": "Roles reserved for single people",
    "antinuke.trustedIds": "Trusted accounts of Anti-nuke",
}
/** What a settings file leaves out because it is about single people, by the words of its page */
export const leftOutName = (key: string) => {
    const [family = "", field = ""] = key.split(".")
    return leftOut[key] ?? `${settingNames[family as BackupConfigFamily] ?? capital(family)}: ${field}`
}
