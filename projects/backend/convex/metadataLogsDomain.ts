import { AuditLogActions, ChannelType } from "@neontechspace/fluxerly/core"
import { Schema } from "effect"
import { cutText, Id, Int, List } from "@neonflux/contracts/common"
import {
    MetadataLogsContext,
    MetadataLogsEventInput,
    type MetadataLogsEvent,
    MetadataLogsBinding,
    type MetadataLogsEventType,
    metadataEventTitle,
    metadataLogContent as metadataContent,
    type MetadataLogsPresentation,
} from "@neonflux/contracts/metadata-logs"
import { decode, fail, integer } from "./validation.ts"
import { cleanupContext } from "./cleanupDomain.ts"

export function metadataContext(value: unknown, privateReport = false): MetadataLogsContext {
    const input = decode(MetadataLogsContext, value)
    if (input.channelType === ChannelType.DM) {
        if (!privateReport) fail(403, "Private context is only for private metadata reports")
        return { ...cleanupContext({ ...input, channelType: ChannelType.Text }), channelType: ChannelType.DM }
    }
    return cleanupContext(input)
}

export {
    METADATA_RETENTION,
    METADATA_DAY,
    METADATA_CAPACITY,
    METADATA_GRANT_MS,
    METADATA_SETTLE_MS,
    metadataCategories,
    metadataGroupCategories,
    auditActionCategory,
    metadataTypes,
    metadataEventTypes,
    metadataEventSelectors,
    metadataChangedFields,
    metadataLogContent as metadataContent,
} from "@neonflux/contracts/metadata-logs"
export const metadataPalette = {
    membership: [0x4ade80, 0x22c55e, 0x16a34a, 0x15803d],
    resources: [0x60a5fa, 0x3b82f6, 0x2563eb, 0x1d4ed8],
    messages: [0x22d3ee, 0x06b6d4, 0x0891b2, 0x0e7490],
    audit: [0xc084fc, 0xa855f7, 0x9333ea, 0x7e22ce],
    settings: [0xfbbf24, 0xf59e0b, 0xd97706, 0xb45309],
    operations: [0xfb7f6b, 0xf25d50, 0xdc443c, 0xb92f2d],
    security: [0xf472b6, 0xec4899, 0xdb2777, 0xbe185d],
    moderation: [0xf87171, 0xef4444, 0xdc2626, 0xb91c1c],
    voice: [0x34d399, 0x10b981, 0x059669, 0x047857],
} as const
const featureTitles: Record<string, string> = {
    prefix: "Prefix",
    replies: "Reply style",
    nickname: "Bot nickname",
    presets: "Presets",
    sidebar: "Dashboard link",
    responses: "Custom commands and automatic replies",
    moderation: "Moderation",
    alerts: "Alerts",
    cleanup: "Cleanup",
    logs: "Logs",
    roles: "Roles and verification",
    rolepicker: "Role picker",
    temproles: "Temporary roles",
    onboarding: "Newcomer checklist",
    memberlist: "Member list order",
    sticky: "Sticky messages",
    commandrules: "Command permissions",
    publishing: "Messages",
    greetings: "Greetings",
    schedules: "Scheduled messages",
    youtube: "YouTube",
    twitch: "Twitch",
    lockdown: "Lockdown",
    antinuke: "Anti-nuke",
    jail: "Jail",
    rights: "Staff rights",
    feeds: "Social feeds and free games",
    counters: "Counters",
    boards: "Boards",
    reminders: "Reminders",
    giveaways: "Giveaways",
    tickets: "Tickets",
    helpdesk: "Help desk",
    showcase: "Showcases",
    profile: "Profiles",
    leveling: "Levels",
    milestones: "Birthdays and anniversaries",
    suggestions: "Suggestions",
    events: "Events",
    voice: "Voice rooms",
    lfg: "Looking for group",
    links: "Link previews",
    analytics: "Statistics",
    structure: "Channels",
    mcp: "AI access",
}
const featureLabel = (feature?: string) =>
    feature ? (featureTitles[feature] ?? `${feature[0]!.toUpperCase()}${feature.slice(1)}`) : "Settings"
const clipTitle = (value: string) => (value.length > 256 ? `${cutText(value, 255)}…` : value)
// What a security record means for staff. NeonFlux acts only on the alerts whose action a server turned on
const securityNotes: Partial<Record<MetadataLogsEventType, string>> = {
    "invite-create": "About: the invite's channel",
    "invite-delete": "About: the invite's channel, when Fluxer names it",
    "invite-used": "About: the member who joined. By names the invite's creator when known",
    "bot-join": "A bot that is not marked expected joined. Mark it expected with the alerts command if you added it",
    "webhook-change":
        "A webhook that is not marked expected was created or changed. Mark it expected with the alerts command if it is yours",
    "privilege-change":
        "Changed names the dangerous permissions. About: the role, or the member and the roles they gained",
    impersonation: "About: the member, then the staff member or owner whose name theirs closely matches",
    "lockdown-change": "NeonFlux locked or restored the server's channels. The lockdown command shows them",
    "anti-nuke-incident":
        "About: the account anti-nuke reported. Changed names the response and its outcome. The anti-nuke command shows the incident",
    "jail-change":
        "NeonFlux set a jailed member back to the jail role, after a rejoin or after someone added other roles. About: the member. Changed names which, and its outcome",
    "bot-rights":
        "A staff member went over a limit of bot-only rights, or anti-nuke fired on them. About: the member. !mod rights status shows who is suspended",
    "alert-action":
        "NeonFlux acted on an alert because its action is turned on. Changed names the action and its outcome. Turn it off with the alerts command",
}
const POSITIVE_AUDIT_ACTIONS: readonly number[] = [
    AuditLogActions.ChannelCreate,
    AuditLogActions.ChannelOverwriteCreate,
    AuditLogActions.MemberBanRemove,
    AuditLogActions.BotAdd,
    AuditLogActions.RoleCreate,
    AuditLogActions.InviteCreate,
    AuditLogActions.WebhookCreate,
    AuditLogActions.EmojiCreate,
    AuditLogActions.MessagePin,
    AuditLogActions.StageInstanceCreate,
    AuditLogActions.StickerCreate,
    AuditLogActions.ThreadCreate,
]
const DESTRUCTIVE_AUDIT_ACTIONS: readonly number[] = [
    AuditLogActions.ChannelDelete,
    AuditLogActions.ChannelOverwriteDelete,
    AuditLogActions.MemberKick,
    AuditLogActions.MemberPrune,
    AuditLogActions.MemberBanAdd,
    AuditLogActions.MemberDisconnect,
    AuditLogActions.RoleDelete,
    AuditLogActions.InviteDelete,
    AuditLogActions.WebhookDelete,
    AuditLogActions.EmojiDelete,
    AuditLogActions.MessageDelete,
    AuditLogActions.MessageBulkDelete,
    AuditLogActions.StageInstanceDelete,
    AuditLogActions.StickerDelete,
    AuditLogActions.ThreadDelete,
]
export function metadataTone(event: MetadataLogsEvent): 0 | 1 | 2 | 3 {
    if (event.type === "audit-entry")
        return POSITIVE_AUDIT_ACTIONS.includes(event.auditAction!)
            ? 0
            : DESTRUCTIVE_AUDIT_ACTIONS.includes(event.auditAction!)
              ? 3
              : 2
    if (event.type === "gateway-discontinuity")
        return event.outcome === "reconnected" ? 0 : event.outcome === "disconnected" ? 3 : 1
    if (event.type === "member-remove" || event.type === "voice-leave") return 1
    if (event.type === "mod-case") {
        const action = event.details?.action
        if (
            action === "unban" ||
            action === "untimeout" ||
            action === "unjail" ||
            action === "unlock" ||
            action === "release"
        )
            return 0
        if (action === "ban" || action === "kick" || action === "quarantine" || action === "jail") return 3
        return 2
    }
    if (event.type === "mod-appeal") {
        const action = event.details?.action
        return action === "accepted" || action === "approved" ? 0 : action === "rejected" || action === "denied" ? 3 : 1
    }
    if (
        [
            "member-add",
            "voice-join",
            "role-create",
            "channel-create",
            "thread-create",
            "stage-create",
            "invite-create",
            "invite-used",
            "webhook-message-create",
        ].includes(event.type)
    )
        return 0
    if (
        [
            "role-delete",
            "channel-delete",
            "thread-delete",
            "stage-delete",
            "message-delete",
            "message-bulk-delete",
            "webhook-message-delete",
            "backend-failure",
            "admission-failure",
            "delivery-failure",
            "privilege-change",
        ].includes(event.type)
    )
        return 3
    return 2
}
export function metadataPresentation(
    recordNo: number,
    event: MetadataLogsEvent,
    serverId: string,
): MetadataLogsPresentation {
    const notes = [
        ...(event.parentChannelId !== undefined ? [`Parent channel: <#${event.parentChannelId}>`] : []),

        ...(securityNotes[event.type] ? [securityNotes[event.type]!] : []),
    ]
    const content = metadataContent(recordNo, event, serverId, notes)
    const d = event.details
    let title: string
    if (event.category === "settings" && d && (d.feature || d.summary || d.source)) {
        if (event.source.kind === "preset") title = `Bot Config · Preset applied: ${event.source.presetId}`
        else if (event.source.kind === "backup-restore") title = "Bot Config · Backup restored"
        else title = `Bot Config · ${featureLabel(d.feature)} · ${d.setting ?? "settings"}`
    } else if (event.type === "mod-case" && d) {
        const action = d.action ? `${d.action[0]!.toUpperCase()}${d.action.slice(1)}` : "Action"
        title = `Moderation · Case #${d.caseNo ?? recordNo}: ${action}`
    } else if (event.type === "mod-appeal" && d) {
        title = `Moderation · Appeal #${d.appealNo ?? recordNo}${d.caseNo ? ` (Case #${d.caseNo})` : ""}`
    } else {
        const label =
            event.auditAction !== undefined
                ? metadataEventTitle(`audit-entry:${event.auditAction}`)
                : event.type === "gateway-discontinuity" && event.outcome === "reconnected"
                  ? "Gateway reconnected"
                  : event.type === "gateway-discontinuity" && event.outcome === "disconnected"
                    ? "Gateway disconnected"
                    : metadataEventTitle(event.type)
        title = label
    }
    return {
        format: "embed-v1",
        embed: {
            title: clipTitle(title),
            description: content.slice(content.indexOf("\n") + 1),
            color: metadataPalette[event.category][metadataTone(event)],
        },
    }
}
/** How close together Fluxer's event, its audit entry and a moderation case about one change arrive */
export const METADATA_SAME_CHANGE_MS = 10000
/** How long the post of a change waits for the audit entry that names who made it, which usually comes within a second */
export const METADATA_AUDIT_WAIT_MS = 2500
// The audit actions that record what an event of Fluxer's shows. Message events are not here, since only they show the text
const eventAudits: Partial<Record<MetadataLogsEventType, readonly number[]>> = {
    "member-remove": [AuditLogActions.MemberKick, AuditLogActions.MemberBanAdd],
    "member-update": [AuditLogActions.MemberUpdate, AuditLogActions.MemberRoleUpdate],
    "role-create": [AuditLogActions.RoleCreate],
    "role-update": [AuditLogActions.RoleUpdate],
    "role-delete": [AuditLogActions.RoleDelete],
    "channel-create": [AuditLogActions.ChannelCreate],
    "channel-update": [
        AuditLogActions.ChannelUpdate,
        AuditLogActions.ChannelOverwriteCreate,
        AuditLogActions.ChannelOverwriteUpdate,
        AuditLogActions.ChannelOverwriteDelete,
    ],
    "channel-delete": [AuditLogActions.ChannelDelete],
    "thread-create": [AuditLogActions.ThreadCreate],
    "thread-update": [AuditLogActions.ThreadUpdate],
    "thread-delete": [AuditLogActions.ThreadDelete],
    "stage-create": [AuditLogActions.StageInstanceCreate],
    "stage-update": [AuditLogActions.StageInstanceUpdate],
    "stage-delete": [AuditLogActions.StageInstanceDelete],
    "server-update": [AuditLogActions.GuildUpdate],
}
const caseAudits: Record<string, number> = {
    kick: AuditLogActions.MemberKick,
    ban: AuditLogActions.MemberBanAdd,
    unban: AuditLogActions.MemberBanRemove,
    timeout: AuditLogActions.MemberUpdate,
    untimeout: AuditLogActions.MemberUpdate,
}
const overwriteAudit = (action: number | undefined) =>
    action === AuditLogActions.ChannelOverwriteCreate ||
    action === AuditLogActions.ChannelOverwriteUpdate ||
    action === AuditLogActions.ChannelOverwriteDelete
// The names an audit entry gives the values that events show under a name of their own
const auditFields: Record<string, readonly string[]> = {
    nickname: ["nick"],
    timeout: ["communication_disabled_until"],
    muted: ["mute"],
    deafened: ["deaf"],
    icon: ["icon", "icon_hash", "unicode_emoji"],
    banner: ["banner", "banner_hash"],
    splash: ["splash", "splash_hash"],
    slowmode: ["rate_limit_per_user"],
    parent: ["parent_id"],
    contentFilter: ["explicit_content_filter"],
    notifications: ["default_message_notifications"],
    owner: ["owner_id"],
    systemChannel: ["system_channel_id"],
    afkChannel: ["afk_channel_id"],
    tags: ["applied_tags", "applied_tag_ids"],
}
const auditField = (field: string) =>
    auditFields[field] ?? [field, field.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)]
/** What a record is about, for records whose change another record may show too */
export function metadataAbout(event: MetadataLogsEvent): string | undefined {
    if (event.type === "mod-case") return caseAudits[event.details?.action ?? ""] ? event.resourceIds[0] : undefined
    if (event.type !== "audit-entry")
        return eventAudits[event.type] && event.count === 1 ? event.resourceIds[0] : undefined
    // A permission entry's target is the role or member it is for, and its details name the channel
    if (overwriteAudit(event.auditAction))
        return /^<#(\d+)>$/.exec(event.details?.changes?.find((c) => c.field === "channel_id")?.after ?? "")?.[1]
    return Object.values(eventAudits).some((actions) => actions.includes(event.auditAction!)) ||
        event.auditAction === AuditLogActions.MemberBanRemove
        ? event.resourceIds[0]
        : undefined
}
/** Whether Fluxer's audit log may still say who made the change an event shows, so its post waits a moment for that */
export const metadataAwaitsAudit = (event: MetadataLogsEvent) =>
    event.type !== "audit-entry" && eventAudits[event.type] !== undefined && event.actor.kind === "unknown"
/**
 * Whether a record about the same thing shows all that another one does and who did it: An audit entry with every value the event
 * names, or a moderation case about what NeonFlux's own audit entry records
 */
export function metadataCovers(better: MetadataLogsEvent, other: MetadataLogsEvent, otherOwn: boolean) {
    if (better.type === "mod-case")
        return (
            otherOwn &&
            better.outcome !== "failed" &&
            other.type === "audit-entry" &&
            caseAudits[better.details?.action ?? ""] === other.auditAction
        )
    if (better.type !== "audit-entry" || better.actor.kind === "unknown") return false
    if (!eventAudits[other.type]?.includes(better.auditAction!)) return false
    if (overwriteAudit(better.auditAction)) return other.changedFields.every((field) => field === "overwrites")
    // Changed permissions of a channel have audit entries of their own, beside the one for its other values
    const recorded = new Set(better.details?.changes?.map((change) => change.field))
    return other.changedFields.every(
        (field) =>
            (field === "overwrites" && other.changedFields.length > 1) ||
            auditField(field).some((name) => recorded.has(name)),
    )
}
export const metadataNumber = (value: unknown) => decode(Int(1), value)
export const metadataIds = (value: unknown, max = 20): string[] =>
    decode(List(Id, max).check(Schema.makeFilter((v) => new Set(v).size === v.length)), value)
export function metadataEvent(value: unknown, internal = false): MetadataLogsEvent {
    const { originServerId: _origin, ...event } = decode(MetadataLogsEventInput, value)
    if ((event.category === "settings" || event.category === "moderation") && !internal)
        fail(400, "Invalid metadata event")
    integer(event.observedAt, Date.now() - 900000, Date.now() + 1000)
    if (event.source.kind === "member-add") {
        if (
            Date.parse(event.source.joinedAt) > event.observedAt + 1000 ||
            Date.parse(event.source.joinedAt) < event.observedAt - 900000
        )
            fail(400, "Membership source mismatch")
    }
    if (event.actor.kind === "audit" && event.source.kind !== "audit") fail(400, "Unproven metadata actor")
    return event
}
export function metadataSourceKey(e: MetadataLogsEvent) {
    return JSON.stringify([e.category, e.type, e.source])
}
export const metadataBinding = (value: unknown): MetadataLogsBinding => decode(MetadataLogsBinding, value)
