import { Schema } from "effect"
import { Id, Int, List, Millis, SERVER_ROLES } from "./common.ts"
import { StaffClass } from "./moderation.ts"
import { AlertAction } from "./alerts.ts"
import { BOT_RIGHTS, BotRight, RightsSettings } from "./rights.ts"

// What !setup, !health and the dashboard permission check read, the bot's answer to that check, and the recovery inbox

/** A check keeps at most 50 problems */
export const SETUP_PROBLEM_LIMIT = 50
/** A recovery inbox shows at most 100 entries */
export const RECOVERY_LIMIT = 100
const sections = [
    "custom",
    "auto",
    "moderation",
    "cleanup",
    "logs",
    "reaction",
    "autorole",
    "verification",
    "rolepicker",
    "temproles",
    "onboarding",
    "publishing",
    "greetings",
    "schedules",
    "tickets",
    "leveling",
    "milestones",
    "suggestions",
    "events",
    "voice",
    "analytics",
    "sticky",
    "sidebar",
    "alerts",
    "helpdesk",
    "lfg",
    "showcase",
    "profile",
    "youtube",
    "twitch",
    "feeds",
    "freegames",
    "counters",
    "boards",
    "reminders",
    "giveaways",
    "links",
    "reports",
    "lockdown",
    "antinuke",
    "jail",
    "rights",
] as const
export const DashboardOverviewSection = Schema.Literals(sections)
export type DashboardOverviewSection = typeof DashboardOverviewSection.Type
/** On is enabled and able to act, setup is enabled but missing what it needs, such as a channel or a first definition, and off is disabled */
export const DashboardOverviewState = Schema.Literals(["on", "setup", "off"])
export type DashboardOverviewState = typeof DashboardOverviewState.Type
const role = Schema.Struct({ id: Id, name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)) })
const permissions = List(Schema.String.check(Schema.isPattern(/^[A-Za-z]{1,40}$/)), 40).check(Schema.isMinLength(1))
/**
 * One problem the bot found with its own access. permissions are keys of the SDK's Permissions, such as KickMembers, that the bot
 * lacks server-wide for an enabled feature. roles are roles an enabled feature assigns that rank at or above the bot's highest role.
 * general covers what every feature needs, such as sending replies.
 * The safety audit adds roles that give dangerous permissions to many members, with members absent for the everyone role,
 * staff roles that lack the permissions their staff class's commands check, and role features that are on while Fluxer's
 * verification level is set, which Fluxer skips for any member with a role
 */
export const SetupProblem = Schema.Union([
    Schema.Struct({
        kind: Schema.Literal("permissions"),
        feature: Schema.Literals([...sections, "general"]),
        permissions,
    }),
    Schema.Struct({
        kind: Schema.Literal("hierarchy"),
        feature: DashboardOverviewSection,
        // The roles a feature assigns that rank at or above the bot are roles of the server, which Fluxer allows 250 of
        roles: List(role, SERVER_ROLES),
    }),
    /** Roles a feature still gives although they are gone from the server. Their names went with them, so name repeats the ID */
    Schema.Struct({
        kind: Schema.Literal("deleted-roles"),
        feature: DashboardOverviewSection,
        roles: List(role, SERVER_ROLES),
    }),
    Schema.Struct({
        kind: Schema.Literal("gateway"),
        state: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(32)),
    }),
    Schema.Struct({ kind: Schema.Literal("dangerous-role"), role, permissions, members: Schema.optionalKey(Int()) }),
    Schema.Struct({ kind: Schema.Literal("staff-permissions"), staffClass: StaffClass, role, permissions }),
    Schema.Struct({ kind: Schema.Literal("antinuke-rank"), roles: List(role, SERVER_ROLES) }),
    Schema.Struct({ kind: Schema.Literal("rights-limits"), rights: List(BotRight, BOT_RIGHTS.length) }),
    Schema.Struct({
        kind: Schema.Literal("verification-bypass"),
        features: List(DashboardOverviewSection, 20).check(Schema.isMinLength(1)),
    }),
    /** Members outside staff can read a channel that gets security logs or, with feature reports, the one chosen for member reports */
    Schema.Struct({
        kind: Schema.Literal("security-log-public"),
        channel: role,
        feature: Schema.optionalKey(Schema.Literal("reports")),
    }),
])
export type SetupProblem = typeof SetupProblem.Type
export const SetupStatusRequest = Schema.Struct({ serverId: Id })
export type SetupStatusRequest = typeof SetupStatusRequest.Type
const ids = Schema.mutable(Schema.Array(Id))
/**
 * Each section's state, the roles each feature assigns and the moderation staff roles.
 * threadFeatures lists the features that start discussion threads, which need Create public threads, and alertActions the
 * security alert actions that are on with their alert, which need their own permissions
 */
export const SetupStatus = Schema.Struct({
    sections: Schema.mutable(
        Schema.Array(Schema.Struct({ id: DashboardOverviewSection, state: DashboardOverviewState })),
    ),
    managedRoles: Schema.mutable(Schema.Array(Schema.Struct({ feature: DashboardOverviewSection, roleIds: ids }))),
    staffRoleIds: Schema.Record(StaffClass, ids),
    threadFeatures: Schema.mutable(Schema.Array(DashboardOverviewSection)),
    alertActions: Schema.optionalKey(Schema.mutable(Schema.Array(AlertAction))),
    /** Bot-only staff rights, while they are on, so the safety audit reads what roles hold through NeonFlux */
    rights: Schema.optionalKey(RightsSettings),
    /** Channels currently receiving security or invite logs, checked for public readability by the safety audit */
    securityLogChannelIds: Schema.optionalKey(List(Id, 20)),
    /** The staff channel of member reports, checked the same way */
    reportChannelId: Schema.optionalKey(Id),
})
export type SetupStatus = typeof SetupStatus.Type
export const SetupReadyRequest = Schema.Struct({ serverId: Id })
export type SetupReadyRequest = typeof SetupReadyRequest.Type
/** Whether the website waits for a permission check from the bot */
export const SetupReadyResult = Schema.Struct({ queued: Schema.Boolean })
export type SetupReadyResult = typeof SetupReadyResult.Type
/** How many kinds of failures and of Fluxerly's warnings a report holds, the latest ones */
export const REPORT_KINDS = 20
// A fixed name from the code: An error class, a code, a step or a backend path. A sentence, a mention or an ID does not fit
const FixedName = Schema.String.check(Schema.isPattern(/^[A-Za-z/][A-Za-z_./-]{0,59}$/))
const Release = Schema.String.check(Schema.isPattern(/^(?:\d{1,5}\.\d{1,5}\.\d{1,5}(?:-[a-z]+(?:\.\d+)*)?|unknown)$/))
const seen = { count: Int(1), lastAt: Millis }
/** One kind of failed work on a server, as causeSummary names it */
export const BotFailure = Schema.Struct({
    error: FixedName,
    /** True for a bug in the bot rather than a failure it expects */
    defect: Schema.optionalKey(Schema.Literal(true)),
    status: Schema.optionalKey(Int(100, 599)),
    code: Schema.optionalKey(FixedName),
    stage: Schema.optionalKey(FixedName),
    operation: Schema.optionalKey(FixedName),
    route: Schema.optionalKey(FixedName),
    reason: Schema.optionalKey(FixedName),
    outcome: Schema.optionalKey(FixedName),
    ...seen,
})
export type BotFailure = typeof BotFailure.Type
/** One kind of warning Fluxerly logged for the whole bot, by its record code */
export const FluxerWarning = Schema.Struct({ code: FixedName, ...seen })
export type FluxerWarning = typeof FluxerWarning.Type
/**
 * What the bot adds to a permission check for the dashboard's problem report: What it runs on and what went wrong since it
 * started, in fixed names, numbers and times only. The totals count for the whole bot, on every server it serves
 */
export const BotReport = Schema.Struct({
    /** The first seven characters of the commit the bot's image was built from, or source for a bot run from a checkout */
    commit: Schema.String.check(Schema.isPattern(/^(?:[0-9a-f]{7}|source)$/)),
    fluxerly: Release,
    node: Release,
    startedAt: Millis,
    totals: Schema.Struct({
        reconnects: Int(),
        rateLimitWaits: Int(),
        eventsDropped: Int(),
        handlerFailures: Int(),
    }),
    failures: List(BotFailure, REPORT_KINDS),
    fluxer: List(FluxerWarning, REPORT_KINDS),
})
export type BotReport = typeof BotReport.Type
/** unasked is a check !health made, which becomes the latest one although the website asked for none */
export const SetupRecordRequest = Schema.Struct({
    serverId: Id,
    problems: List(SetupProblem, SETUP_PROBLEM_LIMIT),
    unasked: Schema.optionalKey(Schema.Literal(true)),
    report: Schema.optionalKey(BotReport),
})
export type SetupRecordRequest = typeof SetupRecordRequest.Type
/** recorded is false for a late answer, since the website already reports that the bot did not answer */
export const SetupRecordResult = Schema.Struct({ recorded: Schema.Boolean })
export type SetupRecordResult = typeof SetupRecordResult.Type
export const RecoverySource = Schema.Literals([
    "publishing",
    "schedules",
    "events",
    "suggestions",
    "roles",
    "temproles",
    "tickets",
    "cleanup",
    "greetings",
    "milestones",
    "logs",
    "helpdesk",
    "youtube",
    "twitch",
    "feeds",
    "counters",
    "boards",
    "sticky",
    "giveaways",
    "lockdown",
    "antinuke",
    "jail",
    "rights",
    "defcon",
    "removals",
])
export type RecoverySource = typeof RecoverySource.Type
/**
 * One entry of the recovery inbox. A work entry says what happened, when, and the command or step that resolves it, and one without at
 * describes the current state. A setup entry is a problem the latest permission check found, and a feature entry a feature that is on but
 * cannot act yet
 */
export const RecoveryEntry = Schema.Union([
    Schema.Struct({
        kind: Schema.Literal("work"),
        source: RecoverySource,
        at: Schema.optionalKey(Schema.Finite),
        summary: Schema.String,
        next: Schema.String,
        /** The page that settles it, where the source alone does not say */
        section: Schema.optionalKey(DashboardOverviewSection),
    }),
    Schema.Struct({ kind: Schema.Literal("setup"), at: Schema.Finite, problem: SetupProblem }),
    Schema.Struct({ kind: Schema.Literal("feature"), feature: DashboardOverviewSection }),
])
export type RecoveryEntry = typeof RecoveryEntry.Type
/** With removalsBefore, the answer holds only the next page of stopped role removals, those that started before it */
export const RecoveryListRequest = Schema.Struct({ serverId: Id, removalsBefore: Schema.optionalKey(Schema.Finite) })
export type RecoveryListRequest = typeof RecoveryListRequest.Type
/**
 * The recovery inbox, current state first and then newest first. truncated is true when it held more entries than it shows.
 * nextRemovalsBefore continues the stopped role removals past the 10 shown, which the inbox lists with when each started. cut names the
 * other sources that list only their newest entries and may hold more
 */
export const RecoveryInbox = Schema.Struct({
    serverId: Id,
    entries: List(RecoveryEntry, RECOVERY_LIMIT),
    truncated: Schema.Boolean,
    nextRemovalsBefore: Schema.optionalKey(Schema.Finite),
    cut: Schema.optionalKey(List(RecoverySource, RecoverySource.literals.length)),
})
export type RecoveryInbox = typeof RecoveryInbox.Type
