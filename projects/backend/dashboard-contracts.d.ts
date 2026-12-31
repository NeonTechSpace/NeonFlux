/** The backend's public functions, typed by their own definitions. The website calls them through these types and never imports backend code */
export type DashboardApi = typeof api
export interface DashboardSession {
    sessionToken: string
    /** Short-lived browser capability scoped to dashboard reads and writes, never valid for session refresh, rotation, logout or verification */
    clientToken?: string
    /** Avatar is a Fluxer CDN image URL, or null when unavailable */
    user: { id: string; name: string; avatar?: string | null }
    /** Single-server deployments open straight on their one server, multi-server deployments start on a server picker */
    mode: "single" | "multi"
    /** Icon is a Fluxer CDN image URL, or null when the server has no icon */
    servers: Array<{ id: string; name: string; icon: string | null }>
    /** Servers where the user is a member without managing them, NeonFlux is installed and the server offers a member feature */
    memberServers?: Array<{ id: string; name: string; icon: string | null; features: DashboardMemberFeature[] }>
    expiresAt: number
    /** Remaining read-access duration in milliseconds computed from the backend clock */
    leaseRemainingMs?: number | undefined
}
/** Read-only server-side session lookup for SSR bootstrap without contacting Fluxer or mutating the session */
export type DashboardSessionPeek =
    | { status: "active"; session: DashboardSession; leaseRemainingMs?: number | undefined }
    | { status: "stale" }
    | { status: "invalid" }
/** The deployment's public website settings: its origin, null when unset, and the Fluxer OAuth application ID */
export interface DashboardWebConfig {
    websiteUrl: string | null
    clientId: string
}
/** Member features a server offers on the website: the role picker, showcases and profiles while they are on, the voice room page while it has a generator, and private cases once the server names a private data role */
export type DashboardMemberFeature = "rolepicker" | "showcase" | "profile" | "voice" | "private"
/**
 * The verification page's member list and the changes the viewer asked for. standing is verified for everyone whose access to the server stands,
 * staff for those who never have to verify, and earlier for someone who accepted other rules than the current ones
 */
export interface DashboardVerificationDesk {
    list: {
        requestedAt: number
        state: "queued" | "done" | "failed"
        filter: "waiting" | "verified" | "all"
        text: string
        offset: number
        members: Array<{
            id: string
            name: string
            username: string
            standing: "verified" | "staff" | "earlier" | "none"
        }>
        next?: number
        failure?: "access" | "indexing" | "error"
    } | null
    changes: Array<{
        memberId: string
        kind: "grant" | "revoke"
        state: "queued" | "done" | "failed"
        createdAt: number
        error?: string
    }>
}
/**
 * The viewer's latest access check for private cases. The bot answers it with its own Fluxer read: the viewer passes as the server owner
 * or while holding the private data role. A passed check serves views until validUntil. queued waits for the bot, and failed means the bot
 * did not answer in time or could not read Fluxer. roleConfigured is false while the server names no private data role, so only the owner passes
 */
export interface DashboardPrivateAccess {
    serverId: string
    roleConfigured: boolean
    /** What chat commands start with in this server */
    prefix?: string
    check: {
        state: "queued" | "passed" | "refused" | "failed"
        requestedAt: number
        checkedAt?: number
        validUntil?: number
        owner?: boolean
    } | null
    actions?: PrivateDataActionJob[]
}
export type DashboardPrivateActionQueueResult =
    { status: "checking" | "refused" | "failed" } | { status: "queued"; jobId: string }
/** One view of private data. Every view that returns data is recorded in the audit log */
export type DashboardPrivateView =
    | { type: "cases"; beforeCaseNo?: number }
    /** correctionsAfter continues the case's corrections after the creation time of the last one shown */
    | { type: "case"; caseNo: number; correctionsAfter?: number }
    | { type: "appeals"; beforeAppealNo?: number }
    | { type: "open-appeals"; afterAppealNo?: number }
    | { type: "incidents"; beforeIncidentNo?: number }
    | { type: "history"; userId: string; beforeCaseNo?: number }
    /** Unmasks up to 25 moderation cases visible on the current unified timeline page */
    | { type: "timeline-unmask"; caseNos: number[] }
/** Unmasked private fields returned only after live bot access verification */
export interface DashboardTimelineUnmaskedCase {
    caseNo: number
    targetId?: string
    reason: string
    ruleName?: string
    durationSeconds?: number
    correctionCount: number
    erased: boolean
    voided: boolean
}
/** Lists are newest first in pages of 25, and a next number continues with older entries. Waiting appeals are oldest first and continue with newer ones. An erased case or appeal keeps only its erasure marker */
export type DashboardPrivateData =
    | { type: "cases"; cases: ModerationCase[]; nextBeforeCaseNo?: number }
    | {
          type: "case"
          case: ModerationCase
          corrections: ModerationCorrection[]
          nextCorrectionsAfter?: number
          appeals: Appeal[]
      }
    | { type: "appeals"; appeals: Appeal[]; nextBeforeAppealNo?: number }
    | { type: "open-appeals"; appeals: Appeal[]; nextAfterAppealNo?: number }
    | { type: "incidents"; incidents: AntiNukeIncident[]; nextBeforeIncidentNo?: number }
    | { type: "history"; userId: string; cases: ModerationCase[]; nextBeforeCaseNo?: number; appeals: Appeal[] }
    | { type: "timeline-unmask"; cases: Record<string, DashboardTimelineUnmaskedCase> }
/** checking waits for a live check, which DashboardPrivateAccess reports. refused and failed repeat the latest check's answer */
export type DashboardPrivateResult =
    { status: "checking" | "refused" | "failed" } | { status: "ok"; data: DashboardPrivateData }
/** The start of a server export, which needs the same live check as private cases and passes the server owner only. refused also answers a passed check of someone else */
export type DashboardExportStart = { status: "checking" | "refused" | "failed" | "ok" }
/** expired means the owner's passed check ended, so the export continues after a new start */
export type DashboardExportPage = { status: "expired" } | { status: "ok"; page: ServerExportPage }
/** Canonical 6-value change source taxonomy shared across per-field revisions and sync conflict attribution */
export type FieldChangeSource = "dashboard" | "chat" | "mcp" | "preset" | "backup" | "system"
export interface FieldRevisionMeta {
    rev: number
    actorId: string
    actorName?: string
    source: FieldChangeSource
    at: number
}
export interface EditingPresenceEntry {
    tabId: string
    userId: string
    userName: string
    dirty: boolean
    scopeKey?: string
    updatedAt: number
    expiresAt: number
}
/** Dashboard views. Each section subscribes to the one view it shows */
export interface DashboardGeneralView {
    serverId: string
    prefix: string
    replyStyle: "embed" | "text"
    revision: number
    fieldMeta?: Record<string, FieldRevisionMeta>
}
/** The prefix is shown in the autorole chat command help */
export interface DashboardRoleWithdrawalSummary {
    withdrawalId: string
    scope: "panel" | "autorole"
    panelName?: string
    revision: number
    deletePanel: boolean
    status: "pending" | "blocked" | "complete"
    step: number
}
export interface DashboardRolesView {
    serverId: string
    general: { prefix: string }
    roles: {
        /** Whether the host set the Turnstile keys. Without them the website check works alone */
        turnstile?: "off" | "ready" | "broken"
        revision: number
        settings: RolesSettings
        panels: RolesPanel[]
        withdrawals?: DashboardRoleWithdrawalSummary[]
        jobs: DashboardListedRoleJob[]
        fieldMeta?: Record<string, FieldRevisionMeta>
    }
}
export interface DashboardMessagesView {
    serverId: string
    jobs: DashboardMessageJob[]
}
/** What a request was about: The kind of change, the item it names and the settings it changes. A member it names is left out */
export interface DashboardRequestSubject {
    type: string
    item?: string | number
    fields?: string[]
}
/** A recent request as pages list it, without its content */
interface ListedRequest {
    subject?: DashboardRequestSubject
    /** It failed, and a later request for the same setting was applied */
    retried?: true
}
/** Its operation is only there where a page follows the change with it, such as a renamed voice room */
export type DashboardListedJob = Omit<DashboardConfigurationJob, "operation"> &
    ListedRequest & { operation?: DashboardConfigurationJob["operation"] }
export type DashboardListedRoleJob = Omit<DashboardRoleJob, "operation" | "publication"> & ListedRequest
export type DashboardListedMetadataJob = DashboardMetadataJob & ListedRequest
/** One page of saved drafts and templates by kind and name. cursor reads the next page, or is null on the last */
export interface DashboardTemplatesView {
    serverId: string
    templates: Array<{ kind: "draft" | "template"; name: string; revision: number }>
    cursor: string | null
}
export interface DashboardOverview {
    integrations?: { youtube: boolean; twitch: boolean }
    serverId: string
    sections: Array<{ id: DashboardOverviewSection; state: DashboardOverviewState }>
    /** True when any feature is active, needs setup or any server setting or saved configuration exists */
    configured?: boolean
}
/** The latest permission check the bot ran for the dashboard. queued waits for the bot, failed means it did not answer in time */
export interface DashboardSetupCheck {
    serverId: string
    state: "queued" | "done" | "failed"
    requestedAt: number
    checkedAt?: number
    problems: SetupProblem[]
    /** What the bot said about itself with its latest answer, absent before one and from an older bot */
    report?: BotReport
}
/** Outcome of asking the bot for a fresh dashboard check or read. cooldown gives the remaining milliseconds before another request can queue */
export type DashboardWorkRequestResult =
    { status: "queued" } | { status: "already_queued" } | { status: "cooldown"; retryAfterMs: number }
/** One item of the latest restore plan as the owner sees it, without the hashes and the plan binding */
export type DashboardBackupItem = Omit<BackupItem, "planId" | "revision" | "planHash" | "archiveDigest">
/** One item of the latest restore plan with what it changes, as the owner sees it */
export type DashboardBackupChangedItem = DashboardBackupItem & { changes: BackupChange[] }
/**
 * The latest restore job and plan, for the owner who made them. queued waits for the bot to read the archive and the server again, running for
 * the bot to run the next items of a confirmed plan, waiting for the claims it left open to age, and failed names why the job stopped.
 * settled counts the items that have an outcome, and states counts every item by its state
 */
export interface DashboardBackupRestore {
    state: "queued" | "running" | "waiting" | "done" | "failed"
    failure?: BackupPreviewFailure
    reconciling?: true
    plan: {
        planId: string
        planHash: string
        backupId: string
        match: boolean
        createdAt: number
        /** When the check stops being confirmable. A confirmed run is not bound by it */
        confirmBefore: number
        /** The check is still taking in the archive's segments, so it cannot be confirmed yet */
        building?: true
        confirmedAt?: number
        itemCount: number
        counts: BackupPlan["counts"]
        gain: BackupPlan["gain"]
        /** The items with a warning other than a channel delete, such as messages they delete or post */
        warned: number
        /** The items with a setting that turns on */
        turnsOn: Pick<DashboardBackupItem, "category" | "family" | "sourceId" | "name">[]
        settled: number
        states: Partial<Record<BackupItemState, number>>
    } | null
}
/** One page of the plan's items, problems first. nextCursor is missing on the last page */
export interface DashboardBackupItems {
    items: DashboardBackupChangedItem[]
    nextCursor?: string
}
/**
 * What saving a change would do against the current structure. apply changes the server, skip finds it already done, conflict means the
 * channel changed elsewhere since the draft started, blocked means the channel or the category it moves into is gone, and refused means
 * the manager lacks Manage channels in the channel
 */
export type StructureDisposition = "apply" | "skip" | "conflict" | "blocked" | "refused"
export interface StructureItem {
    itemNo: number
    change: StructureChange
    disposition: StructureDisposition
    reason: string | null
}
/** A change after a save. failed changed nothing, and uncertain may have changed the server, which NeonFlux never repeats on its own */
export type StructureOutcome = StructureResult["outcome"]
export type StructureResult = Infer<typeof structureResult>
/** unanswered: The bot did not answer in time. access: The manager is no longer a member. error: A Fluxer read failed. uncertain: A save started and was not confirmed */
export type StructureFailure = Infer<typeof structureFailure>
/**
 * One manager's structure editor: the latest read and the latest save. state belongs to the latest request: queued waits for the bot,
 * applying means the bot is saving, and failed names why. changedAt is set when a channel was created, changed, deleted or reordered
 * after the read
 */
export interface DashboardStructure {
    serverId: string
    state: Doc<"dashboardStructureJobs">["state"]
    work: StructureWork["type"]
    requestedAt: number
    failure?: StructureFailure
    read: StructureRead | null
    changedAt?: number
    save: { requestedAt: number; results: StructureResult[] } | null
}
/** A draft checked against the latest read, item by item, as a save would decide */
export interface DashboardStructurePreview {
    readAt: number
    items: StructureItem[]
}
/** A setting change, a member's deletion of their own data, a view of private data such as a moderation case, or the owner's export of the server's data */
export type DashboardAuditKind = "setting" | "member-data-deleted" | "private-data-viewed" | "server-exported"
/** Features the audit log names. Configuration families keep their own names */
export type DashboardAuditFeature =
    | DashboardConfigurationFamily
    | "prefix"
    | "replies"
    | "analytics"
    | "logs"
    | "roles"
    | "member-data"
    | "private-data"
    | "export"
    | "structure"
    | "mcp"
/** Canonical 6-value audit source taxonomy */
export type DashboardAuditSource = FieldChangeSource
/** actorName is present when the change came from the dashboard, MCP or system */
export interface DashboardAuditEntry {
    id: string
    kind: DashboardAuditKind
    source: DashboardAuditSource
    actorId: string
    actorName?: string
    feature: DashboardAuditFeature
    setting: string
    summary: string
    /** The entry has before and after values, which the auditLog entry query reads */
    detail?: true
    createdAt: number
}
/** One changed value. A missing before was added and a missing after removed. cut is the full length of a value stored as its first 8,000 code units */
export interface DashboardAuditChange {
    path: string
    before?: unknown
    after?: unknown
    cut?: number
}
/** An entry's changed values. more counts the changes that were too large to store */
export interface DashboardAuditDetail {
    changes: DashboardAuditChange[]
    more: number
}
/** Newest first. nextCursor reads the next older page, or is null on the last page */
export interface DashboardAuditPage {
    serverId: string
    entries: DashboardAuditEntry[]
    nextCursor: string | null
}
export type DashboardTimelineStream = "all" | "config" | "moderation" | "governance"
export interface DashboardTimelineAuditEntry extends DashboardAuditEntry {
    stream: "config" | "governance"
}
/** Always-masked moderation case row emitted on the reactive unified timeline with zero target or reason text on the wire */
export interface DashboardTimelineCaseEntry {
    kind: "moderation-case"
    stream: "moderation"
    id: string
    caseNo: number
    action: ModerationCase["action"]
    origin: ModerationCase["origin"]
    outcome: ModerationCase["outcome"]
    actorId?: string
    createdAt: number
    erased: boolean
    voided: boolean
    masked: true
    summary: string
}
export type DashboardTimelineEntry = DashboardTimelineAuditEntry | DashboardTimelineCaseEntry
export interface DashboardTimelinePage {
    serverId: string
    entries: DashboardTimelineEntry[]
    nextCursor: string | null
}
export interface FieldConflictDetail {
    key: string
    currentValue: unknown
    aba?: boolean
    meta?: FieldRevisionMeta
}
export type DashboardSaveResult =
    | { saved: true; revision: number; mergedFromRevision?: number }
    | { saved: false; conflict: true; revision: number; conflicts?: FieldConflictDetail[] }
export interface DashboardCatalog {
    serverId: string
    ownerId?: string
    channels: Array<{ id: string; name: string; type: number; parentId?: string }>
    /** hoist shows the role's members as their own member-list group, ordered by hoistPosition, or by position while it is null */
    roles: Array<{ id: string; name: string; position: number; hoist?: boolean; hoistPosition?: number | null }>
    /** The voice regions Fluxer offers. Absent while it named none */
    voiceRegions?: Array<{ id: string; name: string }>
}
export interface DashboardCatalogView {
    serverId: string
    state: "queued" | "done" | "failed"
    requestedAt: number
    expiresAt: number
    checkedAt?: number
    failure?: "unanswered" | "access" | "error"
    catalog: DashboardCatalog | null
}
/** The last search of the signed-in person. members is empty until the bot answered and when nobody was found */
export interface DashboardMemberSearch {
    text: string
    requestedAt: number
    state: "queued" | "done" | "failed"
    /** unanswered means that the bot did not answer in time */
    failure?: "unanswered" | "access" | "indexing" | "error"
    members: Array<{ id: string; name: string; username: string; bot?: true }>
}
export type DashboardMemberSearchResult =
    { status: "queued"; requestedAt: number } | { status: "cooldown"; retryAfterMs: number }
export type DashboardCatalogRequestResult =
    | { status: "fresh"; requestedAt: number; checkedAt: number }
    /** remainingMs is how long the bot may still take, so a computer with a wrong clock waits as long as others */
    | { status: "queued"; requestedAt: number; expiresAt: number; remainingMs?: number }
    | { status: "cooldown"; requestedAt: number; retryAfterMs: number }
export interface DashboardMetadataSnapshot {
    serverId: string
    settings: MetadataLogsSettings
    jobs: DashboardListedMetadataJob[]
    fieldMeta?: Record<string, FieldRevisionMeta>
}
export interface DashboardMetadataQueueResult {
    queued: boolean
    applied?: boolean
    conflict: boolean
    revision: number
    jobId?: string
    mergedFromRevision?: number
    conflicts?: FieldConflictDetail[]
}
import type { Infer } from "convex/values"
import type { api } from "./convex/_generated/api.js"
import type { Doc } from "./convex/_generated/dataModel.js"
import type { structureFailure, structureResult } from "./convex/structureValidators.ts"
import type {
    DashboardConfigurationFamily,
    DashboardConfigurationJob,
    DashboardConfigurationOperation,
    DashboardMessageJob,
    DashboardMetadataJob,
    DashboardRoleJob,
} from "@neonflux/contracts/dashboard"
export type {
    DashboardConfigurationFamily,
    DashboardEventCalendar,
    DashboardScheduleCalendar,
    DashboardConfigurationOperationMap,
    DashboardConfigurationOperation,
    DashboardConfigurationJob,
    DashboardMessageJob,
    DashboardRoleOperation,
    DashboardRoleJob,
    DashboardMetadataOperation,
    DashboardMetadataJob,
} from "@neonflux/contracts/dashboard"
export type {
    StructureChannelType,
    StructureEntry,
    StructureChannel,
    StructureThread,
    StructureRead,
    StructureWork,
    StructureChange,
} from "@neonflux/contracts/structure"
import type { StructureChange, StructureThread, StructureRead, StructureWork } from "@neonflux/contracts/structure"
export type {
    DashboardOverviewSection,
    DashboardOverviewState,
    SetupProblem,
    RecoveryEntry,
    RecoveryInbox,
} from "@neonflux/contracts/setup"
import type {
    BotReport,
    DashboardOverviewSection,
    DashboardOverviewState,
    SetupProblem,
} from "@neonflux/contracts/setup"
import type { AlertInviteList, AlertSettings } from "@neonflux/contracts/alerts"
import type { Appeal } from "@neonflux/contracts/appeal"
import type {
    BackupChange,
    BackupItem,
    BackupItemState,
    BackupPlan,
    BackupPreviewFailure,
} from "@neonflux/contracts/backup"
import type { CleanupPolicy, CleanupSettings } from "@neonflux/contracts/cleanup"
import type { EventsDefinition, EventsOccurrence, EventsSettings } from "@neonflux/contracts/events"
import type { GeneralNickname } from "@neonflux/contracts/general"
import type { GreetingsSettings } from "@neonflux/contracts/greetings"
import type { HelpDeskAnswer, HelpDeskSettings } from "@neonflux/contracts/helpdesk"
import type { LevelingSettings } from "@neonflux/contracts/leveling"
import type { LfgSettings } from "@neonflux/contracts/lfg"
import type { MemberRequestJob } from "@neonflux/contracts/member-content"
import type { MetadataLogsSettings } from "@neonflux/contracts/metadata-logs"
import type { MilestonesRoute, MilestonesSettings } from "@neonflux/contracts/milestones"
import type {
    AutomodRule,
    ModerationCase,
    ModerationCorrection,
    ModerationSettings,
    StaffClass,
    WatchlistEntry,
} from "@neonflux/contracts/moderation"
import type { OnboardingSettings } from "@neonflux/contracts/onboarding"
import type { PresetPlan } from "@neonflux/contracts/presets"
import type { Profile, ProfileJob, ProfileSettings } from "@neonflux/contracts/profiles"
import type { CommandRulesState } from "@neonflux/contracts/command-rules"
import type { PrivateDataActionJob, PrivateDataActionOperation } from "@neonflux/contracts/private-data"
export type { PrivateDataActionJob, PrivateDataActionOperation }
import type { PublishingDraft, PublishingSettings } from "@neonflux/contracts/publishing"
import type { PublishingPost } from "@neonflux/contracts/publishing-base"
import type { ResponseDefinition } from "@neonflux/contracts/responses"
import type {
    RolePickerJob,
    RolePickerMenu,
    RolePickerRoleDisplay,
    RolePickerSettings,
} from "@neonflux/contracts/role-picker"
import type { RolesPanel, RolesSettings } from "@neonflux/contracts/roles"
import type {
    SchedulesDefinition,
    SchedulesDeliveryReason,
    SchedulesDeliveryState,
    SchedulesSettings,
} from "@neonflux/contracts/schedules"
import type { ServerExportPage } from "@neonflux/contracts/server-export"
import type { MemberAccessLists } from "@neonflux/contracts/shared"
import type { Showcase, ShowcaseChange, ShowcaseChannel, ShowcaseSettings } from "@neonflux/contracts/showcases"
import type { SidebarLink } from "@neonflux/contracts/sidebar"
import type { StickyMessage } from "@neonflux/contracts/sticky"
import type { SuggestionsDefinition, SuggestionsSettings } from "@neonflux/contracts/suggestions"
import type { TemporaryRoleGrant, TemporaryRoleSettings } from "@neonflux/contracts/temporary-roles"
import type { TicketCategory, TicketPanel, TicketSettings } from "@neonflux/contracts/tickets"
import type { VoiceGenerator, VoiceJob, VoiceRoom } from "@neonflux/contracts/voice"
import type { YoutubeView } from "@neonflux/contracts/youtube"
import type { TwitchView } from "@neonflux/contracts/twitch"
import type { LockdownStatus } from "@neonflux/contracts/lockdown"
import type { AntiNukeIncident, AntiNukeView } from "@neonflux/contracts/anti-nuke"
import type { JailView } from "@neonflux/contracts/jail"
import type { RightsView } from "@neonflux/contracts/rights"
import type { CounterView } from "@neonflux/contracts/counters"
import type { BoardView } from "@neonflux/contracts/boards"
import type { FeedView } from "@neonflux/contracts/feeds"
import type { LinkPreviewView } from "@neonflux/contracts/link-previews"
import type { ReminderSettings } from "@neonflux/contracts/reminders"
import type { GiveawayView } from "@neonflux/contracts/giveaways"

export interface DashboardConfigurationDataMap {
    responses: { settings: { customEnabled: boolean; autoEnabled: boolean }; definitions: ResponseDefinition[] }
    /** privateDataRoleId is the role whose members may view private cases on the website, or null when only the owner may */
    moderation: {
        settings: ModerationSettings
        privateDataRoleId: string | null
        rules: AutomodRule[]
        watchlist: WatchlistEntry[]
    }
    publishing: { settings: PublishingSettings; drafts: PublishingDraft[]; posts?: PublishingPost[] }
    greetings: { settings: GreetingsSettings }
    tickets: { settings: TicketSettings; categories: TicketCategory[]; panels?: TicketPanel[] }
    leveling: { settings: LevelingSettings }
    milestones: { settings: MilestonesSettings; routes: MilestonesRoute[] }
    suggestions: { settings: SuggestionsSettings; suggestions?: SuggestionsDefinition[] }
    cleanup: { settings: CleanupSettings; policies: CleanupPolicy[] }
    events: {
        settings: EventsSettings
        events: Array<
            EventsDefinition & {
                occurrences?: Array<
                    Pick<
                        EventsOccurrence,
                        | "occurrenceNo"
                        | "localMinute"
                        | "startsAt"
                        | "endsAt"
                        | "offsetMinutes"
                        | "state"
                        | "going"
                        | "waitlisted"
                    >
                >
            }
        >
    }
    schedules: {
        settings: SchedulesSettings
        schedules: Array<
            SchedulesDefinition & {
                deliveries?: Array<{
                    occurrenceNo: number
                    localMinute: string
                    dueAt?: number
                    state: SchedulesDeliveryState
                    reason?: SchedulesDeliveryReason
                }>
            }
        >
    }
    nickname: { settings: GeneralNickname }
    voice: { generators: VoiceGenerator[]; rooms: number }
    rolepicker: { settings: RolePickerSettings; access: MemberAccessLists }
    sticky: { stickies: StickyMessage[] }
    sidebar: { link: SidebarLink | null }
    /** The current order comes from the server's role list in the catalog */
    memberlist: Record<string, never>
    /** The 100 active grants that end first. more reports that the server has others */
    temproles: { settings: TemporaryRoleSettings; grants: TemporaryRoleGrant[]; more: boolean }
    /** invites is null until a manager first refreshes the list */
    /** channelIds are the log channels the alerts reach, none when no channel takes them */
    alerts: { settings: AlertSettings; invites: AlertInviteList | null; channelIds?: string[] }
    helpdesk: { settings: HelpDeskSettings; answers: HelpDeskAnswer[] }
    /** completions counts members who finished the checklist in the last seven UTC days, including today, while analytics counts */
    onboarding: { settings: OnboardingSettings; completions: number }
    /** Every preset with the changes it would make now */
    presets: { presets: PresetPlan[] }
    /** generators lists the voice generator channels a manager can choose, and open counts the server's open groups */
    lfg: { settings: LfgSettings; generators: string[]; open: number }
    showcase: { settings: ShowcaseSettings; access: MemberAccessLists }
    profile: { settings: ProfileSettings; access: MemberAccessLists }
    youtube: YoutubeView
    twitch: TwitchView
    lockdown: LockdownStatus
    antinuke: AntiNukeView
    jail: JailView
    rights: RightsView
    counters: CounterView
    boards: BoardView
    feeds: FeedView
    reminders: { settings: ReminderSettings }
    giveaways: GiveawayView
    links: LinkPreviewView
    /** rules holds at most COMMAND_RULE_LIMIT rules, one per command */
    commandrules: CommandRulesState
}
export type DashboardConfigurationCollection =
    | "definitions"
    | "rules"
    | "watchlist"
    | "drafts"
    | "posts"
    | "categories"
    | "routes"
    | "suggestions"
    | "policies"
    | "events"
    | "schedules"
    | "giveaways"
export type DashboardConfigurationCursors = Partial<Record<DashboardConfigurationCollection, string>>
export type DashboardConfigurationRequest = DashboardConfigurationOperation & {
    sessionToken: string
    serverId: string
    requestId: string
    expectedConfigRevision: number
    expectedBase?: Record<string, unknown>
    expectedFieldRevs?: Record<string, number>
}
export interface DashboardConfigurationQueueResult {
    queued: boolean
    applied?: boolean
    conflict: boolean
    revision: number
    jobId?: string
    mergedFromRevision?: number
    conflicts?: FieldConflictDetail[]
}
export type DashboardConfigurationSnapshot = {
    [K in DashboardConfigurationFamily]: {
        family: K
        serverId: string
        configRevision: number
        data: DashboardConfigurationDataMap[K]
        jobs: DashboardListedJob[]
        nextCursors?: DashboardConfigurationCursors
        fieldMeta?: Record<string, FieldRevisionMeta>
    }
}[DashboardConfigurationFamily]

export interface DashboardAnalyticsSnapshot {
    serverId: string
    enabled: boolean
    revision: number
    fieldMeta?: Record<string, FieldRevisionMeta>
    /** Thirty UTC days ending today, oldest first, with zero-filled gaps */
    members: Array<{ day: number; joins: number; leaves: number; onboarded: number }>
    /** Fourteen UTC days ending today, oldest first, with zero-filled gaps */
    messages: Array<{ day: number; count: number }>
    /** Top channels by messages over the requested range of 7 or 30 days, at most ten */
    range: 7 | 30
    topChannels: Array<{ channelId: string; count: number }>
    /** The channel that hours describe, or null for every channel */
    channelId: string | null
    /** Messages per UTC hour for each day of the range, oldest first, with zero-filled gaps. Counts holds 24 values, from 00:00 to 23:00 */
    hours: Array<{ day: number; counts: number[] }>
}

/** The member view of the role picker. The snapshot is the member's last lookup and expires after ten minutes.
 *  Its roles are the names and colors of menu roles that the bot read with it, which take precedence over the names stored with the menus */
export interface DashboardRolePickerMember {
    serverId: string
    menus: RolePickerMenu[]
    snapshot: {
        roleIds: string[]
        roles: RolePickerRoleDisplay[]
        allowed: boolean
        observedAt: number
        expiresAt: number
    } | null
    /** The member's own recent requests, newest first */
    requests: RolePickerJob[]
    /** The posted rules, while the member still has to accept them before any role */
    rules?: { channelId: string; messageId: string }
}
export interface DashboardRolePickerQueueResult {
    jobId: string
}
/** The member view of showcases: The server's showcase settings, one page of the member's own showcases and their recent requests, each newest first. nextCursor reads the next page of showcases */
export interface DashboardShowcaseMember {
    serverId: string
    settings: ShowcaseSettings
    /** What the bot last saw of the showcase channel. Absent until it looked */
    channel?: ShowcaseChannel
    showcases: Showcase[]
    nextCursor: string | null
    requests: Array<MemberRequestJob<ShowcaseChange> & { unconfirmed?: true }>
}
/**
 * The member view of profiles: The member's own profile, their current birthday sign-up with their choice to show it on the profile, or
 * null without one, and recent requests, newest first
 */
export interface DashboardProfileMember {
    serverId: string
    profile: Profile | null
    birthday: { show: boolean } | null
    requests: ProfileJob[]
}
/** The member view of temporary voice rooms: The rooms the member owns, as the bot last read them, and recent requests, newest first */
export interface DashboardVoiceMember {
    serverId: string
    rooms: VoiceRoom[]
    requests: VoiceJob[]
}
export interface DashboardMemberQueueResult {
    jobId: string
}
export type {
    DashboardMcpView,
    McpAllowedFamily,
    McpBlockedFamily,
    McpChannelFilterMode,
    McpReadChannel,
    McpReadMessage,
    McpReadResult,
    McpReadRole,
    McpReadThread,
    McpTokenCreateResult,
    McpTokenScope,
    McpTokenSummary,
} from "@neonflux/contracts/mcp"
export type { McpBackupPlanSummary, McpConfigResult, McpOverviewResult, McpReadJobView } from "./convex/dashboardMcp.ts"
export type { DashboardRoleQueueResult } from "./convex/dashboardRoles.ts"
