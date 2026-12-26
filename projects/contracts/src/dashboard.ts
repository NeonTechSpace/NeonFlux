import { Schema, Struct } from "effect"
import {
    Id,
    Ids,
    Int,
    List,
    Millis,
    NameInput,
    PermissionBits,
    SERVER_ROLES,
    STRUCTURE_CHANNELS,
    Str,
    Text,
    Token,
    origin,
} from "./common.ts"
import { MemberAccessOperation, ModerationActor, RolesMemberContext, RolesRoleSnapshot } from "./shared.ts"
import { PublishingAttempt, PublishingContent, PublishingGrant, PublishingKind } from "./publishing-base.ts"
import { CivilFoldPolicy, CivilLocalMinute, CivilZoneName, civilIntent } from "./civil.ts"
import { DashboardPublishingContext, PublishingConfigurationOperation } from "./publishing.ts"
import { AlertsDashboardContext, AlertsDashboardOperation } from "./alerts.ts"
import { AntiNukeDashboardContext, AntiNukeDashboardOperation } from "./anti-nuke.ts"
import { JailDashboardContext, JailDashboardOperation } from "./jail.ts"
import { LockdownDashboardContext, LockdownDashboardOperation } from "./lockdown.ts"
import { CleanupContext, CleanupManageOperation, CleanupPolicyDeleteOperation } from "./cleanup.ts"
import { CommandRuleOperation } from "./command-rules.ts"
import {
    EventsCalendar,
    EventsConfigurationOperation,
    EventsContext,
    EventsDeliveryGrant,
    EventsManageOperation,
    EventsResolvedDate,
    eventsDurationProblem,
} from "./events.ts"
import { validNickname } from "./general.ts"
import { GreetingsManageRequest } from "./greetings.ts"
import { HelpDeskOperation } from "./helpdesk.ts"
import { LevelingManageOperation } from "./leveling.ts"
import { LfgOperation } from "./lfg.ts"
import { MemberListOperation } from "./member-list.ts"
import { MetadataConfigurationOperation, MetadataLogsContext, MetadataLogsSettings } from "./metadata-logs.ts"
import { MilestonesManageOperation } from "./milestones.ts"
import { ModerationManageOperation } from "./moderation.ts"
import { OnboardingOperation } from "./onboarding.ts"
import { PresetName } from "./presets.ts"
import { ProfileOperation } from "./profiles.ts"
import { ResponseAutoOperation, ResponseAutoSave, ResponseCustomOperation, ResponseCustomSave } from "./responses.ts"
import { RightsOperation } from "./rights.ts"
import { RolePickerManageRequest, RolePickerOperation } from "./role-picker.ts"
import { RolesManageOperation, RolesManageResult, RolesMappingsInput } from "./roles.ts"
import { SchedulesCalendar, SchedulesContext, SchedulesManageOperation } from "./schedules.ts"
import { ShowcaseOperation } from "./showcases.ts"
import { SidebarDashboardContext, SidebarDashboardOperation } from "./sidebar.ts"
import { StickyOperation } from "./sticky.ts"
import { SuggestionsManageOperation } from "./suggestions.ts"
import { TemporaryRoleGrant, TemporaryRoleOperation } from "./temporary-roles.ts"
import { TicketConfigurationOperation, TicketContext, TicketPanel } from "./tickets.ts"
import { VoiceDashboardContext, VoiceManageOperation, VoiceRegions } from "./voice.ts"
import { YoutubeOperation } from "./youtube.ts"
import { TwitchOperation } from "./twitch.ts"
import { CounterOperation } from "./counters.ts"
import { BoardOperation } from "./boards.ts"
import { FeedOperation } from "./feeds.ts"
import { LinkPreviewOperation } from "./link-previews.ts"
import { ReminderSettingsPatch } from "./reminders.ts"
import { DASHBOARD_CONFIGURATION_FAMILIES } from "./dashboard-families.ts"
import { GiveawayOperation } from "./giveaways.ts"

// Website jobs the bot carries out with fresh native evidence: configuration changes, messages, role panels and logging settings,
// see docs/BACKEND.md#dashboard-and-web-verification. Configuration jobs reuse each family's chat operations wherever the website makes the same change

const optional = Schema.optionalKey
const op = <const T extends string, F extends Schema.Struct.Fields>(type: T, fields: F) =>
    Schema.Struct({ type: Schema.Literal(type), ...fields })
type Operation = Schema.Top & {
    readonly fields: { readonly type: Schema.Literal<string> | Schema.Literals<ReadonlyArray<string>> }
}
/** The operations of a union whose types are all among types, like Extract */
function pick<M extends ReadonlyArray<Operation>, const T extends string>(
    union: Schema.Union<M>,
    types: ReadonlyArray<T>,
) {
    const listed = (value: string) => (types as ReadonlyArray<string>).includes(value)
    return Schema.Union(
        union.members.filter(({ fields: { type } }) =>
            ("literals" in type ? type.literals : [type.literal]).every(listed),
        ),
    ) as unknown as Schema.Codec<Extract<M[number]["Type"], { readonly type: T }>>
}
const readyJobs = <S extends Schema.Codec<{ readonly id: string }>>(job: S) =>
    List(job, 4).check(Schema.makeFilter((jobs) => new Set(jobs.map((row) => row.id)).size === jobs.length))

export const DashboardConfigurationFamily = Schema.Literals(DASHBOARD_CONFIGURATION_FAMILIES)
export type DashboardConfigurationFamily = typeof DashboardConfigurationFamily.Type
/** A calendar as the website asks for it. The bot resolves its dates when it carries out the job */
export const DashboardEventCalendar = Schema.Struct({
    ...civilIntent,
    durationMinutes: EventsCalendar.fields.durationMinutes,
}).check(Schema.makeFilter((v) => eventsDurationProblem(v) === undefined))
export type DashboardEventCalendar = typeof DashboardEventCalendar.Type
export const DashboardScheduleCalendar = Schema.Struct(civilIntent)
export type DashboardScheduleCalendar = typeof DashboardScheduleCalendar.Type

const responseChanges = ["update", "enable", "disable", "delete", "module", "create"] as const
const [ticketSettings, categoryCreate, categoryUpdate, ...ticketChanges] = TicketConfigurationOperation.members
const [levelingSettings, levelingMappings, levelingAdjust, levelingResetMember, levelingResetServer] =
    LevelingManageOperation.members
const [milestoneSettings, milestoneConfigure, milestoneSwitch] = MilestonesManageOperation.members
const [suggestionConfigure, suggestionSettings, suggestionStatus, , , suggestionForget] =
    SuggestionsManageOperation.members
const [cleanupModule, cleanupConfigure, cleanupEnable, cleanupExclude, cleanupExclusions] =
    CleanupManageOperation.members
const [
    eventSettings,
    eventThreads,
    eventCreate,
    eventCalendar,
    eventContent,
    eventCapacity,
    eventReminders,
    eventTemplate,
    ,
    eventPublish,
    eventForget,
    eventMentions,
] = EventsManageOperation.members
const [
    scheduleSettings,
    scheduleCreate,
    scheduleContent,
    scheduleCalendar,
    scheduleDestination,
    scheduleSwitch,
    ,
    scheduleForget,
] = SchedulesManageOperation.members
const [generatorAdd, generatorSet, generatorRemove] = VoiceManageOperation.members
const [temporaryRoleAdd, temporaryRoleSet, temporaryRoleRemove, temporaryRole] = TemporaryRoleOperation.members,
    accessSet = MemberAccessOperation.members[0]

/** Each family's operation schema. Families whose chat commands use other operations name the ones the website sends */
export const DashboardConfigurationOperationMap = {
    responses: Schema.Union([
        Schema.Struct({
            kind: Schema.Literal("custom"),
            operation: Schema.Union([pick(ResponseCustomOperation, responseChanges), ResponseCustomSave]),
        }),
        Schema.Struct({
            kind: Schema.Literal("auto"),
            operation: Schema.Union([pick(ResponseAutoOperation, responseChanges), ResponseAutoSave]),
        }),
    ]),
    moderation: pick(ModerationManageOperation, [
        "settings",
        "rule-create",
        "rule-update",
        "rule-delete",
        "watchlist-add",
        "watchlist-remove",
        "private-role",
    ]),
    publishing: Schema.Union([
        ...PublishingConfigurationOperation.members,
        op("edit", {
            kind: PublishingKind,
            name: NameInput,
            expectedRevision: Int(1),
            postNo: Int(1),
            expectedGeneration: Int(1),
        }),
        op("forget", { postNo: Int(1), expectedGeneration: Int(1) }),
        op("resolve", {
            postNo: Int(1),
            expectedGeneration: Int(1),
            outcome: Schema.Literals(["sent", "failed"]),
            messageId: optional(Id),
        }),
    ]),
    greetings: GreetingsManageRequest.fields.operation,
    tickets: Schema.Union([
        ticketSettings,
        categoryCreate.mapFields(Struct.omit(["roles"])),
        categoryUpdate.mapFields(Struct.omit(["roles"])),
        ...ticketChanges,
        op("panel-post", { categoryName: NameInput, channelId: Id }),
        op("panel-remove", { categoryName: NameInput }),
    ]),
    leveling: Schema.Union([
        levelingSettings,
        levelingMappings.mapFields(Struct.omit(["roles"])),
        levelingAdjust,
        levelingResetMember,
        levelingResetServer,
    ]),
    milestones: Schema.Union([milestoneSettings, milestoneConfigure, milestoneSwitch]),
    suggestions: Schema.Union([
        suggestionSettings,
        Schema.Struct({ ...suggestionConfigure.fields, ownerId: optional(Id) }).check(
            Schema.makeFilter((v) => v.channelId === null || v.ownerId !== undefined),
        ),
        suggestionStatus,
        suggestionForget,
    ]),
    cleanup: Schema.Union([
        cleanupModule,
        cleanupEnable,
        cleanupExclude,
        cleanupExclusions,
        Schema.Struct({ ...cleanupConfigure.fields, ownerId: Id }),
        CleanupPolicyDeleteOperation,
    ]),
    events: Schema.Union([
        eventSettings,
        eventThreads,
        eventMentions,
        Schema.Struct({ ...eventCreate.fields, ownerId: Id }),
        Schema.Struct({ ...eventCalendar.fields, calendar: DashboardEventCalendar }),
        eventContent,
        eventCapacity,
        eventReminders,
        eventTemplate,
        op("move", {
            eventNo: Int(1),
            expectedRevision: Int(1),
            occurrenceNo: Int(1),
            localMinute: CivilLocalMinute,
            fold: CivilFoldPolicy,
        }),
        EventsConfigurationOperation.members[1],
        Schema.Struct({ ...eventPublish.fields, type: Schema.Literals(["publish", "cancel"]) }),
        eventForget,
    ]),
    schedules: Schema.Union([
        scheduleSettings,
        Schema.Struct({ ...scheduleCreate.fields, calendar: DashboardScheduleCalendar }),
        scheduleContent,
        Schema.Struct({ ...scheduleCalendar.fields, calendar: DashboardScheduleCalendar }),
        scheduleDestination,
        scheduleSwitch,
        scheduleForget,
    ]),
    /** Reset clears the nickname, so Fluxer shows the bot's username */
    nickname: Schema.Union([
        op("set", { nickname: Schema.String.check(Schema.makeFilter(validNickname)) }),
        op("reset", {}),
    ]),
    /** The bot creates the generator channel for an add request, so it carries no channel ID */
    voice: Schema.Union([
        generatorAdd.mapFields(Struct.omit(["channelId"])),
        Schema.Struct({ ...generatorSet.fields, expectedRevision: Int() }),
        Schema.Struct({ ...generatorRemove.fields, expectedRevision: Int() }),
    ]),
    /** Menu set creates or replaces one whole menu, and access set replaces all four lists */
    rolepicker: pick(RolePickerOperation, ["module", "menu-set", "menu-remove", "access-set"]),
    sticky: StickyOperation,
    /** The bot creates the link channel for an add request, in the chosen category or at the top level */
    sidebar: SidebarDashboardOperation,
    memberlist: MemberListOperation,
    /** Sets both durations of one role (two nulls remove its defaults), or adds, changes or ends one member grant */
    temproles: Schema.Union([
        Schema.Struct({
            ...temporaryRole.fields,
            defaultSeconds: temporaryRole.fields.defaultSeconds.schema,
            maxSeconds: temporaryRole.fields.maxSeconds.schema,
        }),
        temporaryRoleAdd,
        temporaryRoleSet,
        temporaryRoleRemove,
    ]),
    /** The bot reads the server's invites for a refresh, and revokes the one ref names before it reads them again */
    alerts: AlertsDashboardOperation,
    helpdesk: HelpDeskOperation,
    /** The website replaces the whole step list */
    onboarding: pick(OnboardingOperation, ["module", "delivery", "steps", "role"]),
    /** token is the one of the preview the manager confirmed */
    presets: op("apply", { name: PresetName, token: Token }),
    lfg: pick(LfgOperation, ["settings"]),
    /** The website changes settings and replaces the access lists */
    showcase: Schema.Union([ShowcaseOperation.members[0], accessSet]),
    profile: Schema.Union([ProfileOperation.members[0], accessSet]),
    youtube: YoutubeOperation,
    twitch: TwitchOperation,
    lockdown: LockdownDashboardOperation,
    antinuke: AntiNukeDashboardOperation,
    jail: JailDashboardOperation,
    rights: RightsOperation,
    counters: CounterOperation,
    feeds: FeedOperation,
    boards: BoardOperation,
    reminders: op("settings", { patch: ReminderSettingsPatch }),
    giveaways: GiveawayOperation,
    commandrules: CommandRuleOperation,
    links: LinkPreviewOperation,
} satisfies Record<DashboardConfigurationFamily, Schema.Top>
export type DashboardConfigurationOperationMap = {
    [K in DashboardConfigurationFamily]: (typeof DashboardConfigurationOperationMap)[K]["Type"]
}
type PerFamily<F extends Schema.Struct.Fields> = {
    [K in DashboardConfigurationFamily]: Schema.Struct.Type<F> & {
        readonly family: K
        readonly operation: DashboardConfigurationOperationMap[K]
    }
}[DashboardConfigurationFamily]
/** One member per family, each with these fields beside its family and operation */
const perFamily = <F extends Schema.Struct.Fields>(fields: F) =>
    Schema.Union(
        DashboardConfigurationFamily.literals.map((family) =>
            Schema.Struct({
                ...fields,
                family: Schema.Literal(family),
                operation: DashboardConfigurationOperationMap[family],
            }),
        ),
    ) as unknown as Schema.Codec<PerFamily<F>>
export type DashboardConfigurationOperation = PerFamily<{}>
const jobFields = {
    id: Token,
    actorId: Id,
    expectedConfigRevision: Int(),
    state: Schema.Literals(["queued", "applied", "failed", "conflict"]),
    createdAt: Millis,
    expiresAt: Millis,
    error: optional(Str(512)),
    conflictKeys: optional(List(Str(120), 64)),
}
export const DashboardConfigurationJob = perFamily(jobFields)
export type DashboardConfigurationJob = typeof DashboardConfigurationJob.Type
/** What the bot reads natively before it carries out a job. requiresOwnerAdmin asks for the server owner or an Administrator */
export const DashboardConfigurationNativeTarget = Schema.Struct({
    ownerId: optional(Id),
    channelId: optional(Id),
    /** An automod rule names up to two lists of a server's channels */
    channelIds: optional(Ids(2 * STRUCTURE_CHANNELS).check(Schema.isUnique())),
    parentId: optional(Schema.NullOr(Id)),
    roleIds: optional(Ids(1000).check(Schema.isUnique())),
    hasEmbed: optional(Schema.Boolean),
    requiresOwnerAdmin: optional(Schema.Boolean),
    requiresManageRoles: optional(Schema.Boolean),
    userId: optional(Id),
    eventMove: optional(Schema.Struct({ zone: CivilZoneName, durationMinutes: Int(1) })),
    publishingPost: optional(Schema.Struct({ channelId: Id, messageId: Id, botId: Id })),
})
export type DashboardConfigurationNativeTarget = typeof DashboardConfigurationNativeTarget.Type
export const DashboardConfigurationReadyJob = perFamily({ ...jobFields, native: DashboardConfigurationNativeTarget })
export type DashboardConfigurationReadyJob = typeof DashboardConfigurationReadyJob.Type
export const DashboardConfigurationReference = Schema.Struct({
    id: Id,
    type: Schema.Literals(["channel", "role"]),
    serverId: Id,
    exists: Schema.Boolean,
})
export type DashboardConfigurationReference = typeof DashboardConfigurationReference.Type
const proofs = [EventsContext, SchedulesContext, CleanupContext, TicketContext] as const
const executeFields = {
    ...origin,
    serverId: Id,
    jobId: Token,
    actorId: Id,
    managerAuthorized: Schema.Boolean,
    observedAt: Millis,
    actor: ModerationActor,
    claimToken: optional(Token),
    context: optional(Schema.Union(proofs)),
    roles: optional(List(RolesRoleSnapshot, 1000)),
    /** Role picker saves only. The server's current role names, stored with the menus as a display fallback */
    display: RolePickerManageRequest.fields.display,
    calendar: optional(Schema.Union([EventsCalendar, SchedulesCalendar])),
    /** Single-date event moves only. The resolved date in the event's zone and length */
    eventDate: optional(EventsResolvedDate),
    /** Temporary role member add and set only. Fresh target member and role hierarchy snapshot */
    temporaryMember: optional(RolesMemberContext),
    /** Ticket reaction panel post only. The message the bot posted before execution */
    ticketPanelPost: optional(Schema.Struct({ channelId: Id, messageId: Id })),
    /** Publishing uncertain sent resolution only. The bot's fresh read back of the message */
    verifiedPublishing: optional(
        Schema.Struct({ channelId: Id, messageId: Id, botId: Id, content: PublishingContent }),
    ),
    /** Each channel and role of the native target, its channel and its parent */
    references: optional(List(DashboardConfigurationReference, 2 * STRUCTURE_CHANNELS + 2 + 1000)),
}
export type DashboardConfigurationExecuteRequest = Schema.Struct.Type<typeof executeFields>
/** What the bot sends. An add request of a voice generator or dashboard link carries the channel the bot created, and an invite job the invites the bot read afterwards */
export const DashboardConfigurationExecuteInput = Schema.Struct({
    ...executeFields,
    context: optional(
        Schema.Union([
            ...proofs,
            VoiceDashboardContext,
            SidebarDashboardContext,
            AlertsDashboardContext,
            LockdownDashboardContext,
            AntiNukeDashboardContext,
            JailDashboardContext,
        ]),
    ),
})
export type DashboardConfigurationExecuteInput = typeof DashboardConfigurationExecuteInput.Type
/**
 * grant is the card post of a published event, publishingGrant a standalone tracked post edit, ticketPanel the posted or removed
 * ticket reaction panel, replacedTicketPanel a panel replaced by a new post, and temporaryGrant a temporary role grant to settle
 */
export const DashboardConfigurationExecuteResult = Schema.Struct({
    job: DashboardConfigurationJob,
    grant: optional(EventsDeliveryGrant),
    publishingGrant: optional(PublishingGrant),
    ticketPanel: optional(TicketPanel),
    replacedTicketPanel: optional(TicketPanel),
    temporaryGrant: optional(TemporaryRoleGrant),
})
export type DashboardConfigurationExecuteResult = typeof DashboardConfigurationExecuteResult.Type
/** The job's current state, a lease token when claimed, a dashboard link channel, or a ticket category description for panel-post */
export const DashboardConfigurationClaim = Schema.Struct({
    job: DashboardConfigurationJob,
    claimToken: optional(Token),
    channelId: optional(Id),
    categoryDescription: optional(Str(1000)),
})
export type DashboardConfigurationClaim = typeof DashboardConfigurationClaim.Type
export const DashboardConfigurationReadyResult = Schema.Struct({ jobs: readyJobs(DashboardConfigurationReadyJob) })
export type DashboardConfigurationReadyResult = typeof DashboardConfigurationReadyResult.Type
/** reason names the fix when the bot knows it, such as a forum without room for the suggestion status tags */
export const DashboardConfigurationFailRequest = Schema.Struct({
    serverId: Id,
    jobId: Token,
    reason: optional(Text(500)),
})
export type DashboardConfigurationFailRequest = typeof DashboardConfigurationFailRequest.Type

/** The bot asks for the waiting jobs of each kind, at most four at a time */
export const DashboardReadyRequest = Schema.Struct({ serverId: Id })
export type DashboardReadyRequest = typeof DashboardReadyRequest.Type
/** One job of a message, role or logging request, which the bot completes or gives up on */
export const DashboardJobRequest = Schema.Struct({ serverId: Id, jobId: Token })
export type DashboardJobRequest = typeof DashboardJobRequest.Type
/** A failed message, metadata or role job, or a message job whose send may have failed. The bot names the fix when it knows it, such as a missing permission */
export const DashboardJobFailRequest = Schema.Struct({ ...DashboardJobRequest.fields, reason: optional(Text(500)) })
export type DashboardJobFailRequest = typeof DashboardJobFailRequest.Type
/** The bot's fresh check that the manager may still publish, sent with the reservation and the dispatch of a dashboard post */
export const DashboardPublishingReserveRequest = Schema.Struct({ serverId: Id, ...DashboardPublishingContext.fields })
export type DashboardPublishingReserveRequest = typeof DashboardPublishingReserveRequest.Type
/** A job reserves its post once. Later requests get no grant and the attempt it reserved, which the bot never sends again */
export const DashboardPublishingReserveResult = Schema.Struct({
    grant: Schema.NullOr(PublishingGrant),
    attempt: Schema.NullOr(PublishingAttempt),
})
export type DashboardPublishingReserveResult = typeof DashboardPublishingReserveResult.Type

export const DashboardMessageJob = Schema.Struct({
    id: Token,
    actorId: Id,
    channelId: Id,
    content: PublishingContent,
    state: Schema.Literals(["queued", "reserved", "sent", "failed", "uncertain"]),
    createdAt: Millis,
    expiresAt: Millis,
    error: optional(Str(512)),
    messageId: optional(Id),
})
export type DashboardMessageJob = typeof DashboardMessageJob.Type
export const DashboardMessageReadyResult = Schema.Struct({ jobs: readyJobs(DashboardMessageJob) })
export type DashboardMessageReadyResult = typeof DashboardMessageReadyResult.Type
export const DashboardMessageCompleteResult = Schema.Struct({ job: DashboardMessageJob })
export type DashboardMessageCompleteResult = typeof DashboardMessageCompleteResult.Type

const [roleSettings, panelCreate, panelUpdate] = RolesManageOperation.members
const roleSection = Schema.Literals(["reaction", "autorole", "verification"]),
    /** edit changes the posted message of a reaction panel instead of posting a new one */
    publication = Schema.Struct({ channelId: Id, content: PublishingContent, edit: optional(Schema.Literal(true)) })
/** A settings patch changes only the settings of its section. A new panel has all its mappings, and a panel update changes at least one setting */
export const DashboardRoleOperation = Schema.Union([
    Schema.Struct({ type: roleSettings.fields.type, patch: roleSettings.fields.patch }),
    Schema.Struct({
        type: panelCreate.fields.type,
        name: panelCreate.fields.name,
        title: panelCreate.fields.title,
        kind: panelCreate.fields.kind,
        mappings: RolesMappingsInput,
        exclusive: Schema.Boolean,
    }),
    Schema.Struct({
        type: panelUpdate.fields.type,
        name: panelUpdate.fields.name,
        expectedRevision: panelUpdate.fields.expectedRevision,
        patch: panelUpdate.fields.patch.check(Schema.makeFilter((patch) => Object.keys(patch).length > 0)),
        inPlace: panelUpdate.fields.inPlace,
    }),
    op("panel-retire", { name: panelUpdate.fields.name }),
    op("panel-delete", { name: panelUpdate.fields.name }),
    op("autorole-retire", {}),
])
export type DashboardRoleOperation = typeof DashboardRoleOperation.Type
export const DashboardRoleJob = Schema.Struct({
    id: Token,
    actorId: Id,
    section: roleSection,
    expectedRevision: Int(),
    operation: DashboardRoleOperation,
    state: Schema.Literals(["queued", "configured", "applied", "failed", "conflict"]),
    createdAt: Millis,
    expiresAt: Millis,
    error: optional(Str(512)),
    conflictKeys: optional(List(Str(120), 64)),
    /** A failed job whose settings were saved before its panel publication failed */
    saved: optional(Schema.Literal(true)),
    publication: optional(publication),
    /** Roles a running removal took care of so far */
    done: optional(Int()),
})
export type DashboardRoleJob = typeof DashboardRoleJob.Type
/** A role removal the website asked for still runs, with how many roles it took care of */
export const DashboardRoleProgressRequest = Schema.Struct({ ...DashboardJobRequest.fields, done: Int() })
export type DashboardRoleProgressRequest = typeof DashboardRoleProgressRequest.Type
export const DashboardRoleReadyResult = Schema.Struct({ jobs: readyJobs(DashboardRoleJob) })
export type DashboardRoleReadyResult = typeof DashboardRoleReadyResult.Type
export const DashboardRoleExecuteRequest = Schema.Struct({
    ...origin,
    serverId: Id,
    jobId: Token,
    actorId: Id,
    managerAuthorized: Schema.Boolean,
    adminAuthorized: optional(Schema.Boolean),
    observedAt: Millis,
    roles: List(RolesRoleSnapshot, 1000),
})
export type DashboardRoleExecuteRequest = typeof DashboardRoleExecuteRequest.Type
export const DashboardRoleExecuteResult = Schema.Struct({
    job: DashboardRoleJob,
    result: Schema.NullOr(RolesManageResult),
})
export type DashboardRoleExecuteResult = typeof DashboardRoleExecuteResult.Type
/** result binds a delivered panel. It is absent while the post is pending and after it failed */
export const DashboardRoleCompleteResult = Schema.Struct({ job: DashboardRoleJob, result: optional(RolesManageResult) })
export type DashboardRoleCompleteResult = typeof DashboardRoleCompleteResult.Type

export const DashboardMetadataOperation = MetadataConfigurationOperation
export type DashboardMetadataOperation = typeof DashboardMetadataOperation.Type
export const DashboardMetadataJob = Schema.Struct({
    id: Token,
    actorId: Id,
    expectedConfigRevision: Int(),
    operation: DashboardMetadataOperation,
    state: Schema.Literals(["queued", "applied", "failed", "conflict"]),
    createdAt: Millis,
    expiresAt: Millis,
    error: optional(Str(512)),
    conflictKeys: optional(List(Str(120), 64)),
})
export type DashboardMetadataJob = typeof DashboardMetadataJob.Type
export const DashboardMetadataReadyResult = Schema.Struct({ jobs: readyJobs(DashboardMetadataJob) })
export type DashboardMetadataReadyResult = typeof DashboardMetadataReadyResult.Type
/** A route needs the owner's fresh read of the destination, and so does an event route or batch route that turns on */
export const DashboardMetadataExecuteRequest = Schema.Struct({
    ...origin,
    serverId: Id,
    jobId: Token,
    actorId: Id,
    managerAuthorized: Schema.Boolean,
    observedAt: Millis,
    recipientOwner: optional(MetadataLogsContext),
    recipientOwners: optional(Schema.Record(Id, MetadataLogsContext)),
    resolvedOwnerId: optional(Id),
})
export type DashboardMetadataExecuteRequest = typeof DashboardMetadataExecuteRequest.Type
/** settings holds the logging settings after this request applied the job, and is null otherwise */
export const DashboardMetadataExecuteResult = Schema.Struct({
    job: DashboardMetadataJob,
    settings: Schema.NullOr(MetadataLogsSettings),
})
export type DashboardMetadataExecuteResult = typeof DashboardMetadataExecuteResult.Type

export const DashboardCatalogChannel = Schema.Struct({
    id: Id,
    name: Str(100),
    type: Int(0, 1000),
    parentId: optional(Id),
})
export type DashboardCatalogChannel = typeof DashboardCatalogChannel.Type
export const DashboardCatalogRole = Schema.Struct({
    id: Id,
    name: Str(100),
    position: Int(0, 10000),
    managed: optional(Schema.Boolean),
    hoist: Schema.Boolean,
    hoistPosition: Schema.NullOr(Int(-2147483648, 2147483647)),
    permissions: PermissionBits,
})
export type DashboardCatalogRole = typeof DashboardCatalogRole.Type
export const DashboardCatalogSnapshot = Schema.Struct({
    serverId: Id,
    serverName: optional(Str(100)),
    ownerId: optional(Id),
    channels: List(DashboardCatalogChannel, STRUCTURE_CHANNELS).check(
        Schema.makeFilter((channels) => new Set(channels.map((channel) => channel.id)).size === channels.length),
    ),
    roles: List(DashboardCatalogRole, SERVER_ROLES).check(
        Schema.makeFilter((roles) => new Set(roles.map((role) => role.id)).size === roles.length),
    ),
    voiceRegions: optional(VoiceRegions),
    /** The roles that do not rank below NeonFlux's highest role, so it cannot give them. Absent when it could not tell */
    higherRoleIds: optional(List(Id, SERVER_ROLES)),
})
export type DashboardCatalogSnapshot = typeof DashboardCatalogSnapshot.Type
export const DashboardCatalogReadyRequest = Schema.Struct({ serverId: Id })
export type DashboardCatalogReadyRequest = typeof DashboardCatalogReadyRequest.Type
export const DashboardCatalogReadyJob = Schema.Struct({
    userId: Id,
    requestedAt: Millis,
})
export type DashboardCatalogReadyJob = typeof DashboardCatalogReadyJob.Type
export const DashboardCatalogReadyResult = Schema.Struct({
    jobs: List(DashboardCatalogReadyJob, 10).check(
        Schema.makeFilter((jobs) => new Set(jobs.map((job) => job.userId)).size === jobs.length),
    ),
})
export type DashboardCatalogReadyResult = typeof DashboardCatalogReadyResult.Type
export const DashboardCatalogFailure = Schema.Literals(["access", "error"])
export type DashboardCatalogFailure = typeof DashboardCatalogFailure.Type
export const DashboardCatalogAnswerRequest = Schema.Union([
    Schema.Struct({
        ...origin,
        serverId: Id,
        userId: Id,
        requestedAt: Millis,
        ok: Schema.Literal(true),
        snapshot: DashboardCatalogSnapshot,
    }),
    Schema.Struct({
        ...origin,
        serverId: Id,
        userId: Id,
        requestedAt: Millis,
        ok: Schema.Literal(false),
        failure: DashboardCatalogFailure,
    }),
])
export type DashboardCatalogAnswerRequest = typeof DashboardCatalogAnswerRequest.Type
export const DashboardCatalogAnswerResult = Schema.Struct({ recorded: Schema.Boolean })
export type DashboardCatalogAnswerResult = typeof DashboardCatalogAnswerResult.Type

/** The letters a member search needs, so one key never asks for half the server, and the most members it answers */
export const MEMBER_SEARCH_LETTERS = 2
export const MEMBER_SEARCH_RESULTS = 10
/** Part of a name, or the IDs of up to MEMBER_SEARCH_RESULTS members with a space between them */
export const MemberSearchText = Text(200)
/** A member someone looked for on the website, by the name the server shows and the one Fluxer signs them in with */
export const FoundMember = Schema.Struct({
    id: Id,
    name: Text(100),
    username: Text(100),
    bot: optional(Schema.Literal(true)),
})
export type FoundMember = typeof FoundMember.Type
export const MemberSearchReadyRequest = Schema.Struct({ serverId: Id })
export const MemberSearchReadyResult = Schema.Struct({
    jobs: List(Schema.Struct({ userId: Id, requestedAt: Millis, text: MemberSearchText }), 10),
})
export type MemberSearchReadyResult = typeof MemberSearchReadyResult.Type
/** Why a search has no answer: The person may no longer manage the server, Fluxer builds its member list first, or it could not be read */
export const MemberSearchFailure = Schema.Literals(["access", "indexing", "error"])
export type MemberSearchFailure = typeof MemberSearchFailure.Type
export const MemberSearchAnswer = Schema.Union([
    Schema.Struct({ ok: Schema.Literal(true), members: List(FoundMember, MEMBER_SEARCH_RESULTS) }),
    Schema.Struct({ ok: Schema.Literal(false), failure: MemberSearchFailure }),
])
export type MemberSearchAnswer = typeof MemberSearchAnswer.Type
export const MemberSearchAnswerRequest = Schema.Struct({
    ...origin,
    serverId: Id,
    userId: Id,
    requestedAt: Millis,
    answer: MemberSearchAnswer,
})
export const MemberSearchAnswerResult = Schema.Struct({ recorded: Schema.Boolean })
export type MemberSearchAnswerResult = typeof MemberSearchAnswerResult.Type
