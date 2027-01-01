import { AuditLogActions, EmbedLimits, MessageLimits, links } from "@neontechspace/fluxerly/core"
import { Schema } from "effect"
import { Id, Int, InviteCode, IsoTime, List, Millis, Str, Token, origin } from "./common.ts"
import { CleanupContext } from "./cleanup.ts"

export const METADATA_RETENTION = 2592000000,
    METADATA_DAY = 86400000,
    METADATA_CAPACITY = 10000,
    METADATA_PAGE = 20,
    METADATA_WORK_PAGE = 25,
    METADATA_MAX_BATCH_EMBEDS = MessageLimits.embeds,
    METADATA_MAX_BATCH_CHARS = 5800,
    METADATA_GRANT_MS = 120000,
    METADATA_SETTLE_MS = 10000
/** Message text a record keeps per side: Fluxer's longest message, MAX_MESSAGE_LENGTH_PREMIUM, so no text is cut */
export const METADATA_TEXT = MessageLimits.content
export const metadataCategories = [
    "membership",
    "resources",
    "messages",
    "audit",
    "settings",
    "operations",
    "security",
    "moderation",
    "voice",
] as const
/** The eight grouped categories shown in the dashboard and new defaults: Bot & Staff (tier 1) and Server Activity (tier 2) */
export const metadataGroupCategories = [
    "settings",
    "moderation",
    "security",
    "operations",
    "messages",
    "membership",
    "resources",
    "voice",
] as const
/** Maps a Fluxer audit action number to its natural grouped category */
export function auditActionCategory(action: number): (typeof metadataGroupCategories)[number] {
    if (
        action === AuditLogActions.MemberKick ||
        action === AuditLogActions.MemberBanAdd ||
        action === AuditLogActions.MemberBanRemove
    )
        return "moderation"
    if (
        action === AuditLogActions.MemberPrune ||
        (action >= AuditLogActions.MemberUpdate && action <= AuditLogActions.BotAdd)
    )
        return "membership"
    if (action >= AuditLogActions.MessageDelete && action <= AuditLogActions.MessageUnpin) return "messages"
    return "resources"
}
export const metadataTypes = {
    membership: ["member-add", "member-update", "member-remove"],
    resources: [
        "role-create",
        "role-update",
        "role-delete",
        "channel-create",
        "channel-update",
        "channel-delete",
        "thread-create",
        "thread-update",
        "thread-delete",
        "stage-create",
        "stage-update",
        "stage-delete",
        "server-update",
    ],
    messages: [
        "message-update",
        "message-delete",
        "message-bulk-delete",
        "webhook-message-create",
        "webhook-message-update",
        "webhook-message-delete",
    ],
    audit: ["audit-entry"],
    settings: ["settings-change"],
    operations: ["backend-failure", "admission-failure", "delivery-failure", "gateway-discontinuity"],
    // Security alerts and invite logs, which the bot sends only for the alerts a server turned on
    security: [
        "invite-create",
        "invite-delete",
        "invite-used",
        "bot-join",
        "webhook-change",
        "privilege-change",
        "impersonation",
        "alert-action",
        "lockdown-change",
        "anti-nuke-incident",
        "jail-change",
        "bot-rights",
    ],
    moderation: ["mod-case", "mod-appeal"],
    voice: ["voice-join", "voice-leave", "voice-move", "voice-state"],
} as const
/** Every event type, in category order */
export const metadataEventTypes: readonly (typeof metadataTypes)[keyof typeof metadataTypes][number][] =
    metadataCategories.flatMap((category) => metadataTypes[category])
export const metadataChangedFields = {
    membership: ["roles", "nickname", "timeout", "pending", "username", "avatar", "banner", "muted", "deafened"],
    resources: [
        "name",
        "permissions",
        "position",
        "parent",
        "type",
        "topic",
        "privacyLevel",
        "slowmode",
        "icon",
        "owner",
        "archived",
        "locked",
        "tags",
        "color",
        "hoist",
        "mentionable",
        "nsfw",
        "bitrate",
        "userLimit",
        "overwrites",
        "banner",
        "splash",
        "systemChannel",
        "afkChannel",
        "afkTimeout",
        "verificationLevel",
        "contentFilter",
        "notifications",
        "mfaLevel",
    ],
    messages: ["update", "pinned", "flags"],
    audit: [],
    settings: [
        "manualModerationEnabled",
        "automodEnabled",
        "securityEnabled",
        "joinEnabled",
        "honeypotEnabled",
        "watchlistEnabled",
        "automodMode",
        "securityMode",
        "staffRoleIds",
        "logChannelId",
        "retentionDays",
        "joinWindowSeconds",
        "joinThreshold",
        "joinDefcon2",
        "warningPenaltyEnabled",
        "warningPenaltyCount",
        "warningPenaltyDays",
        "warningPenaltySeconds",
        "honeypotChannelIds",
        "defcon",
        "enabled",
        "route",
        "messageChannelIds",
        "excludedChannelIds",
        "webhookPosts",
        "joinPings",
        "configuration",
    ],
    operations: [],
    // Invite flags, webhook changes, how a privilege was gained and the dangerous permission names, the matched name, and
    // the action NeonFlux took on an alert with its outcome
    security: [
        "never-expires",
        "unlimited-uses",
        "created",
        "updated",
        "role-permissions",
        "member-roles",
        "Administrator",
        "ManageGuild",
        "ManageRoles",
        "ManageChannels",
        "ManageWebhooks",
        "BanMembers",
        "KickMembers",
        "ModerateMembers",
        "username",
        "displayName",
        "nickname",
        "kick-bot",
        "delete-webhook",
        "remove-permissions",
        "lockdown-started",
        "lockdown-ended",
        "anti-nuke-dry-run",
        "anti-nuke-alert",
        "anti-nuke-strip",
        "anti-nuke-kick",
        "anti-nuke-ban",
        "jail-rejoin",
        "jail-stripped",
        "rights-limit",
        "rights-ceiling",
        "rights-anti-nuke",
        "succeeded",
        "failed",
        "uncertain",
    ],
    moderation: [],
    voice: ["muted", "deafened"],
} as const
/** Every audit action Fluxer lists */
/** What people read for a category, in replies and on the dashboard */
export const metadataCategoryLabels: Record<(typeof metadataCategories)[number], string> = {
    membership: "Members",
    resources: "Server",
    messages: "Messages",
    audit: "Audit log",
    settings: "Bot Config",
    operations: "Bot Health",
    security: "Security",
    moderation: "Moderation",
    voice: "Voice",
}
export const metadataAuditActions = [
    1, 10, 11, 12, 13, 14, 15, 20, 21, 22, 23, 24, 25, 26, 27, 28, 30, 31, 32, 40, 41, 42, 50, 51, 52, 60, 61, 62, 72,
    73, 74, 75, 83, 84, 85, 90, 91, 92, 110, 111, 112,
] as const
export const metadataEventSelectors: readonly (
    (typeof metadataEventTypes)[number] | `audit-entry:${(typeof metadataAuditActions)[number]}`
)[] = [...metadataEventTypes, ...metadataAuditActions.map((action) => `audit-entry:${action}` as const)]
const eventLabels: Record<(typeof metadataEventTypes)[number], string> = {
    "member-add": "Member joined",
    "member-update": "Member changed",
    "member-remove": "Member departed",
    "role-create": "Role created",
    "role-update": "Role changed",
    "role-delete": "Role deleted",
    "channel-create": "Channel created",
    "channel-update": "Channel changed",
    "channel-delete": "Channel deleted",
    "thread-create": "Thread created",
    "thread-update": "Thread changed",
    "thread-delete": "Thread deleted",
    "stage-create": "Stage instance created",
    "stage-update": "Stage instance changed",
    "stage-delete": "Stage instance deleted",
    "server-update": "Server changed",
    "message-update": "Message edited",
    "message-delete": "Message deleted",
    "message-bulk-delete": "Messages deleted in bulk",
    "webhook-message-create": "Webhook message posted",
    "webhook-message-update": "Webhook message edited",
    "webhook-message-delete": "Webhook message deleted",
    "audit-entry": "Audit log entry",
    "settings-change": "Settings changed",
    "backend-failure": "Log processing failed",
    "admission-failure": "Events not recorded",
    "delivery-failure": "Log post failed",
    "gateway-discontinuity": "Connection to Fluxer interrupted",
    "invite-create": "Invite created",
    "invite-delete": "Invite deleted",
    "invite-used": "Invite used",
    "bot-join": "Unexpected bot joined",
    "webhook-change": "Unexpected webhook change",
    "privilege-change": "Dangerous permissions granted",
    impersonation: "Possible impersonation",
    "alert-action": "Security alert action",
    "lockdown-change": "Server-wide lockdown",
    "anti-nuke-incident": "Anti-nuke incident",
    "jail-change": "Jailed member held again",
    "bot-rights": "Bot-only rights refused",
    "mod-case": "Moderation case",
    "mod-appeal": "Moderation appeal",
    "voice-join": "Voice channel joined",
    "voice-leave": "Voice channel left",
    "voice-move": "Voice channel moved",
    "voice-state": "Voice moderation state changed",
}
const auditLabels: Record<(typeof metadataAuditActions)[number], string> = {
    1: "Server changed",
    10: "Channel created",
    11: "Channel changed",
    12: "Channel deleted",
    13: "Channel permission added",
    14: "Channel permission changed",
    15: "Channel permission removed",
    20: "Member kicked",
    21: "Members pruned",
    22: "Member banned",
    23: "Member unbanned",
    24: "Member changed",
    25: "Member roles changed",
    26: "Member moved in voice",
    27: "Member disconnected from voice",
    28: "Bot added",
    30: "Role created",
    31: "Role changed",
    32: "Role deleted",
    40: "Invite created",
    41: "Invite changed",
    42: "Invite deleted",
    50: "Webhook created",
    51: "Webhook changed",
    52: "Webhook deleted",
    60: "Emoji created",
    61: "Emoji changed",
    62: "Emoji deleted",
    72: "Message deleted",
    73: "Messages deleted in bulk",
    74: "Message pinned",
    75: "Message unpinned",
    83: "Stage instance created",
    84: "Stage instance changed",
    85: "Stage instance deleted",
    90: "Sticker created",
    91: "Sticker changed",
    92: "Sticker deleted",
    110: "Thread created",
    111: "Thread changed",
    112: "Thread deleted",
}
/**
 * A plain name for an event type or audit action selector, such as Member joined for member-add. Log posts, replies and the website
 * show it, and commands take it as well as the code
 */
export function metadataEventLabel(selector: string) {
    const action = /^audit-entry:(\d+)$/.exec(selector)?.[1]
    return action
        ? `Audit: ${auditLabels[Number(action) as (typeof metadataAuditActions)[number]] ?? "Log entry"}`
        : (eventLabels[selector as (typeof metadataEventTypes)[number]] ?? selector)
}
/** The title of a record's post. Its text says who did it, so the title does not say that Fluxer's audit log told so */
export const metadataEventTitle = (selector: string) => metadataEventLabel(selector).replace(/^Audit: /, "")
export const MetadataLogsEventSelector = Schema.Literals(metadataEventSelectors)
const metadataLogCategories = metadataCategories
const text = (max: number = EmbedLimits.description) => Str(max).check(Schema.isMinLength(1))
/** The most characters of a webhook's name a record shows, escapes included */
export const METADATA_WEBHOOK_NAME = 100
const array = <S extends Schema.Top>(item: S, max = METADATA_PAGE) => List(item, max)

export const MetadataLogsCategory = Schema.Literals(metadataLogCategories)
export const MetadataLogsGroupCategory = Schema.Literals(metadataGroupCategories)
export const MetadataLogsAuditSource = Schema.Literals(["dashboard", "chat", "mcp", "preset", "backup", "system"])
export const MetadataLogsPreset = Schema.Literals(["single", "three-channel", "custom"])
export const MetadataLogsSettingsScope = Schema.Literals(["moderation", "metadata", "security"])
/** The dashboard setting families a website change names in its settings record */
export const MetadataLogsDashboardScope = Schema.Literals([
    "metadata",
    "roles",
    "responses",
    "moderation",
    "publishing",
    "greetings",
    "tickets",
    "leveling",
    "milestones",
    "suggestions",
    "cleanup",
    "events",
    "schedules",
    "nickname",
    "voice",
    "rolepicker",
    "temproles",
    "sticky",
    "sidebar",
    "memberlist",
    "alerts",
    "helpdesk",
    "onboarding",
    "presets",
    "lfg",
    "showcase",
    "profile",
    "youtube",
    "twitch",
    "lockdown",
    "antinuke",
    "jail",
    "rights",
    "feeds",
    "reminders",
    "giveaways",
    "counters",
    "boards",
    "commandrules",
    "links",
])
export const MetadataLogsDashboardSettingScope = Schema.Literals(["general", "responses"])
export const MetadataLogsOutcome = Schema.Literals([
    "observed",
    "accepted",
    "failed",
    "uncertain",
    "disconnected",
    "reconnected",
])
export const MetadataLogsEventType = Schema.Literals(metadataEventTypes)
export const MetadataLogsSource = Schema.Union([
    Schema.Struct({ kind: Schema.Literal("audit"), auditEntryId: Id }),
    Schema.Struct({ kind: Schema.Literal("message-delete"), messageId: Id }),
    Schema.Struct({
        kind: Schema.Literal("member-add"),
        userId: Id,
        joinedAt: text(64).check(Schema.makeFilter((v) => Number.isFinite(Date.parse(v)))),
    }),
    Schema.Struct({
        kind: Schema.Literal("observation"),
        sessionId: text(32).check(Schema.isPattern(/^[a-f0-9]{32}$/)),
        sequence: Int(1),
    }),
    Schema.Struct({ kind: Schema.Literal("settings"), messageId: Id, scope: MetadataLogsSettingsScope }),
    Schema.Struct({ kind: Schema.Literal("dashboard"), jobId: Token, scope: MetadataLogsDashboardScope }),
    Schema.Struct({
        kind: Schema.Literal("dashboard-setting"),
        scope: MetadataLogsDashboardSettingScope,
        revision: Int(1),
    }),
    Schema.Struct({ kind: Schema.Literal("audit-entry"), entryId: Token }),
    Schema.Struct({ kind: Schema.Literal("preset"), presetId: text(64), key: text(128) }),
    Schema.Struct({ kind: Schema.Literal("backup-restore"), planId: Token }),
    Schema.Struct({ kind: Schema.Literal("mod-case"), caseNo: Int(1) }),
    Schema.Struct({
        kind: Schema.Literal("mod-appeal"),
        appealNo: Int(1),
        stage: Schema.Literals(["submitted", "decided"]),
    }),
])
/** event is an account the Fluxer event itself names, such as the creator of a new invite */
export const MetadataLogsActor = Schema.Union([
    Schema.Struct({ kind: Schema.Literal("unknown") }),
    Schema.Struct({ kind: Schema.Literals(["audit", "configuration", "event"]), userId: Id }),
])
/** A message attachment as NeonFlux last saw it. url is left out when Fluxer's link is longer than 512 characters */
export const MetadataLogsAttachment = Schema.Struct({
    name: text(256),
    size: Int(0),
    url: Schema.optionalKey(Str(512)),
})
/**
 * One changed value, ready to show: before and after for a value, added and removed for a list. Names are escaped and
 * mentions formatted by the bot
 */
export const MetadataLogsChange = Schema.Struct({
    field: text(120),
    before: Schema.optionalKey(Str(300)),
    after: Schema.optionalKey(Str(300)),
    added: Schema.optionalKey(Str(600)),
    removed: Schema.optionalKey(Str(600)),
}).check(
    Schema.makeFilter(
        (v) => v.before !== undefined || v.after !== undefined || v.added !== undefined || v.removed !== undefined,
    ),
)
/**
 * What a record shows beyond IDs. text and before are message text, where an absent value is unknown and an empty one is
 * known empty. earlierUnknown says NeonFlux had no earlier copy to compare with. moreChanges counts the changes left out
 */
export const MetadataLogsDetails = Schema.Struct({
    authorId: Schema.optionalKey(Id),
    /** The webhook that wrote a webhook message, which has no member as its author */
    webhookId: Schema.optionalKey(Id),
    /** A webhook's name, ready to show, on its messages and on the audit entries and alerts about it. Absent when NeonFlux could not learn it */
    webhookName: Schema.optionalKey(text(METADATA_WEBHOOK_NAME)),
    before: Schema.optionalKey(Str(METADATA_TEXT)),
    text: Schema.optionalKey(Str(METADATA_TEXT)),
    earlierUnknown: Schema.optionalKey(Schema.Literal(true)),
    attachments: Schema.optionalKey(List(MetadataLogsAttachment, 10)),
    attachmentCount: Schema.optionalKey(Int(0)),
    authors: Schema.optionalKey(List(Schema.Struct({ userId: Id, count: Int(1) }), 20)),
    changes: Schema.optionalKey(List(MetadataLogsChange, 20)),
    moreChanges: Schema.optionalKey(Int(1)),
    reason: Schema.optionalKey(text(512)),
    inviteCode: Schema.optionalKey(InviteCode),
    /** Rich Bot Config embed fields */
    feature: Schema.optionalKey(text(64)),
    setting: Schema.optionalKey(text(120)),
    source: Schema.optionalKey(MetadataLogsAuditSource),
    actorName: Schema.optionalKey(text(100)),
    summary: Schema.optionalKey(text(600)),
    /** Moderation case and appeal fields */
    caseNo: Schema.optionalKey(Int(1)),
    appealNo: Schema.optionalKey(Int(1)),
    action: Schema.optionalKey(text(32)),
    origin: Schema.optionalKey(text(32)),
    durationSeconds: Schema.optionalKey(Int(1)),
    viaRight: Schema.optionalKey(text(32)),
    /** Voice movement fields */
    fromChannelId: Schema.optionalKey(Id),
    toChannelId: Schema.optionalKey(Id),
})
// The details each kind of record may carry
function detailKeys(type: (typeof metadataEventTypes)[number], category: MetadataLogsCategory): readonly string[] {
    if (type === "message-update")
        return ["authorId", "before", "text", "earlierUnknown", "attachments", "attachmentCount"]
    if (type === "message-delete") return ["authorId", "text", "attachments", "attachmentCount"]
    if (type === "message-bulk-delete") return ["authors"]
    if (type === "webhook-message-update")
        return ["webhookId", "webhookName", "before", "text", "earlierUnknown", "attachments", "attachmentCount"]
    if (type === "webhook-message-create" || type === "webhook-message-delete")
        return ["webhookId", "webhookName", "text", "attachments", "attachmentCount"]
    if (category === "membership" || category === "resources") return ["changes", "moreChanges", "earlierUnknown"]
    if (category === "audit") return ["changes", "moreChanges", "reason", "inviteCode", "webhookName"]
    if (category === "settings")
        return ["feature", "setting", "source", "actorName", "summary", "changes", "moreChanges"]
    if (category === "moderation")
        return ["caseNo", "appealNo", "action", "origin", "durationSeconds", "viaRight", "reason"]
    if (type === "voice-move") return ["fromChannelId", "toChannelId"]
    if (type === "voice-state") return ["changes"]
    if (type === "invite-create" || type === "invite-delete" || type === "invite-used") return ["inviteCode"]
    if (type === "webhook-change" || type === "alert-action") return ["webhookName"]
    return []
}
function validDetails(v: {
    type: (typeof metadataEventTypes)[number]
    category: MetadataLogsCategory
    changedFields: readonly string[]
    details?: typeof MetadataLogsDetails.Type
}) {
    const d = v.details
    if (!d) return true
    const keys = Object.keys(d),
        allowed = detailKeys(v.type, v.category),
        changes = d.changes ?? []
    return (
        keys.length > 0 &&
        keys.every((key) => allowed.includes(key)) &&
        !(d.earlierUnknown && d.before !== undefined) &&
        (d.attachmentCount === undefined || d.attachmentCount >= (d.attachments?.length ?? 0)) &&
        (d.moreChanges === undefined || (v.category === "settings" ? changes.length > 0 : changes.length === 20)) &&
        new Set(changes.map((c) => c.field)).size === changes.length &&
        new Set((d.authors ?? []).map((a) => a.userId)).size === (d.authors ?? []).length &&
        changes.every((c) =>
            v.category === "audit"
                ? /^[a-z0-9_]{1,64}$/.test(c.field)
                : v.category === "settings"
                  ? c.field.length > 0 && c.field.length <= 120
                  : v.changedFields.includes(c.field),
        )
    )
}
// Security alerts may carry their own audit entry as source and actor
const auditAlert = (v: { type: string; source: { kind: string } }) =>
    (v.type === "privilege-change" || v.type === "webhook-change") && v.source.kind === "audit"
export const MetadataLogsEvent = Schema.Struct({
    ...origin,
    category: MetadataLogsCategory,
    type: MetadataLogsEventType,
    source: Schema.mutableKey(MetadataLogsSource),
    observedAt: Int(),
    actor: MetadataLogsActor,
    resourceIds: array(Id),
    changedFields: array(text(64)),
    count: Int(1),
    channelId:
        Schema.optionalKey(
            Id,
        ) /** The parent channel of a message's thread, or of the thread a thread event describes */,
    parentChannelId: Schema.optionalKey(Id),
    authorBot: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
    privateChannel: Schema.optionalKey(Schema.Boolean),
    auditAction: Schema.optionalKey(
        Int().check(Schema.makeFilter((v) => (metadataAuditActions as readonly number[]).includes(v))),
    ),
    outcome: Schema.optionalKey(MetadataLogsOutcome),
    details: Schema.optionalKey(MetadataLogsDetails),
}).check(
    Schema.makeFilter((v) => {
        const prefixes: Record<MetadataLogsCategory, readonly string[]> = {
            membership: ["member-"],
            resources: ["role-", "channel-", "thread-", "stage-", "server-"],
            messages: ["message-", "webhook-message-"],
            audit: ["audit-entry"],
            settings: ["settings-change"],
            operations: ["backend-failure", "admission-failure", "delivery-failure", "gateway-discontinuity"],
            security: [
                "invite-",
                "bot-join",
                "webhook-change",
                "privilege-change",
                "impersonation",
                "alert-action",
                "lockdown-change",
                "anti-nuke-incident",
                "jail-change",
                "bot-rights",
            ],
            moderation: ["mod-case", "mod-appeal"],
            voice: ["voice-join", "voice-leave", "voice-move", "voice-state"],
        }
        return (
            validDetails(v) &&
            prefixes[v.category].some((p) => v.type.startsWith(p)) &&
            new Set(v.resourceIds).size === v.resourceIds.length &&
            new Set(v.changedFields).size === v.changedFields.length &&
            v.changedFields.every((f) => (metadataChangedFields[v.category] as readonly string[]).includes(f)) &&
            (v.actor.kind === "unknown" ||
                (v.actor.kind === "audit" && (v.category === "audit" || auditAlert(v))) ||
                (v.actor.kind === "configuration" &&
                    (v.category === "settings" || v.type === "lockdown-change" || v.category === "moderation")) ||
                (v.actor.kind === "event" &&
                    (v.type === "invite-create" || v.type === "invite-used" || v.category === "moderation"))) &&
            (v.category === "audit"
                ? v.source.kind === "audit" && v.auditAction !== undefined && v.resourceIds.length <= 1
                : v.auditAction === undefined) &&
            (v.type === "message-delete" || v.type === "webhook-message-delete"
                ? v.source.kind === "message-delete" && v.resourceIds.includes(v.source.messageId)
                : true) &&
            (!v.type.startsWith("webhook-message-") || v.details?.webhookId !== undefined) &&
            (v.type === "member-add" && v.source.kind === "member-add"
                ? v.resourceIds.includes(v.source.userId)
                : true) &&
            (v.category === "settings"
                ? v.source.kind === "settings" ||
                  v.source.kind === "dashboard" ||
                  v.source.kind === "dashboard-setting" ||
                  v.source.kind === "audit-entry" ||
                  v.source.kind === "preset" ||
                  v.source.kind === "backup-restore"
                : true) &&
            (v.category === "moderation" ? v.source.kind === "mod-case" || v.source.kind === "mod-appeal" : true) &&
            (v.category === "audit" ||
                v.category === "settings" ||
                v.category === "moderation" ||
                v.type === "message-delete" ||
                v.type === "webhook-message-delete" ||
                (v.type === "member-add" && v.source.kind === "member-add") ||
                auditAlert(v) ||
                v.source.kind === "observation") &&
            (v.category === "messages"
                ? v.channelId !== undefined && v.authorBot !== undefined && v.privateChannel !== undefined
                : v.authorBot === undefined && v.privateChannel === undefined) &&
            (v.type.startsWith("thread-")
                ? v.parentChannelId !== undefined && !v.resourceIds.includes(v.parentChannelId)
                : v.parentChannelId === undefined ||
                  (v.category === "messages" && v.parentChannelId !== v.channelId)) &&
            (v.type.startsWith("stage-")
                ? v.channelId !== undefined &&
                  v.resourceIds.length === 1 &&
                  !v.resourceIds.includes(v.channelId) &&
                  v.count === 1
                : true) &&
            (v.type === "message-bulk-delete" ||
                v.category === "resources" ||
                v.category === "operations" ||
                v.count === 1)
        )
    }),
)
export const MetadataLogsEventInput = MetadataLogsEvent.check(
    Schema.makeFilter((v) => v.source.kind !== "member-add" || Schema.is(IsoTime)(v.source.joinedAt)),
)
export const MetadataLogsRoute = Schema.Struct({
    category: MetadataLogsCategory,
    revision: Int(1),
    enabled: Schema.Boolean,
    channelId: Schema.optionalKey(Id),
    ownerId: Schema.optionalKey(Id),
}).check(Schema.makeFilter((v) => !v.enabled || (!!v.channelId && !!v.ownerId)))
export const MetadataLogsEventRoute = Schema.Struct({
    eventType: MetadataLogsEventSelector,
    revision: Int(1),
    enabled: Schema.Boolean,
    channelId: Schema.optionalKey(Id),
    ownerId: Schema.optionalKey(Id),
}).check(
    Schema.makeFilter(
        (v) =>
            (v.channelId === undefined) === (v.ownerId === undefined) && (!v.enabled || (!!v.channelId && !!v.ownerId)),
    ),
)
/** The most members, and the most roles, that the post about a new member notifies */
export const METADATA_JOIN_PINGS = 10
const joinPingIds = List(Id, METADATA_JOIN_PINGS).check(Schema.makeFilter((v) => new Set(v).size === v.length))
/** Who the post about a new member notifies */
export const MetadataLogsJoinPings = Schema.Struct({ userIds: joinPingIds, roleIds: joinPingIds })
/** The text above a log post: The mentions it notifies, or nothing */
const MetadataLogsContent = Schema.String.check(Schema.isPattern(/^(?:<@&?\d{1,20}>(?: <@&?\d{1,20}>)*)?$/))
export const metadataJoinMentions = (pings: typeof MetadataLogsJoinPings.Type | undefined) =>
    [...(pings?.userIds ?? []).map((id) => `<@${id}>`), ...(pings?.roleIds ?? []).map((id) => `<@&${id}>`)].join(" ")
/** The most channels a server lists for message events, and the most it excludes */
export const METADATA_CHANNEL_LIMIT = 500
export const MetadataLogsSettings = Schema.Struct({
    enabled: Schema.Boolean,
    revision: Int(1),
    configRevision: Int(),
    routes: array(MetadataLogsRoute, metadataCategories.length),
    eventRoutes: array(MetadataLogsEventRoute, metadataEventSelectors.length),
    /** Message events come from every channel except the excluded ones, instead of only the listed ones */
    allChannels: Schema.Boolean,
    /** What webhooks post is logged too, as webhook-message-create records. Off by default */
    webhookPosts: Schema.Boolean,
    /** Who the post about a new member notifies. Absent while nobody is */
    joinPings: Schema.optionalKey(MetadataLogsJoinPings),
    messageChannelIds: array(Id, METADATA_CHANNEL_LIMIT),
    excludedChannelIds: array(Id, METADATA_CHANNEL_LIMIT),
    retained: Int(0, 10000),
    capacity: Schema.Literal(10000),
    retentionMs: Schema.Literal(2592000000),
    suppressed: Int(),
}).check(
    Schema.makeFilter(
        (v) =>
            v.routes.length >= metadataGroupCategories.length &&
            v.routes.length <= metadataCategories.length &&
            new Set(v.routes.map((r) => r.category)).size === v.routes.length &&
            metadataGroupCategories.every((category) => v.routes.some((r) => r.category === category)) &&
            new Set(v.eventRoutes.map((r) => r.eventType)).size === v.eventRoutes.length &&
            new Set(v.messageChannelIds).size === v.messageChannelIds.length &&
            new Set(v.excludedChannelIds).size === v.excludedChannelIds.length &&
            (!v.allChannels || v.messageChannelIds.length === 0),
    ),
)
export const MetadataLogsBinding = Schema.Struct({
    recordNo: Int(1),
    routeRevision: Int(1),
    moduleRevision: Int(1),
    generation: Int(1),
    channelId: Id,
    ownerId: Id,
    routeEventType: Schema.mutableKey(Schema.optionalKey(MetadataLogsEventSelector)),
})
const bindingFields = MetadataLogsBinding.fields
export const MetadataLogsDeliveryState = Schema.Literals([
    "queued",
    "reserved",
    "sent",
    "failed",
    "uncertain",
    "cancelled",
])
const BatchId = Schema.String.check(Schema.isPattern(/^[a-f0-9]{16,32}$/))
const ClaimToken = Schema.String.check(Schema.isPattern(/^[a-f0-9]{32}$/))
export const MetadataLogsEmbed = Schema.Struct({
    title: text(EmbedLimits.title),
    description: text(EmbedLimits.description),
    color: Int(0, EmbedLimits.colorMax),
})
/** Total UTF-16 code units across a metadata log embed (Fluxer enforces a 6,000-character combined embed budget per message) */
export function metadataEmbedCharCount(embed: Pick<typeof MetadataLogsEmbed.Type, "title" | "description">): number {
    return embed.title.length + embed.description.length
}
export const MetadataLogsGrant = Schema.Struct({
    ...bindingFields,
    botId: Id,
    dispatchExpiresAt: Int(),
    nativeDeadlineMs: Schema.Literal(5000),
    content: MetadataLogsContent,
    embed: MetadataLogsEmbed,
    batchId: Schema.optionalKey(BatchId),
    embedIndex: Schema.optionalKey(Int(0, METADATA_MAX_BATCH_EMBEDS - 1)),
    batchSize: Schema.optionalKey(Int(1, METADATA_MAX_BATCH_EMBEDS)),
})
export const MetadataLogsDelivery = Schema.Struct({
    ...bindingFields,
    state: MetadataLogsDeliveryState,
    nextCheckAt: Int(),
    grant: Schema.optionalKey(MetadataLogsGrant),
    claimedAt: Schema.optionalKey(Int()),
    finishedAt: Schema.optionalKey(Int()),
    noDispatch: Schema.optionalKey(Schema.Literal(true)),
    messageId: Schema.optionalKey(Id),
    reconciledAt: Schema.optionalKey(Int()),
    resolution: Schema.optionalKey(Schema.Literals(["match", "absent"])),
    /** Fluxer answered that the log channel does not exist, so this post failed unsent and is never tried again */
    problem: Schema.optionalKey(Schema.Literal("channel")),
    /** The record in the same channel that shows the same change and who made it, so this one needs no post */
    coveredBy: Schema.optionalKey(Int(1)),
    batchId: Schema.optionalKey(BatchId),
    embedIndex: Schema.optionalKey(Int(0, METADATA_MAX_BATCH_EMBEDS - 1)),
    batchSize: Schema.optionalKey(Int(1, METADATA_MAX_BATCH_EMBEDS)),
    /** Set after a batched Fluxer 400 invalidFormBody so this record retries alone instead of blocking sibling embeds */
    batchDisabled: Schema.optionalKey(Schema.Literal(true)),
}).check(
    Schema.makeFilter(
        (v) =>
            (!v.grant || sameMetadataLogBinding(v, v.grant)) &&
            (!v.noDispatch || v.claimedAt === undefined) &&
            (!v.resolution || v.reconciledAt !== undefined) &&
            (!v.problem || (v.state === "failed" && v.noDispatch === true)),
    ),
)
export const MetadataLogsPresentation = Schema.Struct({ format: Schema.Literal("embed-v1"), embed: MetadataLogsEmbed })
export const MetadataLogsRecord = Schema.Struct({
    recordNo: Int(1),
    event: MetadataLogsEvent,
    admittedAt: Int(),
    expiresAt: Int(),
    presentation: Schema.mutableKey(MetadataLogsPresentation),
    delivery: Schema.mutableKey(Schema.NullOr(MetadataLogsDelivery)),
}).check(
    Schema.makeFilter(
        (v) =>
            v.expiresAt >= v.admittedAt &&
            (!v.delivery ||
                (v.delivery.recordNo === v.recordNo &&
                    (v.delivery.routeEventType === undefined ||
                        v.delivery.routeEventType === v.event.type ||
                        (v.event.type === "audit-entry" &&
                            v.delivery.routeEventType === `audit-entry:${v.event.auditAction}`)) &&
                    (!v.delivery.grant || equalMetadataEmbed(v.delivery.grant.embed, v.presentation.embed)))),
    ),
)
const definitions = Schema.Struct({
    tickets: Schema.Literal("Active slots including reserved and recovery work"),
    moderation: Schema.Literal("Retained manual, event and critical cases"),
    metadata: Schema.Literal("Retained admitted records, not unique causal actions"),
    deliveries: Schema.Literal("Current delivery states, independent of event admission"),
})
export const MetadataLogsCounters = Schema.Struct({
    activeTicketSlots: Int(),
    retainedModerationCases: Int(),
    retainedMetadataRecords: Int(0, 10000),
    categories: Schema.Struct({
        membership: Int(),
        resources: Int(),
        messages: Int(),
        audit: Int(),
        settings: Int(),
        operations: Int(),
        security: Int(),
        moderation: Int(),
        voice: Int(),
    }),
    queued: Int(),
    reserved: Int(),
    failed: Int(),
    uncertain: Int(),
    suppressed: Int(),
    definitions,
}).check(
    Schema.makeFilter(
        (v) =>
            Object.values(v.categories).reduce((a, b) => a + b, 0) === v.retainedMetadataRecords &&
            v.queued + v.reserved + v.failed + v.uncertain <= v.retainedMetadataRecords,
    ),
)
export const MetadataLogsQueryResult = Schema.Union([
    Schema.Struct({ type: Schema.Literal("settings"), settings: MetadataLogsSettings }),
    Schema.Struct({
        type: Schema.Literal("records"),
        records: array(MetadataLogsRecord),
        nextBeforeRecordNo: Schema.optionalKey(Int(1)),
    }),
    Schema.Struct({ type: Schema.Literal("record"), record: MetadataLogsRecord }),
    Schema.Struct({ type: Schema.Literal("counters"), counters: MetadataLogsCounters }),
])
export const MetadataLogsManageResult = Schema.Union([
    Schema.Struct({ duplicate: Schema.Literal(true) }),
    Schema.Struct({
        duplicate: Schema.Literal(false),
        type: Schema.Literal("settings"),
        settings: MetadataLogsSettings,
    }),
    Schema.Struct({ duplicate: Schema.Literal(false), type: Schema.Literal("forgotten"), recordNo: Int(1) }),
    Schema.Struct({
        duplicate: Schema.Literal(false),
        type: Schema.Literal("reconciled"),
        recorded: Schema.Boolean,
        record: MetadataLogsRecord,
    }),
])
export const MetadataLogsWorkResult = Schema.Union([
    Schema.Struct({
        type: Schema.Literal("work"),
        records: array(MetadataLogsRecord, METADATA_WORK_PAGE),
        nextCursor: Schema.optionalKey(text(8192)),
    }),
    Schema.Struct({ type: Schema.Literal("reserved"), grant: MetadataLogsGrant }),
    Schema.Struct({ type: Schema.Literal("claimed"), claimed: Schema.Boolean, grant: MetadataLogsGrant }),
    Schema.Struct({ type: Schema.Literal("record"), record: MetadataLogsRecord }),
    Schema.Struct({
        type: Schema.Literal("reserved-batch"),
        batchId: BatchId,
        grants: array(MetadataLogsGrant, METADATA_MAX_BATCH_EMBEDS),
        skipped: array(Int(1), METADATA_MAX_BATCH_EMBEDS),
    }),
    Schema.Struct({
        type: Schema.Literal("claimed-batch"),
        claimed: Schema.Boolean,
        batchId: BatchId,
        grants: array(MetadataLogsGrant, METADATA_MAX_BATCH_EMBEDS),
        staleRecordNos: array(Int(1), METADATA_MAX_BATCH_EMBEDS),
        records: Schema.optionalKey(array(MetadataLogsRecord, METADATA_MAX_BATCH_EMBEDS)),
        /** With a claim made by reserve-batch: The posts that did not fit or changed meanwhile */
        skipped: Schema.optionalKey(array(Int(1), METADATA_MAX_BATCH_EMBEDS)),
    }),
    /** first is true when the channel worked until now, so staff are told once */
    Schema.Struct({ type: Schema.Literal("channel-wait"), first: Schema.Boolean }),
    Schema.Struct({
        type: Schema.Literal("outcome-batch"),
        batchId: BatchId,
        records: array(MetadataLogsRecord, METADATA_MAX_BATCH_EMBEDS),
    }),
    /** Whether message events reach a log channel, whether what webhooks post is logged too, and the active routing manifest */
    Schema.Struct({
        type: Schema.Literal("messages"),
        logged: Schema.Boolean,
        webhookPosts: Schema.Boolean,
        enabled: Schema.optionalKey(Schema.Boolean),
        configRevision: Schema.optionalKey(Int()),
        activeCategories: Schema.optionalKey(List(MetadataLogsCategory, metadataCategories.length)),
        enabledEvents: Schema.optionalKey(List(MetadataLogsEventSelector, metadataEventSelectors.length)),
        disabledEvents: Schema.optionalKey(List(MetadataLogsEventSelector, metadataEventSelectors.length)),
    }),
])
export const MetadataLogsAdmitResult = Schema.Union([
    Schema.Struct({ admitted: Schema.Literal(true), duplicate: Schema.Literal(false), record: MetadataLogsRecord }),
    Schema.Struct({
        admitted: Schema.Literal(false),
        duplicate: Schema.Boolean,
        reason: Schema.Literals(["duplicate", "disabled", "messages-off", "excluded", "rate-limited", "unrouted"]),
    }),
])
/** actorAuthorized is destination View/Send, botAuthorized is View/Send/Embed/History. Neither is inferred from administrator status */
export const MetadataLogsContext = Schema.Struct({ ...CleanupContext.fields, channelType: Schema.Literals([0, 1, 5]) })
export const MetadataLogsPrivateRead = Schema.Struct({
    ...origin,
    channelId: Id,
    recipientIds: List(Id, Number.MAX_SAFE_INTEGER),
    oneToOne: Schema.Literal(true),
})
export const MetadataLogsObservation = Schema.Struct({
    ...origin,
    messageId: Id,
    channelId: Id,
    botId: Id,
    observedAt: Millis,
    status: Schema.Literals(["match", "absent", "conflict", "unknown"]),
    content: Schema.optionalKey(Str(2000)),
    embed: Schema.optionalKey(MetadataLogsEmbed),
    embedIndex: Schema.optionalKey(Int(0, METADATA_MAX_BATCH_EMBEDS - 1)),
})
const moduleOperation = Schema.Struct({
    type: Schema.Literal("module"),
    expectedRevision: Int(),
    enabled: Schema.Boolean,
})
const channelsOperation = Schema.Struct({
    type: Schema.Literal("channels"),
    expectedRevision: Int(),
    /** Every channel except the excluded ones. Absent keeps listed mode */
    allChannels: Schema.optionalKey(Schema.Boolean),
    messageChannelIds: List(Id, METADATA_CHANNEL_LIMIT).check(Schema.makeFilter((v) => new Set(v).size === v.length)),
    excludedChannelIds: List(Id, METADATA_CHANNEL_LIMIT).check(Schema.makeFilter((v) => new Set(v).size === v.length)),
}).check(Schema.makeFilter((v) => !v.allChannels || v.messageChannelIds.length === 0))
const webhookPostsOperation = Schema.Struct({
    type: Schema.Literal("webhook-posts"),
    expectedRevision: Int(),
    enabled: Schema.Boolean,
})
/** Replaces who the post about a new member notifies. Two empty lists notify nobody */
const joinPingsOperation = Schema.Struct({
    type: Schema.Literal("join-pings"),
    expectedRevision: Int(),
    ...MetadataLogsJoinPings.fields,
})
const routeOperation = Schema.Struct({
    type: Schema.Literal("route"),
    category: MetadataLogsCategory,
    expectedRevision: Int(),
    enabled: Schema.Boolean,
    channelId: Id,
    ownerId: Schema.optionalKey(Id),
})
const clearOperation = Schema.Struct({
    type: Schema.Literal("clear"),
    category: MetadataLogsCategory,
    expectedRevision: Int(),
})
const eventRouteOperation = Schema.Struct({
    type: Schema.Literal("event-route"),
    eventType: MetadataLogsEventSelector,
    expectedRevision: Int(),
    enabled: Schema.Boolean,
    channelId: Schema.optionalKey(Id),
    ownerId: Schema.optionalKey(Id),
}).check(
    Schema.makeFilter((v) =>
        v.enabled ? v.channelId !== undefined : v.channelId === undefined && v.ownerId === undefined,
    ),
)
const eventClearOperation = Schema.Struct({
    type: Schema.Literal("event-clear"),
    eventType: MetadataLogsEventSelector,
    expectedRevision: Int(),
})
export const MetadataLogsBatchRouteInput = Schema.Struct({
    category: MetadataLogsGroupCategory,
    enabled: Schema.Boolean,
    channelId: Schema.optionalKey(Id),
    ownerId: Schema.optionalKey(Id),
}).check(Schema.makeFilter((v) => (v.enabled ? v.channelId !== undefined : true)))
const routesBatchOperation = Schema.Struct({
    type: Schema.Literal("routes-batch"),
    expectedRevision: Int(),
    enabled: Schema.optionalKey(Schema.Boolean),
    preset: Schema.optionalKey(MetadataLogsPreset),
    routes: List(MetadataLogsBatchRouteInput, metadataGroupCategories.length).check(
        Schema.makeFilter((v) => v.length > 0 && new Set(v.map((r) => r.category)).size === v.length),
    ),
    syncModerationLogChannel: Schema.optionalKey(Schema.Boolean),
})
export const MetadataConfigurationOperation = Schema.Union([
    moduleOperation,
    channelsOperation,
    webhookPostsOperation,
    joinPingsOperation,
    routeOperation,
    clearOperation,
    eventRouteOperation,
    eventClearOperation,
    routesBatchOperation,
])
export const MetadataLogsConfigurationOperation = Schema.Union([
    moduleOperation,
    channelsOperation,
    webhookPostsOperation,
    joinPingsOperation,
    Schema.Struct({ ...routeOperation.fields, ownerId: Id, recipientOwner: MetadataLogsContext }),
    clearOperation,
    Schema.Struct({ ...eventRouteOperation.fields, recipientOwner: Schema.optionalKey(MetadataLogsContext) }).check(
        Schema.makeFilter((v) =>
            v.enabled
                ? v.channelId !== undefined && v.ownerId !== undefined
                : v.channelId === undefined && v.ownerId === undefined,
        ),
    ),
    eventClearOperation,
    Schema.Struct({
        ...routesBatchOperation.fields,
        recipientOwners: Schema.optionalKey(Schema.Record(Id, MetadataLogsContext)),
    }),
])
export const MetadataLogsManageOperation = Schema.Union([
    MetadataLogsConfigurationOperation,
    Schema.Struct({ type: Schema.Literal("forget"), recordNo: Int(1), confirm: Schema.Literal(true) }),
    Schema.Struct({
        type: Schema.Literal("reconcile"),
        binding: MetadataLogsBinding,
        observation: MetadataLogsObservation,
    }),
])
export const MetadataLogsManageRequest = Schema.Struct({
    serverId: Id,
    messageId: Id,
    createdAt: Millis,
    context: MetadataLogsContext,
    operation: MetadataLogsManageOperation,
})
export const MetadataLogsAdmitRequest = Schema.Struct({
    serverId: Id,
    event: MetadataLogsEventInput,
    /** The audit entry is about something NeonFlux itself did, which a moderation case may already show */
    own: Schema.optionalKey(Schema.Literal(true)),
})
export const MetadataLogsQueryOperation = Schema.Union([
    Schema.Struct({ type: Schema.Literal("settings") }),
    Schema.Struct({ type: Schema.Literal("list"), beforeRecordNo: Schema.optionalKey(Int(1)) }),
    Schema.Struct({ type: Schema.Literal("show"), recordNo: Int(1) }),
    Schema.Struct({ type: Schema.Literal("counters") }),
])
export const MetadataLogsQueryRequest = Schema.Struct({
    serverId: Id,
    context: MetadataLogsContext,
    privateRead: Schema.optionalKey(MetadataLogsPrivateRead),
    operation: MetadataLogsQueryOperation,
})
const batchBindings = List(MetadataLogsBinding, METADATA_MAX_BATCH_EMBEDS).check(
    Schema.makeFilter((v) => v.length >= 2 && new Set(v.map((b) => b.recordNo)).size === v.length),
)
export const MetadataLogsWorkOperation = Schema.Union([
    Schema.Struct({ type: Schema.Literal("discover"), cursor: Schema.optionalKey(Str(8192)) }),
    /** Whether the server's message events reach a log channel, which the bot asks when the server starts so it keeps message text at once */
    Schema.Struct({ type: Schema.Literal("messages") }),
    // With a claim token the reservation is claimed in the same call, which answers as a claim does
    Schema.Struct({
        type: Schema.Literal("reserve"),
        binding: MetadataLogsBinding,
        context: MetadataLogsContext,
        claimToken: Schema.optionalKey(ClaimToken),
    }),
    Schema.Struct({
        type: Schema.Literal("claim"),
        binding: MetadataLogsBinding,
        context: MetadataLogsContext,
        claimToken: ClaimToken,
    }),
    // destination-missing reports that Fluxer answered that the post's channel does not exist
    Schema.Struct({
        type: Schema.Literals(["defer", "destination-missing"]),
        binding: MetadataLogsBinding,
    }),
    /** Nothing can be posted in a log channel for now, as the check for one of its posts showed. Every post of the channel waits */
    Schema.Struct({
        type: Schema.Literal("channel-wait"),
        channelId: Id,
        recordNo: Int(1),
        /** NeonFlux may not post there, or Fluxer did not answer the check */
        reason: Schema.Literals(["permission", "unavailable"]),
    }),
    Schema.Struct({
        type: Schema.Literal("outcome"),
        binding: MetadataLogsBinding,
        claimToken: Schema.String,
        outcome: Schema.Literals(["sent", "failed", "uncertain"]),
        messageId: Schema.optionalKey(Id),
        /** With a failure: Fluxer's rate limit stopped the post, so nothing was sent and it may be tried again */
        unsent: Schema.optionalKey(Schema.Literal(true)),
        retryAfterMs: Schema.optionalKey(Int(1000, 600000)),
        observedAt: Millis,
    }),
    Schema.Struct({
        type: Schema.Literal("reserve-batch"),
        channelId: Id,
        bindings: batchBindings,
        context: MetadataLogsContext,
        claimToken: Schema.optionalKey(ClaimToken),
    }),
    Schema.Struct({
        type: Schema.Literal("claim-batch"),
        channelId: Id,
        batchId: BatchId,
        bindings: batchBindings,
        context: MetadataLogsContext,
        claimToken: ClaimToken,
    }),
    Schema.Struct({
        type: Schema.Literal("outcome-batch"),
        channelId: Id,
        batchId: BatchId,
        bindings: batchBindings,
        claimToken: ClaimToken,
        outcome: Schema.Literals(["sent", "failed", "uncertain"]),
        messageId: Schema.optionalKey(Id),
        unsent: Schema.optionalKey(Schema.Literal(true)),
        batchInvalid: Schema.optionalKey(Schema.Literal(true)),
        retryAfterMs: Schema.optionalKey(Int(1000, 600000)),
        observedAt: Millis,
    }),
])
export const MetadataLogsWorkRequest = Schema.Struct({ serverId: Id, operation: MetadataLogsWorkOperation })
export function sameMetadataLogBinding(a: MetadataLogsBinding, b: MetadataLogsBinding) {
    return (
        a.recordNo === b.recordNo &&
        a.routeRevision === b.routeRevision &&
        a.moduleRevision === b.moduleRevision &&
        a.generation === b.generation &&
        a.channelId === b.channelId &&
        a.ownerId === b.ownerId &&
        a.routeEventType === b.routeEventType
    )
}
export function equalMetadataEmbed(a: MetadataLogsEmbed | undefined, b: MetadataLogsEmbed | undefined) {
    return a === undefined || b === undefined
        ? a === b
        : a.title === b.title && a.description === b.description && a.color === b.color
}

const metadataSources = {
    observation: "Fluxer event",
    "member-add": "Fluxer event",
    "message-delete": "Fluxer event",
    audit: "Audit log",
    settings: "Chat command",
    dashboard: "Dashboard",
    "dashboard-setting": "Dashboard",
    "audit-entry": "Bot config",
    preset: "Preset",
    "backup-restore": "Backup",
    "mod-case": "Moderation",
    "mod-appeal": "Moderation appeal",
} as const
const auditSourceLabels: Record<typeof MetadataLogsAuditSource.Type, string> = {
    dashboard: "Dashboard",
    chat: "Chat",
    mcp: "MCP",
    preset: "Preset",
    backup: "Backup",
    system: "System",
}
function formatSeconds(seconds: number) {
    if (seconds % 86400 === 0) return `${seconds / 86400}d`
    if (seconds % 3600 === 0) return `${seconds / 3600}h`
    if (seconds % 60 === 0) return `${seconds / 60}m`
    return `${seconds}s`
}
const compactConfigChange = (change: typeof MetadataLogsChange.Type) => {
    const field = oneLine(change.field)
    if (change.before !== undefined && change.after !== undefined)
        return `~ ${field}: ${oneLine(change.before || "(none)")} → ${oneLine(change.after || "(none)")}`
    if (change.after !== undefined) return `+ ${field}: ${oneLine(change.after || "(none)")}`
    if (change.before !== undefined) return `- ${field}: ${oneLine(change.before || "(none)")}`
    const parts = [
        ...(change.added ? [`+${oneLine(change.added)}`] : []),
        ...(change.removed ? [`-${oneLine(change.removed)}`] : []),
    ]
    return `~ ${field}: ${parts.join(", ")}`
}
/** The most characters of an embed description, which a log post's text fills */
const DESCRIPTION_LIMIT = EmbedLimits.description
/** A message's link in Fluxer's hosted app, built by the SDK's links.message helper */
export const metadataMessageLink = (serverId: string, channelId: string, messageId: string) =>
    links.message({ id: messageId, channelId }, { id: channelId, guildId: serverId })
/** The first max UTF-16 code units of text, without splitting a character made of two */
export function metadataSlice(value: string, max: number) {
    const cut = value.slice(0, max)
    return /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut
}
/** Shortens text to max characters with … at the end, without splitting an escape or a character */
export function metadataClip(value: string, max: number) {
    if (value.length <= max) return value
    let cut = value.slice(0, Math.max(0, max - 1))
    if (/[\ud800-\udbff]$/.test(cut)) cut = cut.slice(0, -1)
    if (/(?:^|[^\\])(?:\\\\)*\\$/.test(cut)) cut = cut.slice(0, -1)
    return `${cut}…`
}
// Line breaks, control, bidi and zero-width characters, which could fake a line or hide text. The joining character U+200D
// stays between emoji, where it builds one such as a technologist from a person and a laptop
const hidden =
    /[\u0000-\u001f\u007f-\u009f\u200b\u200c\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]|(?<![\p{Extended_Pictographic}\p{Emoji_Modifier}\ufe0f])\u200d|\u200d(?!\p{Extended_Pictographic})/gu
/** A member-chosen name or value for one log line: hidden characters become spaces and markdown is escaped, so it cannot fake a line, a mention or formatting */
export const metadataPlain = (value: string, max = 300) =>
    metadataClip(value.replace(hidden, " ").replace(/[\\*_~`|<>#[\]()@]/g, "\\$&"), max)
const changeLabels: Record<string, string> = {
    afkChannel: "AFK channel",
    afkTimeout: "AFK timeout",
    contentFilter: "Content filter",
    mfaLevel: "MFA level",
    nsfw: "NSFW",
    privacyLevel: "Privacy level",
    systemChannel: "System channel",
    userLimit: "User limit",
    verificationLevel: "Verification level",
    overwrites: "Permissions changed for",
    overwrite_target: "For",
    hoist: "Shown separately",
    parent: "Category",
    parent_id: "Category",
    nick: "Nickname",
    communication_disabled_until: "Timeout",
    rate_limit_per_user: "Slowmode",
    applied_tags: "Tags",
    applied_tag_ids: "Tags",
    allow: "Allowed",
    deny: "Denied",
    mfa_level: "MFA level",
    afk_channel_id: "AFK channel",
    afk_timeout: "AFK timeout",
    explicit_content_filter: "Content filter",
    default_message_notifications: "Notifications",
    splash: "Invite picture",
    splash_hash: "Invite picture",
    embed_splash_hash: "Link preview picture",
    unicode_emoji: "Icon",
    delete_messages: "Messages deleted from the last",
}
// Fluxer's own names of the values it records, such as banner_hash or system_channel_id, read as words
const changeLabel = (field: string) => {
    const words = field.replace(/_(?:hash|id)$/, "").replaceAll("_", " ")
    return changeLabels[field] ?? `${words[0]!.toUpperCase()}${words.slice(1)}`
}
const oneLine = (value: string) => value.replace(/[\r\n\u2028\u2029]/g, " ")
function changeLine(change: typeof MetadataLogsChange.Type) {
    const parts = [
        // A value with only its new side, such as a changed image, shows just that side
        ...(change.before !== undefined
            ? [`${oneLine(change.before || "(none)")} → ${oneLine(change.after || "(none)")}`]
            : change.after !== undefined
              ? [oneLine(change.after || "(none)")]
              : []),
        ...(change.added ? [`added ${oneLine(change.added)}`] : []),
        ...(change.removed ? [`removed ${oneLine(change.removed)}`] : []),
    ]
    return `**${changeLabel(change.field)}**: ${parts.join(", ")}`
}
const earlierOf: Partial<Record<(typeof metadataEventTypes)[number], string>> = {
    "member-update": "member",
    "role-update": "role",
    "channel-update": "channel",
    "thread-update": "thread",
    "stage-update": "stage instance",
    "server-update": "server",
}
const sizeOf = (bytes: number) =>
    bytes < 1024
        ? `${bytes} B`
        : bytes < 1048576
          ? `${Math.round(bytes / 1024)} KB`
          : `${Math.round(bytes / 104857.6) / 10} MB`
const joined = (lines: readonly string[]) => lines.reduce((n, line) => n + line.length + 1, 0)

/**
 * A record's post text: the head, then the changed values and attachments, then message text and reasons in code blocks.
 * It always fits an embed description of 4,096 characters after its first line. Change and attachment lines that do not
 * fit are counted in one line, and the text blocks share what is left equally, each shortened with …. The result depends
 * only on the record, since the stored post is compared character for character. notes are extra lines after the head
 */
export function metadataLogContent(
    recordNo: number,
    event: MetadataLogsEvent,
    serverId?: string,
    notes: readonly string[] = [],
) {
    const user = (id: string) => `<@${id}>`,
        role = (id: string) => `<@&${id}>`,
        channel = (id: string) => `<#${id}>`,
        { type, resourceIds: ids } = event,
        d = event.details ?? {},
        action = event.auditAction ?? 0
    const unfenced = (value: string) => value.replace(/`(?=`)/g, "`\u200b")
    // Rich Bot Config embeds render Actor, Source, Summary and compact diff lines (capped to fit multi-embed batches)
    if (event.category === "settings" && (d.feature || d.summary || d.source)) {
        const actorLine =
            d.source === "system"
                ? (d.actorName ?? "Auto-protection")
                : event.actor.kind === "configuration"
                  ? `${user(event.actor.userId)}${d.actorName ? ` (${metadataPlain(d.actorName, 100)})` : ""}`
                  : (d.actorName ?? "System")
        const lines: string[] = [
            `Actor: ${actorLine}`,
            `Source: ${d.source ? auditSourceLabels[d.source] : metadataSources[event.source.kind]}`,
            ...(d.summary ? [`Summary: ${oneLine(d.summary)}`] : []),
        ]
        if (d.changes?.length) {
            const diffLines = d.changes.slice(0, 8).map(compactConfigChange)
            lines.push(...diffLines)
            if (d.moreChanges)
                lines.push(
                    `…and ${d.moreChanges} more ${d.moreChanges === 1 ? "change" : "changes"} in Dashboard Audit Log`,
                )
        }
        lines.push(`When: <t:${Math.floor(event.observedAt / 1000)}:f>`, `Record #${recordNo} · Bot Config`, ...notes)
        return `Metadata #${recordNo}\n${metadataClip(lines.join("\n"), 1500)}`
    }
    // Moderation cases and appeals posted through the unified Moderation route
    if (event.category === "moderation") {
        const lines: string[] = [
            ...(d.caseNo !== undefined ? [`Case: #${d.caseNo}`] : []),
            ...(d.appealNo !== undefined ? [`Appeal: #${d.appealNo}`] : []),
            ...(d.action ? [`Action: ${d.action}${d.origin ? ` (${d.origin})` : ""}`] : []),
            ...(event.outcome
                ? [
                      event.outcome === "uncertain"
                          ? `Outcome: not confirmed, which mod recover ${d.caseNo ?? "with the case number"} checks`
                          : `Outcome: ${event.outcome}`,
                  ]
                : []),
            ...(ids.length ? [`Member: ${ids.map(user).join(", ")}`] : []),
            ...(event.channelId ? [`Channel: ${channel(event.channelId)}`] : []),
            `By: ${event.actor.kind === "unknown" ? "Auto-moderation" : `${user(event.actor.userId)}${d.viaRight ? ` (${d.viaRight} right)` : ""}`}`,
            ...(d.durationSeconds !== undefined ? [`Duration: ${formatSeconds(d.durationSeconds)}`] : []),
            ...(d.reason ? [`Reason:\n\`\`\`\n${metadataClip(unfenced(d.reason), 500)}\n\`\`\``] : []),
            `When: <t:${Math.floor(event.observedAt / 1000)}:f>`,
            `Record #${recordNo} · Moderation`,
            ...notes,
        ]
        return `Metadata #${recordNo}\n${metadataClip(lines.join("\n"), DESCRIPTION_LIMIT)}`
    }
    const edited = type === "message-update" || type === "webhook-message-update"
    const link =
        (edited || type === "webhook-message-create") && serverId && event.channelId && ids.length === 1
            ? `Message: [Jump to message](${metadataMessageLink(serverId, event.channelId, ids[0]!)})`
            : undefined
    // A change of many at once names the first few
    const few = (shown: readonly string[]) =>
        event.count > Math.min(shown.length, 6)
            ? `${shown.slice(0, 5).join(", ")} and ${event.count - Math.min(shown.length, 5)} more`
            : shown.join(", ")
    // An overwrite entry's target is the role or member it is for, not a channel, and its changes name both. The ID of a message that
    // is gone leads nowhere, so only what it was shows
    const about =
        !ids.length || (action >= 13 && action <= 15)
            ? undefined
            : link
              ? link
              : type === "server-update" || action === 1
                ? "About: This server"
                : type.startsWith("message-") || type.startsWith("webhook-message-") || (action >= 72 && action <= 75)
                  ? undefined
                  : type === "webhook-change" ||
                      (type === "alert-action" && event.changedFields.includes("delete-webhook")) ||
                      (action >= 50 && action <= 52)
                    ? `Webhook: ${d.webhookName ? `${d.webhookName} (${ids.join(", ")})` : ids.join(", ")}`
                    : action >= 60 && action <= 62
                      ? `Emoji: ${ids.join(", ")}`
                      : type.startsWith("stage-") || (action >= 83 && action <= 85)
                        ? `Stage instance: ${ids.join(", ")}`
                        : action >= 90 && action <= 92
                          ? `Sticker: ${ids.join(", ")}`
                          : type === "privilege-change" && event.changedFields.includes("member-roles")
                            ? `About: ${[user(ids[0]!), ...ids.slice(1).map(role)].join(", ")}`
                            : `About: ${few(ids.map(type.startsWith("member-") || type.startsWith("voice-") || type === "bot-join" || type === "invite-used" || type === "impersonation" || type === "lockdown-change" || type === "anti-nuke-incident" || type === "jail-change" || type === "bot-rights" || (type === "alert-action" && event.changedFields.includes("kick-bot")) || (action >= 20 && action <= 28) ? user : type.startsWith("role-") || type === "privilege-change" || type === "alert-action" || (action >= 30 && action <= 32) ? role : channel))}`
    // NeonFlux wrote these itself, so no Fluxer event is behind them. A lockdown or an incident with no person came from anti-nuke
    const antiNukeRecord = type === "lockdown-change" || type === "anti-nuke-incident"
    const ownRecord = antiNukeRecord || type === "jail-change" || type === "bot-rights"
    const head = [
        // Fluxer does not always say who did it, and a line that says so would only repeat on every post
        ...(event.actor.kind !== "unknown"
            ? [`By: ${user(event.actor.userId)}`]
            : ownRecord
              ? [`By: ${antiNukeRecord ? "Anti-nuke" : "NeonFlux"}`]
              : []),
        ...(d.authorId ? [`Author: ${user(d.authorId)}`] : []),
        ...(d.webhookId
            ? [`Author: ${d.webhookName ? `${d.webhookName} (webhook ${d.webhookId})` : `Webhook ${d.webhookId}`}`]
            : []),
        ...(about ? [about] : []),
        ...(d.fromChannelId ? [`From: ${channel(d.fromChannelId)}`] : []),
        ...(d.toChannelId ? [`To: ${channel(d.toChannelId)}`] : []),
        ...(event.channelId && !d.toChannelId ? [`Channel: ${channel(event.channelId)}`] : []),
        ...(event.changedFields.length && !d.changes ? [`Changed: ${event.changedFields.join(", ")}`] : []),
        ...(event.count > 1 && type.includes("message") ? [`Messages: ${event.count}`] : []),
        ...(d.authors
            ? [`Authors: ${d.authors.map((a) => `${user(a.userId)} (${a.count})`).join(", ")}`]
            : type === "message-bulk-delete"
              ? ["Authors: Unknown"]
              : []),
        ...(d.inviteCode ? [`Code: \`${d.inviteCode}\``] : []),
        ...(d.earlierUnknown && earlierOf[type]
            ? [`Earlier values: Unavailable, NeonFlux had not seen this ${earlierOf[type]} since it started`]
            : []),
    ]
    const tail = [...notes, `When: <t:${Math.floor(event.observedAt / 1000)}:f> · Record #${recordNo}`]
    // Text blocks, each with its label. Absent text is unknown, empty text is known to be empty. A zero-width space follows
    // every backtick that another follows, so no run of backticks inside can end its block
    const blocks: { label: string; text: string }[] = [],
        fixedText: string[] = []
    const textBlock = (label: string, value: string | undefined, unknown: string) => {
        if (value === undefined) fixedText.push(`${label}: ${unknown}`)
        else if (value === "") fixedText.push(`${label}: (no text)`)
        else blocks.push({ label: `${label}:`, text: unfenced(value) })
    }
    if (edited) {
        // Known earlier text that equals the new text, as for a pin or a flag change, shows once
        if (d.earlierUnknown) fixedText.push("Before: Earlier text unavailable")
        if (!d.earlierUnknown && d.before === undefined) textBlock("Text", d.text, "Unavailable")
        else {
            if (!d.earlierUnknown) textBlock("Before", d.before, "Unavailable")
            textBlock("After", d.text, "Unavailable")
        }
    } else if (type === "message-delete" || type === "webhook-message-delete" || type === "webhook-message-create")
        textBlock("Text", d.text, "Unavailable")
    if (d.reason !== undefined) blocks.push({ label: "Reason:", text: unfenced(d.reason) })
    // The first line names the record and is not part of the description
    const budget = DESCRIPTION_LIMIT - joined([...head, ...fixedText, ...tail]) + 1
    // A block's size counts its label, its fences and the line breaks around them
    const blockSizes = blocks.map((b) => b.label.length + b.text.length + 10)
    const blockNeed = blocks.length
        ? Math.min(
              blockSizes.reduce((a, b) => a + b, 0),
              Math.floor(budget / 2),
          )
        : 0
    // Attachment and change lines fill what the text blocks leave, and the ones that do not fit are counted
    let lineBudget = budget - blockNeed
    const lines: string[] = []
    const fill = (items: readonly string[], left: number, noun: string) => {
        let shown = 0
        for (const item of items) {
            const reserve = shown + 1 < items.length || left ? 24 : 0
            if (item.length + 1 + reserve > lineBudget) break
            lines.push(item)
            lineBudget -= item.length + 1
            shown++
        }
        const more = items.length - shown + left
        if (more) {
            const summary = `${more} more ${noun}${more === 1 ? "" : "s"}`
            lines.push(summary)
            lineBudget -= summary.length + 1
        }
    }
    const attachments = d.attachments ?? []
    if (attachments.length || d.attachmentCount)
        fill(
            attachments.map(
                (a) =>
                    `Attachment: ${a.url ? `[${metadataPlain(a.name, 256)}](${a.url.replace(/[()\s]/g, (c) => (c === "(" ? "%28" : c === ")" ? "%29" : encodeURIComponent(c)))})` : metadataPlain(a.name, 256)} (${sizeOf(a.size)})`,
            ),
            Math.max(0, (d.attachmentCount ?? attachments.length) - attachments.length),
            "attachment",
        )
    if (d.changes) fill(d.changes.map(changeLine), d.moreChanges ?? 0, "change")
    // Blocks share the rest equally, and a block shorter than its share leaves the difference to the others
    let left = budget - joined(lines)
    const shares = blocks.map(() => 0)
    const order = blocks.map((_, i) => i).sort((a, b) => blockSizes[a]! - blockSizes[b]! || a - b)
    order.forEach((i, n) => {
        const share = Math.min(blockSizes[i]!, Math.floor(left / (order.length - n)))
        shares[i] = share
        left -= share
    })
    const rendered = blocks.map(
        (b, i) => `${b.label}\n\`\`\`\n${metadataClip(b.text, Math.max(1, shares[i]! - b.label.length - 10))}\n\`\`\``,
    )
    const description = [...head, ...lines, ...fixedText, ...rendered, ...tail].join("\n")
    return `Metadata #${recordNo}\n${metadataClip(description, DESCRIPTION_LIMIT)}`
}
export type MetadataLogsEventSelector = typeof MetadataLogsEventSelector.Type
export type MetadataLogsCategory = typeof MetadataLogsCategory.Type
export type MetadataLogsGroupCategory = typeof MetadataLogsGroupCategory.Type
export type MetadataLogsAuditSource = typeof MetadataLogsAuditSource.Type
export type MetadataLogsPreset = typeof MetadataLogsPreset.Type
export type MetadataLogsBatchRouteInput = typeof MetadataLogsBatchRouteInput.Type
export type MetadataLogsEventType = typeof MetadataLogsEventType.Type
export type MetadataLogsSource = typeof MetadataLogsSource.Type
export type MetadataLogsActor = typeof MetadataLogsActor.Type
export type MetadataLogsChange = typeof MetadataLogsChange.Type
export type MetadataLogsEvent = typeof MetadataLogsEvent.Type
export type MetadataLogsRoute = typeof MetadataLogsRoute.Type
export type MetadataLogsEventRoute = typeof MetadataLogsEventRoute.Type
export type MetadataLogsSettings = typeof MetadataLogsSettings.Type
export type MetadataLogsBinding = typeof MetadataLogsBinding.Type
export type MetadataLogsDeliveryState = typeof MetadataLogsDeliveryState.Type
export type MetadataLogsEmbed = typeof MetadataLogsEmbed.Type
export type MetadataLogsGrant = typeof MetadataLogsGrant.Type
export type MetadataLogsDelivery = typeof MetadataLogsDelivery.Type
export type MetadataLogsPresentation = typeof MetadataLogsPresentation.Type
export type MetadataLogsRecord = typeof MetadataLogsRecord.Type
export type MetadataLogsCounters = typeof MetadataLogsCounters.Type
export type MetadataLogsManageResult = typeof MetadataLogsManageResult.Type
export type MetadataLogsWorkResult = typeof MetadataLogsWorkResult.Type
export type MetadataLogsAdmitResult = typeof MetadataLogsAdmitResult.Type
export type MetadataLogsContext = typeof MetadataLogsContext.Type
export type MetadataLogsPrivateRead = typeof MetadataLogsPrivateRead.Type
export type MetadataLogsObservation = typeof MetadataLogsObservation.Type
export type MetadataConfigurationOperation = typeof MetadataConfigurationOperation.Type
export type MetadataLogsConfigurationOperation = typeof MetadataLogsConfigurationOperation.Type
export type MetadataLogsManageOperation = typeof MetadataLogsManageOperation.Type
export type MetadataLogsManageRequest = typeof MetadataLogsManageRequest.Type
export type MetadataLogsAdmitRequest = typeof MetadataLogsAdmitRequest.Type
export type MetadataLogsQueryOperation = typeof MetadataLogsQueryOperation.Type
export type MetadataLogsQueryRequest = typeof MetadataLogsQueryRequest.Type
export type MetadataLogsWorkOperation = typeof MetadataLogsWorkOperation.Type
export type MetadataLogsWorkRequest = typeof MetadataLogsWorkRequest.Type
export type MetadataLogsQueryResult = typeof MetadataLogsQueryResult.Type
export type MetadataLogsEventInput = typeof MetadataLogsEventInput.Type
