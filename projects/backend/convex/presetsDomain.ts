import type { LevelingLevelUp, LevelingRewardMode } from "@neonflux/contracts/leveling"
import type { AutomodRule, ModerationSettings } from "@neonflux/contracts/moderation"
import type { PresetChange, PresetName } from "@neonflux/contracts/presets"
import type { TicketVisibility } from "@neonflux/contracts/tickets"
import { fail } from "./validation.ts"

/** The rule fields a preset sets. Other fields of an existing rule of the same name, such as exemptions, stay as they are */
type PresetRule = Pick<AutomodRule, "name" | "type" | "action" | "threshold" | "windowSeconds" | "durationSeconds">
type ModerationPatch = Partial<
    Pick<
        ModerationSettings,
        | "manualModerationEnabled"
        | "appealsEnabled"
        | "warningPenaltyEnabled"
        | "warningPenaltyCount"
        | "warningPenaltyDays"
        | "warningPenaltySeconds"
        | "automodEnabled"
        | "automodMode"
        | "automodBotMessagesEnabled"
        | "securityEnabled"
        | "securityMode"
        | "joinEnabled"
        | "joinThreshold"
        | "joinWindowSeconds"
        | "joinDefcon2"
        | "joinPauseInvites"
        | "altGuardEnabled"
        | "altAction"
        | "altQuarantineSeconds"
        | "altMinAccountAgeHours"
        | "altRequireAvatar"
        | "altFlagSpammer"
        | "altBanEvaderNames"
        | "altSuspiciousNames"
        | "probationEnabled"
        | "probationMinutes"
        | "probationBlockLinks"
        | "probationBlockInvites"
        | "probationBlockAttachments"
        | "probationBlockForwards"
        | "probationAction"
        | "probationDurationSeconds"
    >
>
export interface PresetStarterCategory {
    name: string
    visibility: TicketVisibility
    description: string
    questions: readonly string[]
}
export interface PresetDefinition {
    name: PresetName
    kind: "community" | "security"
    description: string
    moderation?: ModerationPatch
    rules?: PresetRule[]
    lockdown?: { pauseInvites?: boolean; pauseMemberDms?: boolean; endLiveStages?: boolean }
    leveling?: {
        enabled: boolean
        xpPerMessage?: number
        cooldownSeconds?: number
        rewardMode?: LevelingRewardMode
        levelUp?: LevelingLevelUp | null
    }
    tickets?: {
        enabled: boolean
        retentionDays?: number
        starterCategory?: PresetStarterCategory
    }
    helpdesk?: { nudgeHours?: number | null }
    events?: { enabled: boolean; threads?: boolean }
    profile?: { enabled: boolean; cooldownSeconds?: number | null }
    giveaways?: { enabled: boolean }
    reminders?: { enabled: boolean; memberLimit?: number }
    publishing?: { enabled: boolean }
    analytics?: { enabled: boolean }
}
const rule = (
    name: string,
    type: AutomodRule["type"],
    action: AutomodRule["action"],
    threshold: number,
    windowSeconds: number,
    durationSeconds = 600,
): PresetRule => ({ name, type, action, threshold, windowSeconds, durationSeconds })
// Community presets configure server engagement and support features. Security presets configure moderation, automod
// rules named preset-* and lockdown preparation without overlapping community presets. Neither ever touches channels,
// roles or existing manager definitions
export const PRESETS: readonly PresetDefinition[] = [
    {
        name: "gaming",
        kind: "community",
        description:
            "Active leveling with level-up messages, events with threads, profiles, giveaways, reminders, publishing and analytics",
        leveling: {
            enabled: true,
            xpPerMessage: 20,
            cooldownSeconds: 60,
            rewardMode: "stack",
            levelUp: { channelId: null, rewardsOnly: false },
        },
        events: { enabled: true, threads: true },
        profile: { enabled: true, cooldownSeconds: 30 },
        giveaways: { enabled: true },
        reminders: { enabled: true, memberLimit: 15 },
        publishing: { enabled: true },
        analytics: { enabled: true },
    },
    {
        name: "support",
        kind: "community",
        description:
            "Private support tickets with a starter category, 90-day history, help desk follow-ups, publishing, reminders, analytics and leveling off",
        tickets: {
            enabled: true,
            retentionDays: 90,
            starterCategory: {
                name: "support",
                visibility: "private",
                description: "Private help requests handled by server staff",
                questions: ["What do you need help with?", "What details or steps should staff know?"],
            },
        },
        helpdesk: { nudgeHours: 12 },
        publishing: { enabled: true },
        reminders: { enabled: true, memberLimit: 10 },
        analytics: { enabled: true },
        leveling: { enabled: false },
    },
    {
        name: "creator",
        kind: "community",
        description:
            "Events with threads, giveaways, publishing, member profiles, relaxed leveling with reward-only notices, reminders and analytics",
        events: { enabled: true, threads: true },
        giveaways: { enabled: true },
        publishing: { enabled: true },
        profile: { enabled: true, cooldownSeconds: 60 },
        leveling: {
            enabled: true,
            xpPerMessage: 10,
            cooldownSeconds: 120,
            rewardMode: "stack",
            levelUp: { channelId: null, rewardsOnly: true },
        },
        reminders: { enabled: true, memberLimit: 10 },
        analytics: { enabled: true },
    },
    {
        name: "relaxed",
        kind: "security",
        description:
            "Manual moderation, appeals, automod deleting spam, dangerous files and lookalike links, passive alt screening and invite-pause lockdown prep",
        moderation: {
            manualModerationEnabled: true,
            appealsEnabled: true,
            warningPenaltyEnabled: false,
            automodEnabled: true,
            automodMode: "enforce",
            automodBotMessagesEnabled: false,
            securityEnabled: true,
            securityMode: "enforce",
            joinEnabled: false,
            joinDefcon2: false,
            joinPauseInvites: false,
            altGuardEnabled: true,
            altAction: "log",
            altMinAccountAgeHours: 12,
            altRequireAvatar: false,
            altFlagSpammer: true,
            altBanEvaderNames: true,
            altSuspiciousNames: true,
            probationEnabled: false,
        },
        rules: [
            rule("preset-spam", "spam", "delete", 8, 10),
            rule("preset-lookalikes", "deceptive-links", "delete", 1, 1),
            rule("preset-attachments", "attachments", "delete", 1, 1),
        ],
        lockdown: { pauseInvites: true, pauseMemberDms: false, endLiveStages: false },
    },
    {
        name: "balanced",
        kind: "security",
        description:
            "Layered automod for spam, repeats, mentions, channel bursts, raids and dangerous files, warning timeouts, join-burst, alt guard and 15-min probation",
        moderation: {
            manualModerationEnabled: true,
            appealsEnabled: true,
            warningPenaltyEnabled: true,
            warningPenaltyCount: 3,
            warningPenaltyDays: 30,
            warningPenaltySeconds: 3600,
            automodEnabled: true,
            automodMode: "enforce",
            automodBotMessagesEnabled: false,
            securityEnabled: true,
            securityMode: "enforce",
            joinEnabled: true,
            joinThreshold: 10,
            joinWindowSeconds: 30,
            joinDefcon2: false,
            joinPauseInvites: true,
            altGuardEnabled: true,
            altAction: "log",
            altMinAccountAgeHours: 24,
            altRequireAvatar: false,
            altFlagSpammer: true,
            altBanEvaderNames: true,
            altSuspiciousNames: true,
            probationEnabled: true,
            probationMinutes: 15,
            probationBlockLinks: true,
            probationBlockInvites: true,
            probationBlockAttachments: false,
            probationBlockForwards: false,
            probationAction: "delete",
        },
        rules: [
            rule("preset-spam", "spam", "delete", 6, 10),
            rule("preset-repeat", "repeat", "delete", 4, 30),
            rule("preset-mentions-single", "mentions", "delete", 6, 1),
            rule("preset-mentions", "mention-rate", "delete", 12, 30),
            rule("preset-lookalikes", "deceptive-links", "delete", 1, 1),
            rule("preset-attachments", "attachments", "delete", 1, 1),
            rule("preset-channel-burst", "channel-burst", "timeout", 4, 15, 600),
            rule("preset-raid-wave", "raid-wave", "delete", 4, 20),
        ],
        lockdown: { pauseInvites: true, pauseMemberDms: true, endLiveStages: false },
    },
    {
        name: "strict",
        kind: "security",
        description:
            "Timeouts for spam, mentions, channel bursts and raids, webhook and link checks, alt quarantine, 30-min probation, DEFCON 2 join bursts and full lockdown",
        moderation: {
            manualModerationEnabled: true,
            appealsEnabled: true,
            warningPenaltyEnabled: true,
            warningPenaltyCount: 2,
            warningPenaltyDays: 30,
            warningPenaltySeconds: 21600,
            automodEnabled: true,
            automodMode: "enforce",
            automodBotMessagesEnabled: true,
            securityEnabled: true,
            securityMode: "enforce",
            joinEnabled: true,
            joinThreshold: 5,
            joinWindowSeconds: 30,
            joinDefcon2: true,
            joinPauseInvites: true,
            altGuardEnabled: true,
            altAction: "quarantine",
            altQuarantineSeconds: 3600,
            altMinAccountAgeHours: 72,
            altRequireAvatar: true,
            altFlagSpammer: true,
            altBanEvaderNames: true,
            altSuspiciousNames: true,
            probationEnabled: true,
            probationMinutes: 30,
            probationBlockLinks: true,
            probationBlockInvites: true,
            probationBlockAttachments: true,
            probationBlockForwards: true,
            probationAction: "timeout",
            probationDurationSeconds: 600,
        },
        rules: [
            rule("preset-spam", "spam", "timeout", 5, 10, 600),
            rule("preset-repeat", "repeat", "delete", 3, 30),
            rule("preset-mentions-single", "mentions", "timeout", 5, 1, 600),
            rule("preset-mentions", "mention-rate", "timeout", 8, 30, 600),
            rule("preset-links", "link-rate", "delete", 5, 30),
            rule("preset-lookalikes", "deceptive-links", "timeout", 1, 1, 900),
            rule("preset-attachments", "attachments", "delete", 1, 1),
            rule("preset-channel-burst", "channel-burst", "timeout", 3, 15, 1800),
            rule("preset-raid-wave", "raid-wave", "timeout", 3, 20, 900),
        ],
        lockdown: { pauseInvites: true, pauseMemberDms: true, endLiveStages: true },
    },
]
export function presetDefinition(value: unknown): PresetDefinition {
    return (
        PRESETS.find((preset) => preset.name === value) ??
        fail(404, "Unknown preset. Presets are gaming, support, creator, relaxed, balanced and strict")
    )
}

const labels: Record<string, string> = {
    manualModerationEnabled: "manual moderation",
    appealsEnabled: "appeals",
    warningPenaltyEnabled: "automatic warning timeout",
    warningPenaltyCount: "warning limit count",
    warningPenaltyDays: "warning limit days",
    warningPenaltySeconds: "warning timeout seconds",
    automodEnabled: "automod",
    automodMode: "automod mode",
    automodBotMessagesEnabled: "automod checks webhook and bot messages",
    securityEnabled: "security",
    securityMode: "security mode",
    joinEnabled: "join-burst detection",
    joinThreshold: "join-burst threshold",
    joinWindowSeconds: "join-burst window seconds",
    joinDefcon2: "DEFCON 2 on join bursts",
    joinPauseInvites: "pause invites on join bursts",
    altGuardEnabled: "alt-account screening",
    altAction: "alt-account action",
    altQuarantineSeconds: "alt-account quarantine seconds",
    altMinAccountAgeHours: "alt-account minimum age hours",
    altRequireAvatar: "alt-account require avatar",
    altFlagSpammer: "alt-account flag spammer accounts",
    altBanEvaderNames: "alt-account flag ban-evader names",
    altSuspiciousNames: "alt-account flag suspicious names",
    probationEnabled: "new-member probation",
    probationMinutes: "new-member probation minutes",
    probationBlockLinks: "probation blocks links",
    probationBlockInvites: "probation blocks invites",
    probationBlockAttachments: "probation blocks attachments",
    probationBlockForwards: "probation blocks forwards",
    probationAction: "probation action",
    probationDurationSeconds: "probation timeout seconds",
    "leveling.xpPerMessage": "XP per message",
    "leveling.cooldownSeconds": "XP cooldown seconds",
    "leveling.rewardMode": "level reward mode",
    "leveling.levelUp": "level-up messages",
    "tickets.retentionDays": "ticket history days",
    "helpdesk.nudgeHours": "help desk reply reminder hours",
    "events.threads": "event discussion threads",
    "profile.enabled": "profiles",
    "profile.cooldownSeconds": "profile cooldown seconds",
    "reminders.memberLimit": "reminders per member",
    "lockdown.pauseInvites": "lockdown pauses invites",
    "lockdown.pauseMemberDms": "lockdown pauses member DMs",
    "lockdown.endLiveStages": "lockdown ends live stages",
}
export const settingLabel = (family: string, key: string) =>
    labels[`${family}.${key}`] ?? (key === "enabled" ? family : (labels[key] ?? key))
export const shown = (value: unknown) =>
    value === undefined || value === null
        ? "none"
        : typeof value === "boolean"
          ? value
              ? "on"
              : "off"
          : value === "dry-run"
            ? "test mode"
            : value === "enforce"
              ? "enforcing"
              : // oxlint-disable-next-line typescript/no-base-to-string -- Preset settings hold booleans, numbers and words
                String(value)
export const sameLevelUp = (a: LevelingLevelUp | null | undefined, b: LevelingLevelUp | null | undefined) =>
    (!a && !b) || (!!a && !!b && a.channelId === b.channelId && a.rewardsOnly === b.rewardsOnly)
export function levelUpText(value: LevelingLevelUp | null | undefined) {
    if (!value) return "off"
    const where = value.channelId === null ? "in channel" : "dedicated channel"
    return value.rewardsOnly ? `${where} (reward levels only)` : where
}
export function ticketCategoryText(value: Pick<PresetStarterCategory, "visibility" | "questions">) {
    const count = value.questions.length
    return count ? `${value.visibility}, ${count} intake ${count === 1 ? "question" : "questions"}` : value.visibility
}
const durationText = (seconds: number) =>
    seconds % 60 === 0 ? `${seconds / 60} ${seconds === 60 ? "minute" : "minutes"}` : `${seconds} seconds`
/** A rule as a preview shows it, such as "spam, delete at 6 in 10 seconds" */
export function ruleText(
    value: Pick<AutomodRule, "type" | "action" | "threshold" | "windowSeconds" | "durationSeconds"> & {
        enabled?: boolean
    },
) {
    const action = value.action === "timeout" ? `timeout of ${durationText(value.durationSeconds)}` : value.action
    const at =
        value.type === "deceptive-links" || value.type === "attachments"
            ? ""
            : value.type === "mentions"
              ? ` at ${value.threshold} per message`
              : value.type === "channel-burst"
                ? ` at ${value.threshold} channels in ${value.windowSeconds} seconds`
                : value.type === "raid-wave"
                  ? ` at ${value.threshold} accounts in ${value.windowSeconds} seconds`
                  : ` at ${value.threshold} in ${value.windowSeconds} seconds`
    return `${value.type}, ${action}${at}${value.enabled === false ? ", disabled" : ""}`
}
/** A short code that changes with the preview. It binds a confirmation to what the manager saw, not a secret */
export function previewToken(name: string, changes: PresetChange[]) {
    let hash = 2166136261
    for (const char of JSON.stringify([name, changes])) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0
    return hash.toString(16).padStart(8, "0")
}
