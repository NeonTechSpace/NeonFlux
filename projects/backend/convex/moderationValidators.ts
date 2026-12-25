import { v } from "convex/values"

export const botRight = v.union(
    v.literal("kick"),
    v.literal("ban"),
    v.literal("timeout"),
    v.literal("purge"),
    v.literal("slowmode"),
    v.literal("lock"),
    v.literal("quarantine"),
    v.literal("jail"),
)
export const rightsLimit = v.object({ count: v.number(), minutes: v.number() })
export const moderationAction = v.union(
    v.literal("log"),
    v.literal("warn"),
    v.literal("kick"),
    v.literal("ban"),
    v.literal("unban"),
    v.literal("timeout"),
    v.literal("untimeout"),
    v.literal("delete"),
    v.literal("purge"),
    v.literal("slowmode"),
    v.literal("lock"),
    v.literal("unlock"),
    v.literal("quarantine"),
    v.literal("release"),
    v.literal("jail"),
    v.literal("unjail"),
)
export const moderationOrigin = v.union(
    v.literal("manual"),
    v.literal("automod"),
    v.literal("security"),
    v.literal("penalty"),
    v.literal("jail"),
)
export const moderationCaseOutcome = v.union(
    v.literal("pending"),
    v.literal("succeeded"),
    v.literal("failed"),
    v.literal("uncertain"),
)
export const moderationDeliveryOutcome = v.union(
    v.literal("none"),
    v.literal("pending"),
    v.literal("sent"),
    v.literal("failed"),
    v.literal("uncertain"),
)
export const securityRecoveryType = v.union(v.literal("timeout"), v.literal("lock"), v.literal("ban"))
export const securityRecoveryStatus = v.union(v.literal("pending"), v.literal("active"), v.literal("uncertain"))
export const securityIncidentKind = v.union(
    v.literal("join-burst"),
    v.literal("honeypot"),
    v.literal("watchlist"),
    v.literal("alt-guard"),
    v.literal("probation"),
    v.literal("raid-wave"),
)
export const moderationAppealStatus = v.union(
    v.literal("open"),
    v.literal("accepted"),
    v.literal("rejected"),
    v.literal("withdrawn"),
)
export const moderationCorrectionType = v.union(v.literal("reason"), v.literal("void"))
// mention and link rows hold a message's mention or link count for the rolling limits; raid rows track shared message hashes
export const moderationWindowKind = v.union(
    v.literal("message"),
    v.literal("join"),
    v.literal("mention"),
    v.literal("link"),
    v.literal("raid"),
)

const enforcementMode = v.union(v.literal("dry-run"), v.literal("enforce"))
const nullableString = v.union(v.string(), v.null())

export const moderationSettings = v.object({
    staffRoleIds: v.object({
        moderation: v.array(v.string()),
        cases: v.array(v.string()),
        automod: v.array(v.string()),
        security: v.array(v.string()),
        appeals: v.array(v.string()),
    }),
    logChannelId: nullableString,
    manualModerationEnabled: v.boolean(),
    automodEnabled: v.boolean(),
    automodMode: enforcementMode,
    automodBotMessagesEnabled: v.boolean(),
    securityEnabled: v.boolean(),
    securityMode: enforcementMode,
    joinEnabled: v.boolean(),
    joinThreshold: v.number(),
    joinWindowSeconds: v.number(),
    joinDefcon2: v.boolean(),
    honeypotEnabled: v.boolean(),
    honeypotChannelIds: v.array(v.string()),
    watchlistEnabled: v.boolean(),
    appealsEnabled: v.boolean(),
    defcon: v.union(v.literal(1), v.literal(2), v.literal(3)),
    caseRetentionDays: v.optional(v.union(v.number(), v.null())),
    warningPenaltyEnabled: v.optional(v.boolean()),
    warningPenaltyCount: v.optional(v.number()),
    warningPenaltyDays: v.optional(v.number()),
    warningPenaltySeconds: v.optional(v.number()),
    reportChannelId: v.optional(nullableString),
    reportHourlyLimit: v.optional(v.number()),
    joinPauseInvites: v.optional(v.boolean()),
    altGuardEnabled: v.optional(v.boolean()),
    altMinAccountAgeHours: v.optional(v.number()),
    altRequireAvatar: v.optional(v.boolean()),
    altFlagSpammer: v.optional(v.boolean()),
    altBanEvaderNames: v.optional(v.boolean()),
    altSuspiciousNames: v.optional(v.boolean()),
    altAction: v.optional(v.union(v.literal("log"), v.literal("quarantine"), v.literal("jail"))),
    altQuarantineSeconds: v.optional(v.number()),
    probationEnabled: v.optional(v.boolean()),
    probationMinutes: v.optional(v.number()),
    probationBlockLinks: v.optional(v.boolean()),
    probationBlockInvites: v.optional(v.boolean()),
    probationBlockAttachments: v.optional(v.boolean()),
    probationBlockForwards: v.optional(v.boolean()),
    probationAction: v.optional(v.union(v.literal("log"), v.literal("delete"), v.literal("timeout"))),
    probationDurationSeconds: v.optional(v.number()),
    probationExemptRoleIds: v.optional(v.array(v.string())),
})

export const automodRule = v.object({
    name: v.string(),
    type: v.union(
        v.literal("spam"),
        v.literal("repeat"),
        v.literal("mentions"),
        v.literal("words"),
        v.literal("domains"),
        v.literal("invites"),
        v.literal("mention-rate"),
        v.literal("link-rate"),
        v.literal("deceptive-links"),
        v.literal("channel-burst"),
        v.literal("attachments"),
        v.literal("raid-wave"),
    ),
    enabled: v.boolean(),
    priority: v.number(),
    action: v.union(v.literal("log"), v.literal("delete"), v.literal("warn"), v.literal("timeout")),
    threshold: v.number(),
    windowSeconds: v.number(),
    durationSeconds: v.number(),
    patterns: v.array(v.string()),
    domainMode: v.union(v.literal("block"), v.literal("allow")),
    channelIds: v.array(v.string()),
    exemptChannelIds: v.array(v.string()),
    exemptRoleIds: v.array(v.string()),
})

export const permissionOverwrite = v.object({ exists: v.boolean(), allow: v.string(), deny: v.string() })
export const providerObservation = v.object({
    observedAt: v.number(),
    timeoutUntil: v.optional(nullableString),
    banned: v.optional(v.boolean()),
    banExpiresAt: v.optional(nullableString),
    memberPresent: v.optional(v.boolean()),
    overwrite: v.optional(permissionOverwrite),
    slowmodeSeconds: v.optional(v.number()),
})

export const moderationGrant = v.object({
    actionId: v.string(),
    caseNo: v.number(),
    sourceId: v.string(),
    action: moderationAction,
    targetId: v.optional(v.string()),
    channelId: v.optional(v.string()),
    messageIds: v.optional(v.array(v.string())),
    durationSeconds: v.optional(v.number()),
    slowmodeSeconds: v.optional(v.number()),
    expectedSlowmodeSeconds: v.optional(v.number()),
    reason: v.string(),
    expectedTimeoutUntil: v.optional(nullableString),
    restoreTimeoutUntil: v.optional(nullableString),
    overwrite: v.optional(permissionOverwrite),
    expectedOverwrite: v.optional(permissionOverwrite),
    ownedPermissions: v.optional(v.string()),
    recoveryId: v.optional(v.string()),
    viaRight: v.optional(botRight),
    rightRoleIds: v.optional(v.array(v.string())),
    jailRoleId: v.optional(v.string()),
    expectedRoleIds: v.optional(v.array(v.string())),
    restoreRoleIds: v.optional(v.array(v.string())),
})
