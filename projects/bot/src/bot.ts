import {
    ChannelType,
    commands,
    links,
    MessageBuilder,
    MessageType,
    reactions,
    type BotOptions,
    type BotEventContext,
    type Client,
    type EventName,
    type Message,
    type MessageReference,
    type Observation,
    type ReactionEmoji,
    type ReplyInput,
} from "@neontechspace/fluxerly/effect"
import { createHealthProbe } from "@neontechspace/fluxerly/health"
import { Cause, Clock, Context, Deferred, Effect, Exit, Scope, Semaphore, Stream } from "effect"
import type { AfkStore } from "./afk-store.ts"
import { handleAfk } from "./afk.ts"
import type { BotConfig, BotRootConfig } from "./config.ts"
import { createCacheSnapshotSync } from "./cache-snapshots.ts"
import { parseManagement } from "./response-command.ts"
import type { ResponseStore } from "./responses-store.ts"
import { createTriggerMemory, handleManagement, handleResponse, responsesRechecks } from "./responses.ts"
import { code, commandHelp, notSetUp, replyCard, replyText } from "./reply-style.ts"
import type { ModerationStore } from "./moderation-store.ts"
import {
    handleSafetyCommand,
    initializeModeration,
    moderationActor,
    applyDefconPresence,
    repliedMessage,
} from "./moderation.ts"
import {
    isModerationWord,
    jailsMember,
    parseModerationWord,
    parseSafetyCommand,
    safetyGateClass,
    safetyNames,
    wordFeature,
    type SafetyName,
} from "./moderation-command.ts"
import { readAuthenticatedBotId, readSafetyAuthority, verifyPrivateAuthor } from "./safety-permissions.ts"
import {
    admitMemberMessage,
    containProtection,
    forgetRecentBanName,
    forgetServerSecurityMemory,
    handleBotProtectionMessage,
    handleProtectionJoin,
    isStaff,
    moderationRechecks,
    recordRecentBanName,
    rememberMemberName,
    trackModerationHints,
} from "./protections.ts"
import { TICKET_PANEL_EMOJI } from "@neonflux/contracts/member-notices"
import { altGuardSettings, moderationGate } from "@neonflux/contracts/moderation"
import { isYieldingCommand } from "@neonflux/contracts/responses"
import type { ServiceDashboardWork, ServiceWorkKind } from "@neonflux/contracts/service"
import type { ModerationActor } from "@neonflux/contracts/shared"
import type { PublishingStore } from "./publishing-store.ts"
import { parsePublishingCommand } from "./publishing-command.ts"
import { handlePublishing } from "./publishing.ts"
import type { RolesStore } from "./roles-store.ts"
import type { RolesSettings } from "@neonflux/contracts/roles"
import { parseRoleCommand, type RoleCommandName } from "./role-command.ts"
import { handleRoleCommand } from "./role-management.ts"
import {
    handleRoleJoin,
    liveRoleReaction,
    memberRoleWork,
    askedBefore,
    besideHandlers,
    ownRoleWork,
    RoleHandlingError,
    syncPanelReactions,
    waitForJoinRoles,
    type RoleReactionTarget,
} from "./roles.ts"
import { startAutoroleWorker } from "./autorole-worker.ts"
import { createVerificationWaits } from "./verification-waits.ts"
import { followMissedRoleReactions, restorePanelReactions } from "./role-reactions.ts"
import { startRoleReactionWorker } from "./role-reconciliation.ts"
import type { GreetingsStore } from "./welcome-store.ts"
import { parseGreetingsCommand, greetingsCritical } from "./welcome-command.ts"
import { handleGreetingsCommand } from "./welcome-management.ts"
import { startGreetingsWorker } from "./welcome-worker.ts"
import {
    createGreetingGate,
    greetingRechecks,
    greetingUpdate,
    observeGreetingJoin,
    observeGreetingMembership,
} from "./welcome-events.ts"
import { createTicketStore, type TicketStore } from "./ticket-store.ts"
import { parseTicketCommand } from "./ticket-command.ts"
import { createPlainDmAnswer, findTicketIntake, handleTicketCommand } from "./ticket-management.ts"
import {
    createTicketPanelIndex,
    followMissedTicketReactions,
    handleTicketPanelReaction,
    restoreTicketPanelReaction,
    ticketPanelIndexes,
} from "./ticket-panels.ts"
import { startTicketWorker } from "./ticket-worker.ts"
import { verifyTicketPrivateAuthor } from "./ticket-permissions.ts"
import type { LevelingStore } from "./level-store.ts"
import { parseLevelCommand, parseRankCommand, parseLeaderboardCommand } from "./level-command.ts"
import { handleLevelCommand } from "./level-management.ts"
import { levelCandidate, startLevelCreditWorker } from "./leveling.ts"
import { startLevelRoleWorker } from "./level-worker.ts"
import { startLevelPresence } from "./level-presence.ts"
import { startVoiceXp } from "./voice-xp.ts"
import type { EventsStore } from "./event-store.ts"
import { parseEventCommand, eventCritical, eventPublic } from "./event-command.ts"
import { handleEventCommand } from "./event-management.ts"
import { startEventsWorker } from "./event-worker.ts"
import type { SchedulesStore } from "./schedule-store.ts"
import { scheduleCritical } from "./schedule-command.ts"
import { startSchedulesWorker } from "./schedule-worker.ts"
import type { MilestonesStore } from "./milestone-store.ts"
import { parseMilestoneCommand } from "./milestone-command.ts"
import { handleMilestoneCommand } from "./milestone-management.ts"
import { verifyMilestonePrivateAuthor } from "./milestone-permissions.ts"
import { startMilestonesWorker } from "./milestone-worker.ts"
import type { SuggestionsStore } from "./suggestion-store.ts"
import { parseSuggestionCommand, suggestionCritical, suggestionPublic } from "./suggestion-command.ts"
import { handleSuggestionCommand } from "./suggestion-management.ts"
import { startSuggestionsWorker } from "./suggestion-worker.ts"
import {
    handleSuggestionReaction,
    handleSuggestionReactionsCleared,
    readSuggestionCards,
} from "./suggestion-reactions.ts"
import { followMissedSuggestionPosts, handleSuggestionForumThreadCreate } from "./suggestion-forum.ts"
import { followMissedLfgReactions, handleLfgCardReaction } from "./lfg-reactions.ts"
import {
    followMissedEventReactions,
    forgetEventCards,
    handleEventCardReaction,
    restoreEventReactions,
} from "./event-reactions.ts"
import { causeSummary, contained, warnFailure } from "./contained.ts"
import { straightQuotes } from "./command-arguments.ts"
import { startSignalledWorker, type SignalledWorker } from "./signalled-worker.ts"
import type { CleanupStore } from "./cleanup-store.ts"
import { parseCleanupCommand } from "./cleanup-command.ts"
import { handleCleanupCommand } from "./cleanup-management.ts"
import { startCleanupWorker } from "./cleanup-worker.ts"
import type { MetadataLogsStore } from "./metadata-log-store.ts"
import { isMetadataLogCommand, parseMetadataLogCommand } from "./metadata-log-command.ts"
import { handleMetadataLogCommand } from "./metadata-log-management.ts"
import { createMetadataGatewayAdmission, metadataRechecks } from "./metadata-log-events.ts"
import { startMetadataLogsWorker } from "./metadata-log-worker.ts"
import { createWebhookNames } from "./metadata-log-webhooks.ts"
import { createJoinHold } from "./join-hold.ts"
import { channelChanges } from "./metadata-log-projector.ts"
import type { BackupStore } from "./backup-store.ts"
import { parseBackupCommand } from "./backup-command.ts"
import { forgetBackupLock, handleBackupCommand, processBackupJobPass } from "./backup.ts"
import { handleServerExportCommand } from "./server-export.ts"
import type { ServerExportStore } from "./server-export-store.ts"
import {
    configScope,
    createInstallationClient,
    createServerRuntime,
    ServerScopeError,
    type ServerRuntime,
} from "./server-runtime.ts"
import {
    selectServerCommand,
    serverCommands,
    serverLabel,
    serverReply,
    namedRoles,
    validServerId,
    type DeploymentScope,
} from "./server-scope.ts"
import {
    createPrefixReader,
    forgetPrefix,
    handleNicknameCommand,
    handlePrefixCommand,
    handleRepliesCommand,
    refreshPrefix,
    serverCommandRule,
    serverOwnsCommand,
    serverOwnsWord,
    withPrefix,
    type GeneralSettingsStore,
} from "./general-settings.ts"
import { createVerificationStore, type VerificationStore } from "./verification-store.ts"
import {
    answerVerificationLink,
    reviewVerificationRequest,
    startVerificationWorker,
    verificationLinkReplies,
    verificationReactionNote,
    verificationReviewFailure,
} from "./verification.ts"
import {
    createDashboardPanelPublisher,
    startDashboardRolesWorker,
    type DashboardPanelPublisher,
    type DashboardPanelSync,
} from "./dashboard-roles.ts"
import { createPanelIndex } from "./role-panel-index.ts"
import type { AnalyticsStore } from "./analytics-store.ts"
import { startAnalyticsWorker } from "./analytics-worker.ts"
import { processRuntimeReloadPass } from "./runtime-reload.ts"
import { handleStatsCommand } from "./analytics-management.ts"
import { createWorkNotices, startWorkDispatcher } from "./work-dispatcher.ts"
import type { VoiceStore } from "./voice-store.ts"
import { parseVoiceCommand, voicePublic } from "./voice-command.ts"
import { handleVoiceCommand, handleVoicePanelReaction, processVoiceMemberPass } from "./voice-management.ts"
import { parseCommandRulesCommand } from "./command-rules-command.ts"
import { commandRuleRefusal, handleCommandRulesCommand, refuseCommand } from "./command-rules-management.ts"
import type { CommandRulesStore } from "./command-rules-store.ts"
import { createVoiceRuntime } from "./voice-worker.ts"
import type { RolePickerStore } from "./rolepicker-store.ts"
import { parseRolePickerCommand, rolePickerCritical } from "./rolepicker-command.ts"
import { handleRolePickerCommand } from "./rolepicker-management.ts"
import { processRolePickerPass } from "./rolepicker-worker.ts"
import type { StickyStore } from "./sticky-store.ts"
import { handleStickyCommand } from "./sticky-management.ts"
import { createRolePickerWatch } from "./rolepicker-watch.ts"
import { createStickyRuntime } from "./sticky-worker.ts"
import type { SidebarStore } from "./sidebar-store.ts"
import { handleSidebarCommand } from "./sidebar-management.ts"
import type { MemberListStore } from "./memberlist-store.ts"
import { handleMemberListCommand } from "./memberlist-management.ts"
import type { TemporaryRoleStore } from "./temprole-store.ts"
import { parseTemporaryRoleCommand, temporaryRoleCritical } from "./temprole-command.ts"
import { handleTemporaryRoleCommand } from "./temprole-management.ts"
import { restoreTemporaryRoles, startTemporaryRoleWorker, temporaryRoleRechecks } from "./temprole-worker.ts"
import type { HelpDeskStore } from "./helpdesk-store.ts"
import { handleHelpDeskInvocation, helpDeskCommands } from "./helpdesk-management.ts"
import { createHelpDeskRuntime, startHelpDeskWorker } from "./helpdesk-worker.ts"
import type { OnboardingStore } from "./onboarding-store.ts"
import { onboardingCritical, onboardingPublic, parseOnboardingCommand } from "./onboarding-command.ts"
import { handleOnboardingCommand } from "./onboarding-management.ts"
import { createOnboardingRuntime, registerOnboardingRuntime } from "./onboarding.ts"
import type { PresetStore } from "./preset-store.ts"
import { parsePresetCommand } from "./preset-command.ts"
import { handlePresetCommand } from "./preset-management.ts"
import type { LfgStore } from "./lfg-store.ts"
import { lfgStaff, parseLfgCommand } from "./lfg-command.ts"
import { handleLfgCommand, openDueLfgGroup } from "./lfg-management.ts"
import { leaveLfgGroups, lfgJoinEmoji, restoreLfgReaction, startLfgWorker } from "./lfg-worker.ts"
import type { YoutubeStore } from "./youtube-store.ts"
import type { TwitchStore } from "./twitch-store.ts"
import type { FeedStore } from "./feed-store.ts"
import { handleYoutubeCommand } from "./youtube-management.ts"
import { handleTwitchCommand } from "./twitch-management.ts"
import { handleFeedCommand } from "./feed-management.ts"
import { startYoutubeWorker } from "./youtube-worker.ts"
import { startTwitchWorker } from "./twitch-worker.ts"
import { startFeedWorker } from "./feed-worker.ts"
import type { CounterStore } from "./counter-store.ts"
import { handleCounterCommand } from "./counter-management.ts"
import { createCounterRuntime } from "./counter-worker.ts"
import type { BoardStore } from "./board-store.ts"
import { handleBoardCommand } from "./board-management.ts"
import { createBoardRuntime } from "./board-worker.ts"
import type { LinkPreviewStore } from "./links-store.ts"
import { handlePreviewsCommand } from "./links-management.ts"
import { createLinkPreviewRuntime } from "./links-worker.ts"
import type { ReportStore } from "./report-store.ts"
import { parseReportCommand, privateReport } from "./report-command.ts"
import { handleReportCommand } from "./report-management.ts"
import { createReportRuntime, type ReportRuntime } from "./reports.ts"
import type { ReminderStore } from "./remind-store.ts"
import { parseRemindCommand, remindCritical, remindStaff } from "./remind-command.ts"
import { handleRemindCommand } from "./remind-management.ts"
import { startReminderWorker } from "./remind-worker.ts"
import { GIVEAWAY_EMOJI } from "@neonflux/contracts/giveaways"
import type { GiveawayStore } from "./giveaway-store.ts"
import { giveawayCritical, parseGiveawayCommand } from "./giveaway-command.ts"
import { handleGiveawayCommand } from "./giveaway-management.ts"
import { startGiveawayWorker } from "./giveaway-worker.ts"
import type { ShowcaseStore } from "./showcase-store.ts"
import { parseShowcaseCommand, showcasePublic } from "./showcase-command.ts"
import { handleShowcaseCommand } from "./showcase-management.ts"
import { processShowcasePass } from "./showcase-worker.ts"
import type { ProfileStore } from "./profile-store.ts"
import { parseProfileCommand, profilePublic } from "./profile-command.ts"
import { handleProfileCommand } from "./profile-management.ts"
import { processProfilePass } from "./profile-worker.ts"
import { botMetrics, observeCosts, startCostSummary } from "./costs.ts"
import { carryEarlierMessage, earlierMessageOf, messageRevisionsOf } from "./message-revisions.ts"
import {
    forgetShardThreads,
    forgetServerThreads,
    forgetThread,
    forgetThreadsOf,
    rememberThread,
} from "./thread-memory.ts"
import { createOptionalWork, rememberAfk } from "./optional-work.ts"
import { createUsageGuard, startUsageReporter, type UsageGuard } from "./usage.ts"
import { anyOf } from "./closest-name.ts"
import {
    commandHint,
    createWordAnswers,
    handleHelpAll,
    handleHelpCommand,
    helpAllRequest,
    isServerOnlyCommand,
    serverOnlyReply,
} from "./help.ts"
import {
    handleHealthCommand,
    handleRecoveryCommand,
    handleSetupCommand,
    processSetupCheckPass,
    type SetupStore,
} from "./setup-check.ts"
import { createServerTrouble, noteTrouble, ServerTrouble } from "./trouble.ts"
import { processPrivateAccessPass, type PrivateDataStore } from "./private-data.ts"
import { processStructurePass } from "./structure.ts"
import type { StructureStore } from "./structure-store.ts"
import { processDashboardMcpPass } from "./dashboard-mcp.ts"
import type { DashboardMcpStore } from "./dashboard-mcp-store.ts"
import { processDashboardCatalogPass } from "./dashboard-catalog.ts"
import type { DashboardCatalogStore } from "./dashboard-catalog-store.ts"
import { processMemberSearchPass, type MemberSearchStore } from "./member-search.ts"
import { createStaffReport, processVerificationDeskPass, type VerificationDeskStore } from "./verification-desk.ts"
import { postInstallNote } from "./install-note.ts"
import { isMemberDataCommand } from "./member-data-command.ts"
import { handleMemberDataCommand } from "./member-data.ts"
import { createMemberDataStore, type MemberDataStore } from "./member-data-store.ts"
import type { AlertsStore } from "./alerts-store.ts"
import { createSecurityAlerts } from "./alerts-worker.ts"
import { handleAlertsCommand, handleInvitesCommand } from "./alerts-management.ts"
import type { LockdownStore } from "./lockdown-store.ts"
import { lockdownCritical, parseLockdownCommand } from "./lockdown-command.ts"
import { handleLockdownCommand } from "./lockdown-management.ts"
import { lockdownRuntimes, startLockdownWorker } from "./lockdown-worker.ts"
import type { AntiNukeStore } from "./antinuke-store.ts"
import { antiNukeCritical, parseAntiNukeCommand } from "./antinuke-command.ts"
import { handleAntiNukeCommand } from "./antinuke-management.ts"
import { createAntiNuke } from "./antinuke-worker.ts"
import type { JailStore } from "./jail-store.ts"
import { jailCritical, JAILED_COMMANDS, jailedRefusal, parseJailCommand } from "./jail-command.ts"
import { handleJailCommand } from "./jail-management.ts"
import { isConfined, isJailed } from "./jail-memory.ts"
import { createJail } from "./jail-worker.ts"
import type { RightsStore } from "./rights-store.ts"
import { createRights } from "./rights-worker.ts"

/** Backend adapters by feature. Omitted stores use the configured backend, and tests pass in-memory replacements */
export interface BotStores {
    readonly afk?: AfkStore | undefined
    readonly responses?: ResponseStore | undefined
    readonly moderation?: ModerationStore | undefined
    readonly publishing?: PublishingStore | undefined
    readonly roles?: RolesStore | undefined
    readonly greetings?: GreetingsStore | undefined
    readonly tickets?: TicketStore | undefined
    readonly leveling?: LevelingStore | undefined
    readonly events?: EventsStore | undefined
    readonly schedules?: SchedulesStore | undefined
    readonly milestones?: MilestonesStore | undefined
    readonly suggestions?: SuggestionsStore | undefined
    readonly cleanup?: CleanupStore | undefined
    readonly metadata?: MetadataLogsStore | undefined
    readonly backup?: BackupStore | undefined
    readonly serverExport?: ServerExportStore | undefined
    readonly general?: GeneralSettingsStore | undefined
    readonly verification?: VerificationStore | undefined
    readonly analytics?: AnalyticsStore | undefined
    readonly voice?: VoiceStore | undefined
    readonly commandRules?: CommandRulesStore | undefined
    readonly rolePicker?: RolePickerStore | undefined
    readonly temporaryRoles?: TemporaryRoleStore | undefined
    readonly onboarding?: OnboardingStore | undefined
    readonly presets?: PresetStore | undefined
    readonly showcases?: ShowcaseStore | undefined
    readonly profiles?: ProfileStore | undefined
    readonly setup?: SetupStore | undefined
    readonly privateData?: PrivateDataStore | undefined
    readonly memberData?: MemberDataStore | undefined
    readonly sticky?: StickyStore | undefined
    readonly sidebar?: SidebarStore | undefined
    readonly memberList?: MemberListStore | undefined
    readonly alerts?: AlertsStore | undefined
    readonly lockdown?: LockdownStore | undefined
    readonly antiNuke?: AntiNukeStore | undefined
    readonly jail?: JailStore | undefined
    readonly rights?: RightsStore | undefined
    readonly helpDesk?: HelpDeskStore | undefined
    readonly lfg?: LfgStore | undefined
    readonly youtube?: YoutubeStore | undefined
    readonly twitch?: TwitchStore | undefined
    readonly feed?: FeedStore | undefined
    readonly counters?: CounterStore | undefined
    readonly boards?: BoardStore | undefined
    readonly links?: LinkPreviewStore | undefined
    readonly reports?: ReportStore | undefined
    readonly reminders?: ReminderStore | undefined
    readonly giveaways?: GiveawayStore | undefined
    readonly structure?: StructureStore | undefined
    readonly mcp?: DashboardMcpStore | undefined
    readonly catalog?: DashboardCatalogStore | undefined
    readonly memberSearch?: MemberSearchStore | undefined
    readonly verificationDesk?: VerificationDeskStore | undefined
}

// Every gateway event a server runtime handles. Each is routed to exactly one runtime and never broadcast
const routedEvents = [
    "messageCreate",
    "messageUpdate",
    "guildMemberAdd",
    "guildMemberRemove",
    "guildMemberUpdate",
    "guildBanAdd",
    "guildBanRemove",
    "messageDelete",
    "messageDeleteBulk",
    "guildRoleCreate",
    "guildRoleUpdate",
    "guildRoleDelete",
    "guildRoleUpdateBulk",
    "guildChannelCreate",
    "guildChannelUpdate",
    "guildChannelDelete",
    "guildChannelUpdateBulk",
    "guildUpdate",
    "guildAuditLogEntryCreate",
    "messageReactionAdd",
    "messageReactionAddMany",
    "messageReactionRemove",
    "messageReactionRemoveAll",
    "messageReactionRemoveEmoji",
    "voiceStateUpdate",
    "voiceStateSnapshot",
    "guildDelete",
    "threadCreate",
    "threadUpdate",
    "threadDelete",
    "threadListSync",
    "stageInstanceCreate",
    "stageInstanceUpdate",
    "stageInstanceDelete",
    "inviteCreate",
    "inviteDelete",
] as const satisfies readonly EventName[]
type ScopedBotOptions = ReturnType<typeof createScopedBotOptions>
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
type Assert<T extends true> = T
// Compilation fails when a runtime handler is added without routing it, or the reverse
export type RoutedEventsComplete = Assert<Same<keyof ScopedBotOptions["events"], (typeof routedEvents)[number]>>

// Multi-mode sizing for a public bot. The technology guide explains these values
const MULTI_EVENT_CONCURRENCY = 8
// Waiting events of a routed event name, across all servers, before the busiest server, counting the arriving event, loses its oldest. Every server that has
// not started yet holds its events, including those waiting for one of the four start slots. In steady state it also bounds a slow
// backend's backlog per event name. The SDK's 4 MiB limit on waiting event JSON applies to each event name as well, and a message now
// carries its author's member, so about 2 KB per message reaches it first
const MULTI_EVENT_QUEUE = 2000
// The byte limit of the two events that GUILD_CREATE emits. The SDK counts each at the whole frame, 50 to 100 times what it retains, so the
// default 4 MiB would drop them at a restart, and 1 GiB of frames still bounds hostile input
const GUILD_FRAME_BYTES = 1073741824
const MULTI_REST = { concurrency: 16, mediaConcurrency: 2, maxQueued: 512, queuedJsonMaxBytes: 4194304 } as const
// Enough slots for the reads of a few commands and reactions side by side
const SINGLE_REST = { concurrency: 12 } as const
// Warn when an event handler runs past thirty seconds without completing, matching Fluxerly's default request deadline
const HUNG_HANDLER_MS = 30000
/** The commands besides the moderation words whose last argument is text as typed */
const FREE_TEXT_COMMANDS: ReadonlySet<string> = new Set(["suggest", "ticket", "helpdesk", "welcome", "goodbye"])
// Text that can start with a server's command prefix. Any other text is ordinary chat without a prefix read
const PREFIX_START = /^[!$%&*+,.?~^|:/-]/
const RUNTIME_START_CONCURRENCY = 4
// Names of banned members one server reads from Fluxer at most, in ten minutes
const BAN_NAME_READS = 30,
    BAN_NAME_READS_MS = 600000
// The pause before a failed server registration is tried again, from five seconds doubling up to ten minutes
const registrationRetryMs = (failures: number) => Math.min(600000, 2500 * 2 ** failures)
const GUILD_LIST_LIMIT = 100000
// The servers Fluxer lists for the bot. A list that reached the limit is truncated and cannot prove absence beyond its
// last server
const listGuilds = (client: Client) =>
    Effect.gen(function* () {
        const guildIds: string[] = []
        yield* client.guilds.iterate({ maxItems: GUILD_LIST_LIMIT, maxPages: GUILD_LIST_LIMIT / 200 + 1 }).pipe(
            Stream.runForEach((guild) =>
                Effect.sync(() => {
                    guildIds.push(guild.id)
                }),
            ),
        )
        return { guildIds, complete: guildIds.length < GUILD_LIST_LIMIT }
    })
// Single mode starts its server without asking Fluxer, so a wrong server ID or a bot that was never invited would
// connect and answer nothing. Only a complete list proves the bot is missing, and a failed read proves nothing. With a backend,
// the server ID lives in the Convex deployment
const checkMembership = (client: Client, serverId: string, backend: boolean) =>
    listGuilds(client).pipe(
        Effect.flatMap(({ guildIds, complete }) =>
            complete && !guildIds.includes(serverId)
                ? Effect.logWarning(
                      `NeonFlux is not in server ${serverId}. Invite the bot to that server or set NEONFLUX_SERVER_ID${backend ? " in the Convex deployment" : ""} to the right server`,
                  )
                : Effect.void,
        ),
        Effect.catchCause((cause) => (Cause.hasInterrupts(cause) ? Effect.failCause(cause) : Effect.void)),
    )
// The SDK caches that evaluation reads, kept current by gateway events and bounded across the whole client.
// Messages, users and directMessages remain disabled to keep RAM bounded
const CACHE = {
    guilds: { maxEntries: 5000, maxBytes: 8388608 },
    members: { maxEntries: 20000, maxBytes: 16777216 },
    // The role limit counts the roles of every server together, and a server's role list is complete only while all of them fit
    roles: { maxEntries: 50000, maxBytes: 16777216 },
    channels: { maxEntries: 20000, maxBytes: 33554432 },
    voiceStates: { maxEntries: 10000, maxBytes: 4194304 },
} as const

// Guild channel types whose messages can be routed to a server runtime when a gateway event omits guildId
const routableGuildChannelTypes: readonly number[] = [
    ChannelType.Text,
    ChannelType.Voice,
    ChannelType.Category,
    ChannelType.Announcement,
    ChannelType.AnnouncementThread,
    ChannelType.PublicThread,
    ChannelType.PrivateThread,
    ChannelType.Stage,
]

export function createBotOptions(options: BotRootConfig, stores: BotStores = {}) {
    // Every runtime's backend answers report the due times of work their writes create to the one dispatcher
    const notices = createWorkNotices()
    const config: BotRootConfig = options.backend
        ? { ...options, backend: { ...options.backend, onWorkDue: notices.report } }
        : options
    const scope = configScope(config)
    const multi = scope.mode === "multi"
    // Usage reports set it, and every runtime's optional work follows it
    const guard = createUsageGuard()
    const runtimes = createRuntimeRegistry(config, scope, stores, guard)
    // Waits for a runtime that is still starting, then says whether it still serves its server as the registry's current entry
    const serving = (entry: RuntimeEntry) =>
        Deferred.await(entry.ready).pipe(
            Effect.map(() => entry.runtime.active() && runtimes.get(entry.runtime.config.serverId) === entry),
        )
    // Single mode always names its configured server. Multi mode serves the servers registered now
    const served = (serverId: string) =>
        scope.mode === "single" ? serverId === scope.serverIds[0] : runtimes.has(serverId)
    // Finds the open intake a plain DM answers. The lookup binds no server, so it uses the root backend configuration
    const intakes =
        scope.mode === "single" && stores.tickets
            ? stores.tickets
            : config.backend
              ? createTicketStore(config.backend)
              : undefined
    const memberData = stores.memberData ?? (config.backend ? createMemberDataStore(config.backend) : undefined)
    const answerPlainDm = createPlainDmAnswer(scope)
    const events: NonNullable<BotOptions<unknown>["events"]> = {}
    const serverEvent = { concurrency: multi ? MULTI_EVENT_CONCURRENCY : 1, hungHandlerMs: HUNG_HANDLER_MS }
    for (const name of routedEvents) {
        const handler = (context: BotEventContext<EventName>) => {
            const work = Effect.gen(function* () {
                const payload = context.event as unknown as {
                    guildId?: string
                    channelId?: string
                    id?: string
                    content?: string
                    channelType?: number
                    guild?: { id: string }
                }
                // A new invite names its server in guild
                let guildId =
                    payload.guildId ??
                    (name === "guildUpdate" || name === "guildDelete"
                        ? payload.id
                        : name === "inviteCreate"
                          ? payload.guild?.id
                          : undefined)
                // An event waits for the joins of its server that were received before it, whether or not the server is
                // served yet, so it never reaches a runtime that a pending join is about to replace or retire
                const receipt = context.context.receipt
                if (guildId !== undefined) {
                    yield* runtimes.joinedBefore(guildId, receipt)
                    if (!served(guildId)) return
                }
                // Webhook and other bots' messages reach automod only in a server that checks them, so they cost nothing while it is off.
                // Other handlers skip bots' and webhooks' messages, and a webhook's edits still reach metadata logs
                const posted =
                    name === "messageCreate"
                        ? (context as BotEventContext<"messageCreate">).message
                        : name === "messageUpdate"
                          ? (context as BotEventContext<"messageUpdate">).event
                          : undefined
                const checker =
                    posted &&
                    (posted.author.isBot || posted.webhookId) &&
                    !posted.author.isSystem &&
                    (posted.type === MessageType.Default || posted.type === MessageType.Reply) &&
                    guildId !== undefined
                        ? runtimes.get(guildId, receipt)
                        : undefined
                // A runtime still starting has not loaded whether it checks bot messages or logs webhook posts, so both wait for its setup
                const ready = checker && (yield* serving(checker)) ? checker : undefined
                const checked = ready?.options.botMessages.enabled() ? ready : undefined
                const revisions = messageRevisionsOf(context.client)
                // A deletion carries no author flags, so the memory notes another bot's message to keep it out of logs.
                // Fluxer may mark a webhook's author as a bot, and its edits and deletions are logged all the same
                if (posted?.author.isBot && !posted.webhookId && !checked) {
                    if (name === "messageCreate") revisions.observed(posted)
                    return
                }
                // A link preview or another embed-only update changes nothing a feature reads. The memory returns what it
                // knew of the message before, which the routed event carries to metadata logs
                const edit =
                    name === "messageUpdate"
                        ? revisions.changed((context as BotEventContext<"messageUpdate">).event)
                        : undefined
                if (edit && !edit.needed) return
                if (posted && checked) {
                    if (name === "messageCreate") revisions.created(posted)
                    yield* checked.options.botMessages.handle(
                        name === "messageCreate" ? "create" : "edit",
                        posted,
                        context.client,
                    )
                    if (!posted.webhookId && (name === "messageCreate" || posted.author.isBot)) return
                }
                if (name === "messageCreate") {
                    const messageContext = context as BotEventContext<"messageCreate">
                    if (
                        messageContext.message.author.isSystem ||
                        messageContext.message.webhookId ||
                        (messageContext.message.type !== MessageType.Default &&
                            messageContext.message.type !== MessageType.Reply)
                    ) {
                        // Only a webhook's message is logged. Its post costs nothing unless that server's switch is on
                        if (messageContext.message.webhookId && !messageContext.message.author.isSystem) {
                            revisions.created(messageContext.message)
                            if (ready) yield* ready.options.webhookPost(messageContext.message, context.client)
                        } else revisions.observed(messageContext.message)
                        return
                    }
                    revisions.created(messageContext.message)
                }
                // A message event reports its channel's type. A DM (1) needs no channel read and a group DM (3) is
                // ignored. Cached guild channels avoid a REST read; uncached channels and DMs without a type read the channel
                const channelType = name === "messageCreate" ? payload.channelType : undefined
                if (guildId === undefined && channelType === 3) return
                if (guildId === undefined && payload.channelId && channelType !== 1) {
                    const cached = context.client.channels
                        ? yield* context.client.channels.get(payload.channelId)
                        : undefined
                    if (cached && cached.id === payload.channelId) {
                        yield* runtimes.joinedBefore(cached.guildId, receipt)
                        if (
                            !served(cached.guildId) ||
                            typeof cached.type !== "number" ||
                            !routableGuildChannelTypes.includes(cached.type)
                        )
                            return
                        guildId = cached.guildId
                    } else {
                        const response = yield* context.client.rest
                            .request({ method: "GET", path: `/channels/${payload.channelId}`, timeoutMs: 5000 })
                            .pipe(Effect.catch(() => Effect.succeed(undefined)))
                        const channel =
                            response?.status === 200 &&
                            response.body !== null &&
                            typeof response.body === "object" &&
                            !Array.isArray(response.body)
                                ? (response.body as Record<string, unknown>)
                                : undefined
                        if (!channel || channel.id !== payload.channelId) return
                        if (channel.guild_id !== undefined) {
                            if (!validServerId(channel.guild_id)) return
                            // The channel read names the server, so the joins of it received before this message are
                            // awaited here
                            yield* runtimes.joinedBefore(channel.guild_id, receipt)
                            if (
                                !served(channel.guild_id) ||
                                !routableGuildChannelTypes.includes(channel.type as number)
                            )
                                return
                            guildId = channel.guild_id
                        } else if (name !== "messageCreate" || channel.type !== 1) return
                    }
                }
                // A member's own data spans every server, so !mydata in a DM selects none
                if (name === "messageCreate" && guildId === undefined && isMemberDataCommand(payload.content ?? ""))
                    return yield* handleMemberDataCommand(memberData, context as BotEventContext<"messageCreate">)
                // Only validate selectors after resolving the channel, so even errors stay out of group DMs
                let selected: ReturnType<typeof selectServerCommand>
                let intakeNo: number | undefined
                if (name === "messageCreate") {
                    const messageContext = context as BotEventContext<"messageCreate">
                    const content = payload.content ?? ""
                    // Known server-only commands sent in a multi-mode DM without --server say so immediately instead of demanding a selector first
                    const dmName =
                        guildId === undefined && multi
                            ? /^\s*!([a-z0-9][a-z0-9_-]*)(?=\s|$)/i.exec(content)?.[1]?.toLowerCase()
                            : undefined
                    if (dmName && isServerOnlyCommand(dmName) && !/^\s*!\S+\s+--server(?:\s|$)/.test(content)) {
                        yield* messageContext.reply({ content: serverOnlyReply(dmName) })
                        return
                    }
                    // A message link names the server its report is for, so a report in a DM needs no selector
                    const reported = guildId === undefined ? privateReport(content) : undefined,
                        report =
                            reported && served(reported.target.serverId)
                                ? {
                                      serverId: reported.target.serverId,
                                      content: `!report ${links.message(
                                          { id: reported.target.messageId, channelId: reported.target.channelId },
                                          { id: reported.target.channelId, guildId: reported.target.serverId },
                                      )} ${reported.rest}`,
                                  }
                                : undefined
                    selected =
                        reported?.command && report ? report : selectServerCommand(content, scope, served, guildId)
                    if (selected && "error" in selected) {
                        yield* messageContext.reply({ content: selected.error })
                        return
                    }
                    // A plain DM answers the member's one open ticket intake
                    let plain = !selected && guildId === undefined
                    if (plain && intakes) {
                        const open = yield* findTicketIntake(intakes, messageContext, served, scope)
                        plain = open === "none"
                        if (open && open !== "none") {
                            selected = { serverId: open.serverId, content: messageContext.message.content }
                            intakeNo = open.intakeNo
                        }
                    }
                    // Without !report a link is a report only when no ticket question waited for it
                    selected ??= report
                    if (!selected) {
                        // Many people write to a bot this way first, so silence would look like a broken bot
                        if (plain)
                            yield* contained(answerPlainDm(messageContext), "A private message could not be answered")
                        return
                    }
                }
                const serverId = selected && !("error" in selected) ? selected.serverId : guildId
                if (!serverId) return
                // An event of a server is run only by a runtime registered before it was received, so one held for a
                // runtime that was removed never reaches the replacement. A DM names its server by a selector and
                // holds nothing, so it goes to the server's current runtime
                const runtime = runtimes.get(serverId, guildId === undefined ? undefined : receipt)
                if (!runtime) return
                const event = guildId && payload.guildId === undefined ? { ...context.event, guildId } : context.event
                if (edit) carryEarlierMessage(event, edit.previous)
                let routed = { ...context, event }
                if (name === "messageCreate") {
                    const original = context as BotEventContext<"messageCreate">
                    const message = {
                        ...original.message,
                        ...(guildId ? { guildId } : {}),
                        content: selected && !("error" in selected) ? selected.content : original.message.content,
                    }
                    // A private reply in multi mode names its server. Fluxerly sends no mention notifications unless the input names them
                    const reply: typeof original.reply = (input, settings) =>
                        Effect.gen(function* () {
                            if (guildId) return yield* original.reply(input, settings)
                            const built = yield* namedRoles(
                                original.client,
                                serverId,
                                typeof input === "string"
                                    ? { content: input }
                                    : ((input instanceof MessageBuilder ? input.build() : input) as ReplyInput),
                            )
                            if (!multi) return yield* original.reply(built, settings)
                            const { messageReference: _ignored, ...body } = built
                            return yield* original.reply(
                                serverReply(body as ReplyInput, yield* serverLabel(original.client, serverId)),
                                settings,
                            )
                        })
                    routed = { ...routed, event: message, message, reply } as typeof routed
                }
                const answered = intakeNo
                const invoke = (
                    answered === undefined
                        ? runtime.options.events[name].handler
                        : (value: BotEventContext<"messageCreate">) => runtime.options.intakeReply(value, answered)
                ) as (value: BotEventContext<EventName>) => Effect.Effect<unknown, unknown>
                // The SDK holds events keyed by their server until its runtime has started, with no handler slot. It
                // keeps a key ready while that key has running or queued events, so an event can skip that hold, and
                // then it waits only for the joins of its server received before it, as above. A DM is keyed by its
                // channel and never waits for a join or a start, since it would keep a shared handler slot: A DM that
                // names a server gets the selector's answer, or the reply that the server is still starting. A message
                // without a server ID is placed by a channel read, which awaits the joins as well, and waits here for
                // the start. A retired or replaced runtime ignores the event. An unavailable notice never waits for a
                // start, since it only marks voice rooms unsynced, which holds before setup too, and the voice tracker
                // ignores the snapshots received before it
                if (name !== "guildDelete") {
                    if (!Deferred.isDoneUnsafe(runtime.ready) && name === "messageCreate" && guildId === undefined) {
                        yield* (routed as BotEventContext<"messageCreate">).reply({
                            content: "This server is still starting. Try again in a moment",
                        })
                        return
                    }
                    if (!(yield* serving(runtime))) return
                }
                yield* invoke(routed).pipe(
                    // Fluxerly logs a failed handler itself, without the server it failed for
                    Effect.tapCause((cause) =>
                        Cause.hasInterrupts(cause) ? Effect.void : noteTrouble(causeSummary(cause)),
                    ),
                    Effect.provideService(ServerTrouble, runtime.trouble),
                )
            })
            return work
        }
        Object.assign(events, {
            [name]: {
                ...serverEvent,
                ...(multi
                    ? {
                          partition: "guild" as const,
                          partitionReady: runtimes.ready,
                          maxPendingMessages: MULTI_EVENT_QUEUE,
                      }
                    : {}),
                ...(name === "voiceStateSnapshot" ? { maxPendingBytes: GUILD_FRAME_BYTES } : {}),
                handler,
            },
        })
    }
    // The routed guildDelete tells a temporarily unavailable server's runtime about the outage
    const routedDelete = (
        events.guildDelete as { handler: (context: BotEventContext<"guildDelete">) => Effect.Effect<unknown, unknown> }
    ).handler
    // A server that becomes available or unavailable may have changed unseen, so the threads kept for it are forgotten
    Object.assign(events, {
        // Startup hydration, recovery and Resume repeat guildCreate, so multi-mode registration is idempotent
        guildCreate: {
            ...serverEvent,
            maxPendingBytes: GUILD_FRAME_BYTES,
            // Runs when the event is received, before the same frame's voice snapshot is offered, so that snapshot and
            // every later event of the server wait for the join instead of being ignored as unserved. It also starts
            // the join, so a full queue or a busy handler slot can neither lose nor delay it. The frame limit above
            // keeps a large frame from being dropped before this runs
            ...(multi
                ? {
                      partition: (event: { readonly id: string }) => {
                          runtimes.joining(event)
                          return event.id
                      },
                      maxPendingMessages: MULTI_EVENT_QUEUE,
                  }
                : {}),
            // A server becoming available forgets its threads and remembered messages, and in single mode records its join once for the install note
            handler: ({ event, client }: BotEventContext<"guildCreate">) =>
                Effect.gen(function* () {
                    forgetServerThreads(client, event.id)
                    messageRevisionsOf(client).forgetServer(event.id)
                    if (!multi) yield* runtimes.welcomeSingle(event.id)
                }),
        },
        // A temporarily unavailable server keeps its runtime. Any other deletion in multi mode means the bot no longer sees the server
        guildDelete: {
            ...serverEvent,
            // A removal is started when received, like a join, so the registry applies it in receipt order with the
            // joins of its server. A server still joining holds its outage notices, without a handler slot, until its
            // join is decided. A notice then reaches the runtime that is starting, whose voice tracker orders it
            // against the snapshots by receipt
            ...(multi
                ? {
                      partition: (event: { readonly id: string; readonly unavailable?: boolean }) => {
                          if (!event.unavailable) runtimes.leaving(event)
                          return event.id
                      },
                      partitionReady: runtimes.joined,
                  }
                : {}),
            handler: (context: BotEventContext<"guildDelete">) =>
                Effect.suspend(() => {
                    forgetServerThreads(context.client, context.event.id)
                    messageRevisionsOf(context.client).forgetServer(context.event.id)
                    return multi && !context.event.unavailable ? Effect.void : routedDelete(context)
                }),
        },
    })
    let connected: Client | undefined
    const snapshotStore = createCacheSnapshotSync(config.cacheSnapshotDir)
    // Every handler is registered before the gateway connects, so automatic filtering asks Fluxer not to send the other
    // dispatch types, such as typing and presence updates
    // Bot-authored messages reach the router, which passes on only those a server's automod checks
    return {
        token: config.token,
        processSignals: true,
        ignoreBots: false,
        ...(multi ? { sharding: "auto" as const, rest: MULTI_REST } : { rest: SINGLE_REST }),
        events,
        cache: snapshotStore ? { ...CACHE, snapshotStore } : CACHE,
        observe: (observation: Observation) => {
            observeCosts(observation)
            // A lost connection can miss events that a new session does not replay
            if (observation.type === "reconnect" && connected) {
                const client = connected
                forgetShardThreads(client, observation.shardId)
                messageRevisionsOf(client).forgetWhere(
                    (guildId) => client.shardIdForGuild(guildId) === observation.shardId,
                )
            }
        },
        gateway: { ignoredEvents: "auto" as const, compress: "zstd-stream" as const },
        setup: (client: Client) =>
            Effect.gen(function* () {
                connected = client
                botMetrics.attachDiagnostics(client)
                yield* Effect.addFinalizer(() =>
                    Effect.sync(() => {
                        botMetrics.attachDiagnostics(undefined)
                    }),
                )
                if (config.healthPort !== undefined) {
                    const probe = createHealthProbe(client, { port: config.healthPort })
                    const probeUrl = yield* Effect.promise(() => probe.start())
                    yield* Effect.addFinalizer(() => Effect.promise(() => probe.close()).pipe(Effect.ignore))
                    yield* Effect.logInfo(`Health probe listening at ${probeUrl}`)
                }
                yield* startCostSummary(client)
                // The first usage report answers the bill guard's state while the runtimes start
                if (config.backend) yield* startUsageReporter(config.backend, guard)
                const servers = yield* runtimes.start(client, yield* Effect.scope)
                // One dispatcher serves every runtime in both modes, so a server without due work causes no backend requests
                if (config.backend) yield* startWorkDispatcher(config.backend, runtimes.wake, notices)
                // Says whether the website origin and backup key are set, never their values
                yield* Effect.logInfo(
                    `NeonFlux started in ${multi ? `multi mode for ${servers} ${servers === 1 ? "server" : "servers"}` : `single mode for server ${scope.serverIds[0]}`}, website origin ${config.websiteUrl ? "set" : "not set"}, backup key ${config.backupKey ? "set" : "not set"}`,
                )
            }),
    } satisfies BotOptions<unknown>
}

/**
 * A received join or permanent removal of a server that is not yet decided. The registry applies the changes of one
 * server in receipt order. The router follows it for joins: events received after a join wait for it, and those
 * received before do not. The SDK hold for a key waits for every pending join of the server
 */
interface PendingChange {
    readonly kind: "join" | "leave"
    readonly receipt: number
    /**
     * For a join, the receipt from which the runtime it registers serves events. It is that of the first join of the
     * pending joins it follows, so events held across a failed registration and its retry are still served. A removal
     * does not use it
     */
    readonly since: number
    readonly decided: Deferred.Deferred<void>
}

interface RuntimeEntry {
    readonly runtime: ServerRuntime
    readonly options: ScopedBotOptions
    /** Done once setup has finished or the runtime is retired, which releases the server's held events */
    readonly ready: Deferred.Deferred<void>
    /** Events received before this receipt belong to an earlier runtime of the server, which this one does not serve */
    readonly since: number
    /** What failed for this server, for its problem report */
    readonly trouble: ReturnType<typeof createServerTrouble>
    started: boolean
    /** Set when the backend registration started a new installation, until the install note is posted */
    welcome?: boolean
    scope?: Scope.Closeable
}

// Server runtimes by ID. Single mode serves its configured server. Multi mode serves the servers the bot is in and retires those it leaves
function createRuntimeRegistry(root: BotRootConfig, scope: DeploymentScope, stores: BotStores, guard: UsageGuard) {
    const entries = new Map<string, RuntimeEntry>()
    // Every backend join and leave passes through this one queue, so a registration and a removal never race. Its
    // waiters are served in the order they reached it, which is not receipt order, so the order within one server comes
    // from the pending changes
    const queue = Semaphore.makeUnsafe(1)
    const startPermits = Semaphore.makeUnsafe(RUNTIME_START_CONCURRENCY)
    // The joins and removals of each server that were received and are not yet decided
    const changes = new Map<string, PendingChange[]>()
    const mark = (serverId: string, kind: PendingChange["kind"], receipt: number) => {
        // A session check numbers its removals as of when it began, so a change can be marked behind a later one
        const list = changes.get(serverId) ?? [],
            index = list.findLastIndex((other) => other.receipt <= receipt) + 1,
            last = list[index - 1]
        const change: PendingChange = {
            kind,
            receipt,
            since: kind === "join" && last?.kind === "join" ? last.since : receipt,
            decided: Deferred.makeUnsafe<void>(),
        }
        changes.set(serverId, list.toSpliced(index, 0, change))
        return change
    }
    const decide = (serverId: string, change: PendingChange) => {
        const rest = (changes.get(serverId) ?? []).filter((other) => other !== change)
        if (rest.length > 0) changes.set(serverId, rest)
        else changes.delete(serverId)
        Deferred.doneUnsafe(change.decided, Effect.void)
    }
    // The pending changes of a server received before a receipt number, or all of them, of one kind or of both
    const waiting = (serverId: string, kind?: PendingChange["kind"], before = Number.POSITIVE_INFINITY) =>
        (changes.get(serverId) ?? []).filter(
            (change) => change.receipt < before && (kind === undefined || change.kind === kind),
        )
    const decisions = (list: readonly PendingChange[]) =>
        Effect.forEach(list, (change) => Deferred.await(change.decided), { discard: true })
    // Runs a change's work after the earlier changes of its server are decided. Whatever the work does, even when it
    // fails or is interrupted, the changes and events waiting for it go on
    const apply = <A, E>(serverId: string, change: PendingChange, work: Effect.Effect<A, E>) =>
        Effect.suspend(() => decisions(waiting(serverId, undefined, change.receipt))).pipe(
            Effect.andThen(queue.withPermit(work)),
            Effect.ensuring(Effect.sync(() => decide(serverId, change))),
        )
    const installationJoin = root.backend ? createInstallationClient(root.backend) : undefined
    const installations = scope.mode === "multi" ? installationJoin : undefined
    let singleJoinState: "idle" | "pending" | "done" = "idle"
    // The receipt of each server's latest guildCreate, which proves the server is still there
    const created = new Map<string, number>()
    let lifetime:
        { readonly client: Client; readonly scope: Scope.Scope; readonly context: Context.Context<never> } | undefined
    // The receipt of the event being received. The SDK numbers an event before it calls the partition functions that
    // report joins and removals, and nothing is received before start sets the lifetime
    const received = () => lifetime?.client.lastReceipt ?? 0

    function register(serverId: string, since = 0) {
        const existing = entries.get(serverId)
        if (existing) return existing
        const runtime = createServerRuntime(root, serverId, () => retire(entry))
        const injected = Object.fromEntries(Object.entries(stores).filter(([, store]) => store !== undefined))
        const entry: RuntimeEntry = {
            runtime,
            options: createScopedBotOptions(
                runtime.config,
                scope.mode === "single" ? { ...runtime.adapters, ...injected } : (runtime.adapters ?? {}),
                guard.paused,
            ),
            ready: Deferred.makeUnsafe<void>(),
            since,
            trouble: createServerTrouble(),
            started: false,
        }
        entries.set(serverId, entry)
        return entry
    }
    // Retiring stops the runtime's backend requests, workers and event routing. Its stored data stays in the backend
    function retire(entry: RuntimeEntry) {
        const serverId = entry.runtime.config.serverId,
            runtimeScope = entry.scope,
            client = lifetime?.client
        if (entries.get(serverId) === entry) entries.delete(serverId)
        entry.runtime.deactivate()
        Deferred.doneUnsafe(entry.ready, Effect.void)
        if (runtimeScope)
            Effect.runFork(
                Scope.close(runtimeScope, Exit.void).pipe(
                    Effect.andThen(client ? applyDefconPresence(client, entry.runtime.config, undefined) : Effect.void),
                    Effect.catchCause(() => Effect.void),
                ),
            )
    }
    const postWelcomeNote = (entry: RuntimeEntry) =>
        Effect.gen(function* () {
            if (!lifetime || !entry.scope || !entry.runtime.active()) return
            const { client } = lifetime,
                serverId = entry.runtime.config.serverId
            const prefix = entry.runtime.adapters
                ? entry.runtime.adapters.general.get().pipe(
                      Effect.map((settings) => settings.prefix),
                      Effect.catch(() => Effect.succeed("!")),
                  )
                : Effect.succeed("!")
            yield* prefix.pipe(
                Effect.flatMap((value) =>
                    postInstallNote(client, serverId, value, root.websiteUrl, scope.mode === "multi"),
                ),
                Effect.catch((error) => warnFailure(`Server ${serverId} install note could not be posted`, error)),
                Effect.forkIn(entry.scope),
            )
        })
    // Setup runs in the server's own scope. Single mode stops on a setup failure, while multi mode keeps serving that server
    const start = (entry: RuntimeEntry) =>
        Effect.gen(function* () {
            if (entry.started || !entry.runtime.active() || !lifetime) return
            const { client, scope: rootScope } = lifetime
            entry.started = true
            const runtimeScope = yield* Scope.fork(rootScope)
            entry.scope = runtimeScope
            // Every start, at startup or on a later join, shares one process budget, so many servers never start against the backend at once
            const exit = yield* Effect.exit(
                startPermits.withPermit(Scope.provide(entry.options.setup(client), runtimeScope)),
            )
            if (Exit.isFailure(exit)) {
                if (Cause.hasInterrupts(exit.cause) || scope.mode === "single")
                    return yield* Effect.failCause(exit.cause)
                yield* warnFailure(`Server ${entry.runtime.config.serverId} startup recovery paused`, exit.cause)
            }
            yield* Deferred.succeed(entry.ready, undefined)
            if (entry.welcome && entry.runtime.active()) {
                entry.welcome = false
                yield* postWelcomeNote(entry)
            }
        }).pipe(Effect.provideService(ServerTrouble, entry.trouble))
    // A server whose registration failed is registered again after a pause, until it works, the server is removed or another change of it is
    // on its way, which then decides. The event numbers of the retry are those of a change received when it starts, half a step after the
    // last event, so no event shares its number
    const retries = new Map<string, number>()
    const registerLater = (serverId: string) => {
        if (!lifetime) return
        const failures = (retries.get(serverId) ?? 0) + 1,
            { client } = lifetime
        retries.set(serverId, failures)
        Effect.runForkWith(lifetime.context)(
            Effect.sleep(registrationRetryMs(failures)).pipe(
                Effect.andThen(
                    Effect.sync(() => {
                        if (retries.get(serverId) !== failures || entries.has(serverId) || changes.has(serverId)) return
                        launch(serverId, "join", client.lastReceipt + 0.5, join(serverId))
                    }),
                ),
                Effect.forkIn(lifetime.scope),
            ),
        )
    }
    // Runs inside the queue. A server the backend could not register is retired until a later try works
    const registerWithBackend = (entry: RuntimeEntry) =>
        Effect.suspend(() => {
            const serverId = entry.runtime.config.serverId
            if (!installations || entries.get(serverId) !== entry || !entry.runtime.active())
                return Effect.succeed(false)
            return installations.join(serverId).pipe(
                Effect.map((welcome) => {
                    retries.delete(serverId)
                    entry.welcome = welcome
                    return true
                }),
                Effect.catch((error) =>
                    Effect.sync(() => {
                        retire(entry)
                        registerLater(serverId)
                    }).pipe(
                        Effect.andThen(
                            warnFailure(
                                `Server ${serverId} could not be registered. NeonFlux tries again until it works`,
                                error,
                            ),
                        ),
                        Effect.as(false),
                    ),
                ),
            )
        })
    // Runs inside the queue
    const remove = (serverId: string) =>
        Effect.gen(function* () {
            const entry = entries.get(serverId)
            if (entry) retire(entry)
            retries.delete(serverId)
            if (installations)
                yield* installations
                    .leave(serverId)
                    .pipe(
                        Effect.catch((error) =>
                            warnFailure(
                                `Server ${serverId} removal could not be recorded. The next startup records it`,
                                error,
                            ),
                        ),
                    )
        })
    // The servers the backend has installed and the servers Fluxer lists for the bot, with the installed ones that
    // Fluxer no longer lists
    const survey = (client: Client) =>
        Effect.gen(function* () {
            const installed = yield* installations!.list
            const { guildIds, complete } = yield* listGuilds(client)
            const present = new Set(guildIds),
                last = guildIds.at(-1)
            const stale = [...installed].filter(
                (serverId) =>
                    !present.has(serverId) && (complete || (last !== undefined && BigInt(serverId) < BigInt(last))),
            )
            return { installed, guildIds, stale }
        })
    const reconcile = (client: Client, rootScope: Scope.Scope) =>
        Effect.gen(function* () {
            if (!installations) return 0
            const { installed, guildIds, stale } = yield* survey(client)
            // Current servers register before the gateway connects, so their events are held for their runtimes instead of being dropped
            // A server added while the bot was offline is registered below, and its events wait for that to be decided
            const current = guildIds.map((serverId) => {
                const missing = !installed.has(serverId)
                return { entry: register(serverId), missing, pending: missing ? mark(serverId, "join", 0) : undefined }
            })
            yield* Effect.gen(function* () {
                for (const serverId of stale)
                    yield* queue.withPermit(
                        Effect.suspend(() => (entries.has(serverId) ? Effect.void : remove(serverId))),
                    )
                // Bounded concurrency staggers runtime setup, so a large bot does not start every server against the backend at once
                yield* Effect.forEach(
                    current,
                    ({ entry, missing, pending }) =>
                        (missing
                            ? queue.withPermit(registerWithBackend(entry)).pipe(
                                  Effect.ensuring(
                                      Effect.sync(() => {
                                          if (pending) decide(entry.runtime.config.serverId, pending)
                                      }),
                                  ),
                              )
                            : Effect.succeed(true)
                        ).pipe(
                            Effect.flatMap((registered) => (registered ? start(entry) : Effect.void)),
                            Effect.catchCause((cause) =>
                                Cause.hasInterrupts(cause)
                                    ? Effect.failCause(cause)
                                    : warnFailure(`Server ${entry.runtime.config.serverId} could not start`, cause),
                            ),
                        ),
                    { concurrency: RUNTIME_START_CONCURRENCY, discard: true },
                )
            }).pipe(Effect.forkIn(rootScope))
            return guildIds.length
        }).pipe(
            Effect.mapError(
                () =>
                    new ServerScopeError({
                        message:
                            "Server registrations could not be read from the backend or Fluxer. Check both and restart",
                    }),
            ),
        )
    // The partitionReady hook. A starting server's events wait in the SDK's queue until its runtime has started or been
    // retired, and a key that is no server runtime, such as a DM channel or a retired server, is ready at once so the
    // router ignores its events. A server whose join was received holds its events until its registration is decided,
    // even before the queue reaches it, then until its runtime has started
    const ready = (serverId: string): Effect.Effect<void> =>
        Effect.suspend(() => {
            const joins = waiting(serverId, "join")
            if (joins.length > 0) return decisions(joins).pipe(Effect.andThen(() => ready(serverId)))
            const entry = entries.get(serverId)
            return entry ? Deferred.await(entry.ready) : Effect.void
        })
    // Counts a received change and starts its work in the registry's lifetime instead of in an SDK handler, so a busy
    // handler slot or a full event queue can neither delay nor lose it. Nothing is received before start sets the
    // lifetime, because the gateway connects after the setup
    const launch = (
        serverId: string,
        kind: PendingChange["kind"],
        receipt: number,
        work: (change: PendingChange) => Effect.Effect<unknown, unknown>,
    ) => {
        if (!lifetime) return
        Effect.runForkWith(lifetime.context)(
            work(mark(serverId, kind, receipt)).pipe(
                Effect.catchCause((cause) =>
                    Cause.hasInterrupts(cause)
                        ? Effect.failCause(cause)
                        : warnFailure(`Server ${serverId} ${kind} could not be applied`, cause),
                ),
                Effect.forkIn(lifetime.scope),
            ),
        )
    }
    // A server the bot is not serving yet is registered with the backend before its runtime starts
    const join = (serverId: string) => (change: PendingChange) =>
        apply(
            serverId,
            change,
            Effect.suspend(() => {
                if (entries.has(serverId)) return Effect.succeed(undefined)
                const entry = register(serverId, change.since)
                return registerWithBackend(entry).pipe(Effect.map((registered) => (registered ? entry : undefined)))
            }),
        ).pipe(Effect.flatMap((entry) => (entry ? start(entry) : Effect.void)))
    // A server removed while a shard was disconnected sends no guildDelete when the shard returns with a new session,
    // so each new session checks the installed servers against Fluxer's list once. Each missing server is removed as of
    // the receipt at which the check began, unless a guildCreate of it was received after that, which the list may not
    // show yet. The check is numbered half a step after the last event received before it, so no event shares its number
    // and every comparison counts the events received before it as earlier and those received later as later
    const sweep = (client: Client) =>
        Effect.gen(function* () {
            if (!installations) return
            const started = client.lastReceipt + 0.5
            const { stale } = yield* survey(client)
            for (const serverId of stale)
                launch(serverId, "leave", started, (change) =>
                    apply(
                        serverId,
                        change,
                        Effect.suspend(() => ((created.get(serverId) ?? 0) > started ? Effect.void : remove(serverId))),
                    ),
                )
        }).pipe(
            Effect.catchCause((cause) =>
                Cause.hasInterrupts(cause)
                    ? Effect.failCause(cause)
                    : warnFailure(
                          "Removed servers could not be checked after a new session. The next startup records them",
                          cause,
                      ),
            ),
        )
    // A resume keeps a shard's session epoch and replays what it missed, so only a changed epoch starts a check. The
    // first connection is the startup's. States that arrive during a check keep only the newest, so checks never
    // overlap and a session that began meanwhile gets the next one
    const watchSessions = (client: Client) =>
        Effect.suspend(() => {
            const epochs = new Map<number, number>()
            return client.observeState().pipe(
                Stream.filter((state) => state === "Connected"),
                Stream.runForEach(() =>
                    Effect.suspend(() => {
                        const renewed =
                            epochs.size > 0 &&
                            client.shards.some((shard) => epochs.get(shard.shardId) !== shard.sessionEpoch)
                        for (const shard of client.shards) epochs.set(shard.shardId, shard.sessionEpoch)
                        return renewed ? sweep(client) : Effect.void
                    }),
                ),
            )
        })
    return {
        has: (serverId: string) => entries.has(serverId),
        // The server's runtime, unless it was registered after the receipt number, which is how an event is bound to
        // the runtime lifetime it was received under
        get: (serverId: string, receipt = Number.POSITIVE_INFINITY) => {
            const entry = entries.get(serverId)
            return entry && receipt >= entry.since ? entry : undefined
        },
        ready,
        // Ends at once unless a join of this server was received and is not yet decided
        joined: (serverId: string) => Effect.suspend(() => decisions(waiting(serverId, "join"))),
        // The same for the joins received before a receipt number, which is how an event that the SDK did not hold
        // waits
        joinedBefore: (serverId: string, receipt: number) =>
            Effect.suspend(() => decisions(waiting(serverId, "join", receipt))),
        // Called when guildCreate arrives in single mode. Records the join once per process and posts the install note only on first install
        welcomeSingle: (serverId: string) =>
            Effect.gen(function* () {
                if (
                    scope.mode !== "single" ||
                    !installationJoin ||
                    serverId !== scope.serverIds[0] ||
                    singleJoinState !== "idle" ||
                    !lifetime
                )
                    return
                const entry = entries.get(serverId)
                if (!entry || !entry.scope || !entry.runtime.active()) return
                singleJoinState = "pending"
                const welcome = yield* installationJoin.join(serverId).pipe(
                    Effect.onInterrupt(() =>
                        Effect.sync(() => {
                            if (singleJoinState === "pending") singleJoinState = "idle"
                        }),
                    ),
                    Effect.catch((error) =>
                        Effect.sync(() => {
                            if (singleJoinState === "pending") singleJoinState = "idle"
                        }).pipe(
                            Effect.andThen(
                                warnFailure(`Server ${serverId} install note check could not be completed`, error),
                            ),
                            Effect.as(undefined),
                        ),
                    ),
                )
                if (welcome === undefined) return
                singleJoinState = "done"
                if (welcome) yield* postWelcomeNote(entry)
            }),
        // Called when a server's join is received, which is when its events start to arrive. A server with no runtime
        // yet is counted, and so is one announced again while a change of it is pending, because the first
        // registration can fail and the second must then decide, and a removal ahead of it must run first. A join of a
        // server that is served and has no pending change is a repeat and changes nothing
        joining: (event: { readonly id: string }) => {
            const serverId = event.id
            if (!validServerId(serverId)) return
            const receipt = received()
            created.set(serverId, receipt)
            if (changes.has(serverId) || !entries.has(serverId)) launch(serverId, "join", receipt, join(serverId))
        },
        // Called when a server's permanent removal is received, so the joins received after it run after it
        leaving: (event: { readonly id: string }) => {
            if (validServerId(event.id))
                launch(event.id, "leave", received(), (change) => apply(event.id, change, remove(event.id)))
        },
        start: (client: Client, rootScope: Scope.Scope) =>
            Effect.gen(function* () {
                lifetime = { client, scope: rootScope, context: yield* Effect.context<never>() }
                // A change that was cut short, because the bot stopped, must not leave its server's events or later
                // changes waiting
                yield* Scope.addFinalizer(
                    rootScope,
                    Effect.sync(() => {
                        for (const pending of changes.values())
                            for (const change of pending) Deferred.doneUnsafe(change.decided, Effect.void)
                        changes.clear()
                    }),
                )
                // Answers how many servers the bot serves at startup
                if (scope.mode === "single") {
                    const serverId = scope.serverIds[0]!
                    yield* checkMembership(client, serverId, root.backend !== undefined).pipe(
                        Effect.forkIn(rootScope, { startImmediately: true }),
                    )
                    yield* start(register(serverId))
                    return 1
                }
                // The shared presence shows only the configured status, so no single server's state changes it
                yield* applyDefconPresence(client, root, undefined)
                const servers = yield* reconcile(client, rootScope)
                yield* watchSessions(client).pipe(Effect.forkIn(rootScope, { startImmediately: true }))
                return servers
            }),
        // Retiring removes a runtime from the registry before its scope closes, so the dispatcher never wakes a retired runtime
        wake: (serverId: string, kind: ServiceWorkKind, passes?: readonly ServiceDashboardWork[]) => {
            const entry = entries.get(serverId)
            if (!entry?.runtime.active()) return Effect.void
            if (Deferred.isDoneUnsafe(entry.ready) || !lifetime) return entry.options.wake(kind, passes)
            // A starting server has not made its workers yet, so its wake waits for setup without holding the dispatcher
            return Deferred.await(entry.ready).pipe(
                Effect.andThen(
                    Effect.suspend(() => (entry.runtime.active() ? entry.options.wake(kind, passes) : Effect.void)),
                ),
                Effect.forkIn(lifetime.scope),
                Effect.asVoid,
            )
        },
    }
}

function createScopedBotOptions(config: BotConfig, stores: BotStores, paused: () => boolean) {
    // Optional per-message work stops while the bill guard pauses it, and autoresponder checks have a per-server limit
    const optional = createOptionalWork(paused)
    const store = stores.afk && rememberAfk(stores.afk, optional)
    const tracked = stores.moderation && trackModerationHints(stores.moderation),
        moderation = tracked?.store,
        moderationHints = tracked?.hints
    const autoTriggers = createTriggerMemory()
    const answersWord = createWordAnswers(config.serverId)
    const {
        responses,
        publishing,
        greetings,
        tickets,
        leveling: levels,
        events,
        schedules,
        milestones,
        suggestions,
        cleanup,
        metadata,
        backup: backups,
        general,
        voice,
        setup,
    } = stores
    const voiceRooms = voice
        ? createVoiceRuntime(voice, config.serverId, config.websiteUrl, config.scope?.mode === "multi")
        : undefined
    const staffReport = stores.verificationDesk
        ? createStaffReport(stores.verificationDesk, config.serverId)
        : undefined
    /** Beside its log, a change of a role or of the server may make someone an administrator or the owner */
    const staffChanged = (serverId: string, client: Client) =>
        staffReport && serverId === config.serverId ? staffReport.report(client) : Effect.void
    const pickerWatch = stores.rolePicker ? createRolePickerWatch(stores.rolePicker, config.serverId) : undefined
    const stickyMessages = stores.sticky
        ? createStickyRuntime(stores.sticky, config.serverId, optional("sticky"))
        : undefined
    const reports = stores.reports ? createReportRuntime(stores.reports, moderation, config) : undefined
    const linkPreviews = stores.links ? createLinkPreviewRuntime(stores.links, config.serverId) : undefined
    const helpDesk = stores.helpDesk
        ? createHelpDeskRuntime(stores.helpDesk, config.serverId, optional("helpdesk"))
        : undefined
    const ticketPanels = tickets ? createTicketPanelIndex(tickets, config.serverId) : undefined
    const verification =
        stores.verification ??
        (config.backend && config.websiteUrl ? createVerificationStore(config.backend) : undefined)
    const readPrefix = createPrefixReader(general, config.serverId)
    let metadataWorker: Effect.Success<ReturnType<typeof startMetadataLogsWorker>> | undefined
    let analyticsWorker: Effect.Success<ReturnType<typeof startAnalyticsWorker>> | undefined
    const webhookNames = createWebhookNames()
    const counters = stores.counters ? createCounterRuntime(stores.counters, config.serverId) : undefined
    const boards = stores.boards
        ? createBoardRuntime(stores.boards, publishing, config.serverId, optional("boards"))
        : undefined
    const admitMetadata = metadata
        ? createMetadataGatewayAdmission(
              metadata,
              config.serverId,
              () => metadataWorker?.notify() ?? Effect.void,
              { posts: optional("webhook-posts"), edits: optional("webhook-edits") },
              webhookNames,
          )
        : undefined
    // Security alerts check in-memory settings on each event and reach staff through metadata logs
    const securityAlerts =
        stores.alerts && metadata
            ? createSecurityAlerts(
                  stores.alerts,
                  metadata,
                  config.serverId,
                  () => metadataWorker?.notify() ?? Effect.void,
                  webhookNames,
              )
            : undefined
    // Anti-nuke counts audit entries in memory, and reaches staff through metadata logs, its incidents and the dashboard
    const antiNuke = stores.antiNuke
        ? createAntiNuke(stores.antiNuke, config.serverId, () => metadataWorker?.notify() ?? Effect.void)
        : undefined
    // Bot-only rights and jail read their settings once when the server starts, so ordinary events cost no backend call
    const rights = stores.rights
        ? createRights(stores.rights, config.serverId, () => metadataWorker?.notify() ?? Effect.void)
        : undefined
    const jail = stores.jail
        ? createJail(stores.jail, stores.moderation, config, () => metadataWorker?.notify() ?? Effect.void)
        : undefined
    let cleanupWorker: Effect.Success<ReturnType<typeof startCleanupWorker>> | undefined
    // A staff reaction on a report card. It runs after the panels, so their reactions never ask for the report channel
    const reportReaction = (event: Parameters<ReportRuntime["reaction"]>[0], userId: string) =>
        reports
            ? contained(reports.reaction(event, userId), "A report card's reaction could not be applied")
            : Effect.void
    let suggestionWorker: Effect.Success<ReturnType<typeof startSuggestionsWorker>> | undefined
    // A 👍 or 👎 votes on a suggestion card. A card is no role panel, so the vote runs after the role path, and a failed vote never fails the event
    const suggestionReaction = (
        event: Parameters<typeof handleSuggestionReaction>[3],
        client: Client,
        added: boolean,
    ) =>
        suggestions
            ? contained(
                  handleSuggestionReaction(suggestions, config.serverId, client, event, added),
                  "A suggestion reaction could not be counted",
              )
            : Effect.void
    // NeonFlux's own reactions, such as the ones it adds to the panels and cards it posts, are no member's request, so they
    // read and change nothing. Events arrive once the bot has connected, so its own account is known without a read
    const unlessOwnReaction = <E, R>(client: Client, userId: string, work: Effect.Effect<void, E, R>) =>
        client.users.getSelf().pipe(Effect.flatMap((self) => (self?.id === userId ? Effect.void : work)))
    const suggestionReactionsCleared = (
        event: Parameters<typeof handleSuggestionReactionsCleared>[3],
        client: Client,
    ) =>
        suggestions
            ? contained(
                  handleSuggestionReactionsCleared(suggestions, config.serverId, client, event),
                  "Cleared suggestion card reactions could not be counted",
              )
            : Effect.void
    // Someone cleared the emojis of a card, so members would have none to press. Only cards in memory are looked at, and suggestion cards
    // get theirs back where their votes are counted
    const restoreCardReactions = (
        event: MessageReference & { guildId?: string },
        client: Client,
        emoji?: ReactionEmoji,
    ) =>
        event.guildId !== undefined && event.guildId !== config.serverId
            ? Effect.void
            : contained(
                  Effect.andThen(
                      restoreEventReactions(client, config.serverId, event, emoji),
                      !emoji || reactions.matches(emoji, lfgJoinEmoji)
                          ? restoreLfgReaction(client, config.serverId, event)
                          : Effect.void,
                  ),
                  "The emojis of a card could not be put back",
              )
    // The same for the emojis that open a ticket and enter a giveaway
    const restoreEntryReactions = (
        event: MessageReference & { guildId?: string },
        client: Client,
        emoji?: ReactionEmoji,
    ) =>
        Effect.suspend(() => {
            if (event.guildId !== undefined && event.guildId !== config.serverId) return Effect.void
            const panel =
                    ticketPanels && (!emoji || reactions.matches(emoji, TICKET_PANEL_EMOJI))
                        ? restoreTicketPanelReaction(ticketPanels, client, event)
                        : Effect.void,
                giveaway =
                    giveawayWorker && (!emoji || reactions.matches(emoji, GIVEAWAY_EMOJI))
                        ? giveawayWorker.restoreReaction(event)
                        : Effect.void
            return contained(panel, "The emoji of a ticket panel could not be put back").pipe(
                Effect.andThen(contained(giveaway, "The emoji of a giveaway could not be put back")),
            )
        })
    let giveawayWorker: Effect.Success<ReturnType<typeof startGiveawayWorker>> | undefined
    let milestoneWorker: Effect.Success<ReturnType<typeof startMilestonesWorker>> | undefined
    let scheduleWorker: Effect.Success<ReturnType<typeof startSchedulesWorker>> | undefined
    let eventWorker: Effect.Success<ReturnType<typeof startEventsWorker>> | undefined
    const lfgReaction = (event: Parameters<typeof handleLfgCardReaction>[4], client: Client, added: boolean) =>
        stores.lfg && voiceRooms
            ? contained(
                  handleLfgCardReaction(stores.lfg, voiceRooms, config.serverId, client, event, added),
                  "A looking for group reaction could not be applied",
              )
            : Effect.void
    const eventReaction = (event: Parameters<typeof handleEventCardReaction>[3], client: Client, added: boolean) =>
        events
            ? contained(
                  handleEventCardReaction(events, config.serverId, client, event, added, eventWorker),
                  "An event reaction RSVP could not be recorded",
              )
            : Effect.void
    // Reactions on event and group cards, ticket and role panels and the rules message that changed while the bot was not connected. Fluxer sends a voice
    // list with each new session, and a resumed one replays what it missed, so a session not seen before is when to look
    let missedReactions: SignalledWorker | undefined, reactionSession: number | undefined
    const followMissedReactions = (client: Client) =>
        Effect.gen(function* () {
            const { lfg } = stores
            if (tickets && ticketPanels)
                yield* contained(
                    followMissedTicketReactions(tickets, ticketPanels, config, client),
                    "Missed ticket reactions could not be followed",
                )
            if (events)
                yield* contained(
                    followMissedEventReactions(events, config.serverId, client, eventWorker),
                    "Missed event reactions could not be followed",
                )
            if (lfg && voiceRooms)
                yield* contained(
                    followMissedLfgReactions(lfg, voiceRooms, config.serverId, client),
                    "Missed looking for group reactions could not be followed",
                )
            if (suggestions && !paused())
                yield* contained(
                    followMissedSuggestionPosts(
                        suggestions,
                        config.serverId,
                        client,
                        readSuggestionCards(suggestions, client, config.serverId).pipe(
                            Effect.map((cards) => new Set([...cards.values()].map((card) => card.cardChannelId))),
                        ),
                        { worker: suggestionWorker },
                    ),
                    "Forum posts made while NeonFlux was away could not be read",
                )
            if (roles) {
                const store = roles
                yield* contained(
                    followMissedRoleReactions(store, config.serverId, client, (target, userId, panel) =>
                        liveRoleReaction(
                            store,
                            config.serverId,
                            client,
                            target,
                            userId,
                            syncPanel(client),
                            panel.kind === "verification" ? rulesReaction(client, target, userId) : undefined,
                            true,
                        ),
                    ),
                    "Missed role and rules reactions could not be followed",
                )
            }
        })
    // A reaction on the rules message sends the member their link, and what kept it from them is said under the message
    const rulesReaction = (client: Client, target: RoleReactionTarget, userId: string) =>
        verification && roles
            ? answerVerificationLink(verification, roles, config, client, userId, target).pipe(
                  Effect.map((link) => link && verificationReactionNote(config.serverId, link)),
              )
            : undefined
    let levelCredits: Effect.Success<ReturnType<typeof startLevelCreditWorker>> | undefined
    let levelRewards: Effect.Success<ReturnType<typeof startLevelRoleWorker>> | undefined
    let voiceXp: Effect.Success<ReturnType<typeof startVoiceXp>> | undefined
    let levelPresence: Effect.Success<ReturnType<typeof startLevelPresence>> | undefined
    let greetingWorker: Effect.Success<ReturnType<typeof startGreetingsWorker>> | undefined
    const roleBackend = stores.roles
    // A member event wakes greeting discovery only when its observation recorded a change, so one that changed nothing costs no discovery
    const wake = (userId?: string) => greetingWorker?.notify(userId) ?? Effect.void
    // Member events cost no greeting call while none is on, and role work only wakes greetings that wait until the rules are accepted
    const greetingGate = greetings ? createGreetingGate(greetings, config.serverId) : undefined
    const wakeVerified = (userId?: string) =>
        greetingGate
            ? Effect.flatMap(greetingGate.verified, (waits) => (waits ? wake(userId) : Effect.void))
            : Effect.void
    // Panel reads and changes keep the panel index current, and role changes wake greetings
    const panelIndex = createPanelIndex()
    // Whether the last policy or member answer had autorole or rules verification on. Only an answer sets it, so a stale value costs reads, never a skipped join
    let joinWork = false
    // Whether the server may hold temporary role grants. A rejoin answer that finds none sets it false, and a new grant from chat or the
    // website sets it true, so joins cost no temporary role read while the server has no grant
    let temporaryHeld = true
    const temporaryBackend = stores.temporaryRoles
    const temporaryRoles: TemporaryRoleStore | undefined = temporaryBackend
        ? {
              manage: (input) =>
                  temporaryBackend.manage(input).pipe(
                      Effect.tap((result) =>
                          Effect.sync(() => {
                              if (result.type === "grant") temporaryHeld = true
                          }),
                      ),
                  ),
              query: (input) => temporaryBackend.query(input),
              work: (input) => temporaryBackend.work(input),
          }
        : undefined
    const learnJoin = (settings: RolesSettings) =>
        Effect.sync(() => {
            joinWork = settings.autoroleEnabled || settings.verificationEnabled
            unverified?.learn(settings)
        })
    const roles: RolesStore | undefined = roleBackend
        ? {
              manage: (input) =>
                  panelIndex
                      .change(roleBackend.manage(input))
                      .pipe(
                          Effect.tap((result) =>
                              !result.duplicate && result.type === "settings"
                                  ? learnJoin(result.settings)
                                  : Effect.void,
                          ),
                      ),
              query: (input) => roleBackend.query(input),
              memberQuery: (input) =>
                  panelIndex
                      .learn(roleBackend.memberQuery(input))
                      .pipe(Effect.tap((result) => learnJoin(result.settings))),
              policy: (input) => roleBackend.policy(input).pipe(Effect.tap((result) => learnJoin(result.settings))),
              reactionJobs: (input) => roleBackend.reactionJobs(input),
              dispatch: (input) => roleBackend.dispatch(input),
              observe: (input) => roleBackend.observe(input),
              waits: (input) => roleBackend.waits(input),
              evaluate: (input) =>
                  roleBackend.evaluate(input).pipe(Effect.tap(() => wakeVerified(input.context.userId))),
              outcome: (input) =>
                  roleBackend
                      .outcome(input)
                      .pipe(Effect.tap((value) => (value.recorded ? wakeVerified() : Effect.void))),
              reconcile: (input) =>
                  roleBackend
                      .reconcile(input)
                      .pipe(
                          Effect.tap((value) =>
                              value.recorded ? wakeVerified(input.observation.userId) : Effect.void,
                          ),
                      ),
          }
        : undefined
    // Members who join while the server kicks whoever does not verify in time
    const unverified = verification && roles ? createVerificationWaits(verification, roles, config) : undefined
    // The newcomer checklist follows member role changes from memory and adds its completion role through the role store
    const onboarding = stores.onboarding
        ? createOnboardingRuntime(stores.onboarding, roles, config.serverId)
        : undefined
    const publishPanel =
        (publisher: DashboardPanelPublisher): DashboardPanelPublisher =>
        (job) =>
            panelIndex.change(publisher(job))
    let roleWorker: Effect.Success<ReturnType<typeof startRoleReactionWorker>> | undefined
    // A panel the website changed reports the reactions the bot cleared with a reaction check
    const syncPanel =
        (client: Client): DashboardPanelSync =>
        (panel) =>
            syncPanelReactions(client, panel).pipe(
                Effect.flatMap(({ cleared }) =>
                    cleared.length && panel.published && roleWorker
                        ? roleWorker.enqueue(panel.published.messageId, cleared, panel.published.clearGeneration, true)
                        : Effect.void,
                ),
            )
    let backupScope: Scope.Scope | undefined
    const holdJoin = createJoinHold()
    // When the names of banned members were read from Fluxer lately
    const banNameReads: number[] = []
    // A channel change after a structure editor read tells open editors that their read is out of date
    const structureChanged = stores.structure?.serverChanged(config.serverId) ?? Effect.void
    // Each started worker's wake, for the process's work dispatcher
    const wakers: Partial<Record<ServiceWorkKind, (passes?: readonly ServiceDashboardWork[]) => Effect.Effect<void>>> =
        {}
    const unprivilegedActor = (userId: string): ModerationActor => ({
        originServerId: config.serverId,
        userId,
        roleIds: [],
        isOwner: false,
        isAdministrator: false,
        nativePermissionAuthorized: false,
    })
    // A recovery call that fails is skipped with a warning, so it never keeps the server's features from starting, since nothing starts
    // them again
    const skippable = <A, E, R>(step: Effect.Effect<A, E, R>, warning: string) =>
        step.pipe(
            Effect.catchCause((cause) =>
                Cause.hasInterrupts(cause)
                    ? Effect.failCause(cause)
                    : warnFailure(warning, cause).pipe(Effect.as(undefined)),
            ),
        )
    const options = {
        setup: (client) =>
            Effect.gen(function* () {
                backupScope = yield* Effect.scope
                // Role work beside the event handlers, such as a join's autoroles, belongs to this server's runtime
                yield* ownRoleWork(client, config.serverId)
                // A retired runtime leaves no per-server memory behind
                yield* Effect.addFinalizer(() => Effect.sync(() => forgetPrefix(config.serverId)))
                yield* Effect.addFinalizer(() => Effect.sync(() => forgetBackupLock(client, config.serverId)))
                // Voice rooms start first and never fail setup, so another feature's startup failure cannot strand recorded rooms
                if (voiceRooms) yield* voiceRooms.start(client)
                if (stickyMessages) yield* stickyMessages.start(client)
                if (pickerWatch) yield* pickerWatch.start
                if (linkPreviews) yield* linkPreviews.start(client)
                if (reports) yield* reports.start(client)
                if (securityAlerts) yield* securityAlerts.start()
                if (rights) yield* rights.start()
                if (antiNuke) yield* antiNuke.start()
                if (stores.lockdown)
                    wakers.lockdown = (yield* startLockdownWorker(
                        stores.lockdown,
                        config.serverId,
                        client,
                        () => metadataWorker?.notify() ?? Effect.void,
                    )).notify
                if (helpDesk && stores.helpDesk) {
                    yield* helpDesk.start(client)
                    wakers.helpdesk = (yield* startHelpDeskWorker(stores.helpDesk, config.serverId, client)).notify
                }
                if (tickets) wakers.tickets = (yield* startTicketWorker(tickets, config.serverId, client)).notify
                if (ticketPanels) {
                    ticketPanelIndexes.set(config.serverId, ticketPanels)
                    yield* Effect.addFinalizer(() =>
                        Effect.sync(() => {
                            if (ticketPanelIndexes.get(config.serverId) === ticketPanels)
                                ticketPanelIndexes.delete(config.serverId)
                        }),
                    )
                }
                if (onboarding) yield* registerOnboardingRuntime(config.serverId, onboarding)
                if (moderation) yield* initializeModeration(moderation, config, client)
                else yield* applyDefconPresence(client, config, 3)
                // After moderation marked interrupted actions uncertain, so it loads what that left
                if (jail) wakers.jail = (yield* jail.start(client)).notify
                if (publishing)
                    yield* skippable(
                        publishing.observe({ serverId: config.serverId, mode: "restart" }),
                        "Publishing recovery could not run at startup. The backend ages open attempts on its own",
                    )
                if (config.backend)
                    wakers.dashboard = (yield* startDashboardRolesWorker(
                        config,
                        client,
                        publishing
                            ? publishPanel(createDashboardPanelPublisher(config, client, publishing, syncPanel(client)))
                            : undefined,
                        publishing,
                        stores.rolePicker && roles
                            ? processRolePickerPass(stores.rolePicker, roles, config.serverId, client, pickerWatch)
                            : undefined,
                        setup ? processSetupCheckPass(setup, config.serverId, client) : undefined,
                        stores.privateData
                            ? processPrivateAccessPass(
                                  stores.privateData,
                                  config.serverId,
                                  client,
                                  moderation,
                                  config.scope?.mode === "multi",
                              )
                            : undefined,
                        backups ? processBackupJobPass(backups, config, client, syncPanel(client)) : undefined,
                        stores.showcases && publishing
                            ? processShowcasePass(stores.showcases, publishing, config.serverId, client)
                            : undefined,
                        stores.profiles ? processProfilePass(stores.profiles, config.serverId, client) : undefined,
                        stores.structure ? processStructurePass(stores.structure, config.serverId, client) : undefined,
                        syncPanel(client),
                        processRuntimeReloadPass(config, client),
                        voice && voiceRooms
                            ? processVoiceMemberPass(voice, voiceRooms, config.serverId, client)
                            : undefined,
                        stores.mcp ? processDashboardMcpPass(stores.mcp, config.serverId, client) : undefined,
                        stores.catalog
                            ? processDashboardCatalogPass(stores.catalog, config.serverId, client)
                            : undefined,
                        stores.memberSearch
                            ? processMemberSearchPass(stores.memberSearch, config.serverId, client)
                            : undefined,
                        stores.verificationDesk && verification && roles
                            ? processVerificationDeskPass(
                                  stores.verificationDesk,
                                  verification,
                                  roles,
                                  config,
                                  client,
                                  staffReport,
                              )
                            : undefined,
                    )).notify
                // The server is ready without it, so commands do not wait
                if (staffReport) yield* Effect.forkIn(staffReport.report(client), yield* Effect.scope)
                if (roles) {
                    yield* skippable(
                        roles.observe({ serverId: config.serverId, mode: "restart" }),
                        "Role recovery could not run at startup. The backend ages open attempts on its own",
                    )
                    roleWorker = yield* startRoleReactionWorker(roles, config.serverId, client)
                    if (verification)
                        wakers.verification = (yield* startVerificationWorker(
                            verification,
                            roles,
                            config,
                            client,
                        )).notify
                    if (unverified) wakers.unverified = (yield* unverified.start(client)).notify
                }
                if (greetings) greetingWorker = yield* startGreetingsWorker(greetings, config.serverId, client)
                if (greetingGate) {
                    const { forget } = greetingGate
                    greetingRechecks.set(config.serverId, forget)
                    yield* Effect.addFinalizer(() =>
                        Effect.sync(() => {
                            if (greetingRechecks.get(config.serverId) === forget)
                                greetingRechecks.delete(config.serverId)
                        }),
                    )
                }
                if (events && publishing)
                    wakers.events = (eventWorker = yield* startEventsWorker(
                        events,
                        publishing,
                        config.serverId,
                        client,
                    )).notify
                if (schedules && publishing)
                    wakers.schedules = (scheduleWorker = yield* startSchedulesWorker(
                        schedules,
                        publishing,
                        config.serverId,
                        client,
                    )).notify
                if (milestones && publishing)
                    wakers.milestones = (milestoneWorker = yield* startMilestonesWorker(
                        milestones,
                        publishing,
                        config.serverId,
                        client,
                    )).notify
                if (suggestions && publishing)
                    wakers.suggestions = (suggestionWorker = yield* startSuggestionsWorker(
                        suggestions,
                        publishing,
                        config.serverId,
                        client,
                    )).wake
                if (cleanup)
                    wakers.cleanup = (cleanupWorker = yield* startCleanupWorker(
                        cleanup,
                        config.serverId,
                        client,
                    )).notify
                if (metadata)
                    wakers.metadata = (metadataWorker = yield* startMetadataLogsWorker(
                        metadata,
                        config.serverId,
                        client,
                    )).notify
                yield* Effect.addFinalizer(() => Effect.sync(() => forgetServerSecurityMemory(config.serverId)))
                if (moderationHints) {
                    const recheck = moderationHints.recheck
                    moderationRechecks.set(config.serverId, recheck)
                    yield* Effect.addFinalizer(() =>
                        Effect.sync(() => {
                            if (moderationRechecks.get(config.serverId) === recheck)
                                moderationRechecks.delete(config.serverId)
                        }),
                    )
                }
                responsesRechecks.set(config.serverId, autoTriggers.forget)
                yield* Effect.addFinalizer(() =>
                    Effect.sync(() => {
                        if (responsesRechecks.get(config.serverId) === autoTriggers.forget)
                            responsesRechecks.delete(config.serverId)
                    }),
                )
                if (admitMetadata) {
                    yield* admitMetadata.start(client)
                    const recheck = admitMetadata.recheck
                    metadataRechecks.set(config.serverId, recheck)
                    yield* Effect.addFinalizer(() =>
                        Effect.sync(() => {
                            if (metadataRechecks.get(config.serverId) === recheck)
                                metadataRechecks.delete(config.serverId)
                        }),
                    )
                }
                if (stores.analytics)
                    analyticsWorker = yield* startAnalyticsWorker(stores.analytics, config.serverId, client)
                if (levels) {
                    if (roles)
                        wakers.levels = (levelRewards = yield* startLevelRoleWorker(
                            levels,
                            roles,
                            config.serverId,
                            client,
                        )).notify
                    levelCredits = yield* startLevelCreditWorker(
                        levels,
                        config.serverId,
                        client,
                        Effect.suspend(() => levelRewards?.notify() ?? Effect.void),
                    )
                    levelPresence = yield* startLevelPresence(levels, config.serverId, levelCredits.wanted)
                    voiceXp = yield* startVoiceXp(
                        levels,
                        config.serverId,
                        client,
                        optional("levels"),
                        Effect.suspend(() => levelRewards?.notify() ?? Effect.void),
                    )
                }
                if (roles) wakers.autorole = (yield* startAutoroleWorker(roles, config.serverId, client)).notify
                if (temporaryRoles && roles) {
                    wakers.temproles = (yield* startTemporaryRoleWorker(
                        temporaryRoles,
                        roles,
                        config.serverId,
                        client,
                    )).notify
                    const recheck = () => {
                        temporaryHeld = true
                    }
                    temporaryRoleRechecks.set(config.serverId, recheck)
                    yield* Effect.addFinalizer(() =>
                        Effect.sync(() => {
                            if (temporaryRoleRechecks.get(config.serverId) === recheck)
                                temporaryRoleRechecks.delete(config.serverId)
                        }),
                    )
                }
                if (events || stores.lfg || tickets || roles || suggestions) {
                    missedReactions = yield* startSignalledWorker(followMissedReactions(client), Effect.void)
                    if (reactionSession !== undefined) yield* missedReactions.wake
                }
                if (stores.lfg) {
                    const lfg = stores.lfg
                    wakers.lfg = (yield* startLfgWorker(
                        lfg,
                        config.serverId,
                        client,
                        voiceRooms
                            ? (group) => openDueLfgGroup(lfg, voiceRooms, config.serverId, client, group)
                            : undefined,
                    )).notify
                }
                if (stores.youtube && publishing)
                    wakers.youtube = (yield* startYoutubeWorker(
                        stores.youtube,
                        publishing,
                        config.serverId,
                        client,
                    )).notify
                if (counters) yield* counters.start(client)
                if (boards) wakers.board = (yield* boards.start(client)).notify
                if (stores.reminders)
                    wakers.reminders = (yield* startReminderWorker(stores.reminders, config.serverId, client)).notify
                if (stores.giveaways && publishing)
                    wakers.giveaways = (giveawayWorker = yield* startGiveawayWorker(
                        stores.giveaways,
                        publishing,
                        config.serverId,
                        client,
                    )).notify
                if (stores.feed && publishing)
                    wakers.feed = (yield* startFeedWorker(stores.feed, publishing, config.serverId, client)).notify
                if (stores.twitch && publishing)
                    wakers.twitch = (yield* startTwitchWorker(
                        stores.twitch,
                        publishing,
                        config.serverId,
                        client,
                    )).notify
            }),
        events: {
            messageCreate: {
                handler: (context) =>
                    Effect.gen(function* () {
                        const { message, reply } = context
                        if (
                            message.author.isSystem ||
                            message.webhookId ||
                            (message.type !== MessageType.Default && message.type !== MessageType.Reply)
                        )
                            return
                        if (message.guildId === config.serverId && !message.author.isBot)
                            rememberMemberName(config.serverId, message.author.id, [
                                message.author.username,
                                message.author.displayName,
                                message.member?.nickname,
                            ])
                        // Analytics adds only an in-memory count to this serialized path
                        if (
                            analyticsWorker &&
                            message.guildId === config.serverId &&
                            !message.author.isBot &&
                            (yield* optional("analytics"))
                        )
                            yield* analyticsWorker.message(message.channelId)
                        // Sticky messages check an in-memory list here, and a repost runs beside this path
                        if (stickyMessages && message.guildId === config.serverId && !message.author.isBot)
                            yield* stickyMessages.message(message.channelId)
                        const content = message.content.trimStart()
                        // A mention of the bot followed by help answers like the help command, for members who do not know the prefix
                        const mention =
                            message.guildId === config.serverId
                                ? /^<@!?(\d+)>\s+help(?:\s+(\S+))?\s*$/i.exec(content)
                                : null
                        const helpMention =
                            !!mention &&
                            mention[1] ===
                                (yield* readAuthenticatedBotId(context.client).pipe(
                                    Effect.catch(() => Effect.succeed(undefined)),
                                ))
                        // A command in a DM about this server also refreshes the server's reply style
                        const here = message.guildId === config.serverId,
                            configured = (here ? PREFIX_START.test(content) || helpMention : content.startsWith("!"))
                                ? yield* readPrefix
                                : "!"
                        const prefix = here ? configured : "!"
                        // The fixed prefix remains available for recovery and private server selection
                        const invocationPrefix = content.startsWith(prefix)
                            ? prefix
                            : /^!prefix(?:\s|$)/i.test(content)
                              ? "!"
                              : undefined
                        const commandBody = invocationPrefix ? content.slice(invocationPrefix.length) : undefined
                        const quotable = commandBody === undefined ? undefined : straightQuotes(commandBody)
                        const quoted =
                            quotable !== undefined
                                ? commands.parseQuoted({ message, prefix: invocationPrefix!, source: quotable })
                                : undefined
                        const typedName = helpMention
                            ? "help"
                            : commandBody === undefined
                              ? undefined
                              : /^([a-z0-9][a-z0-9_-]*)(?:\s|$)/i.exec(commandBody)?.[1]?.toLowerCase()
                        // A word people know from other bots, such as !ban, unless the server's own custom command has that name
                        const word =
                            moderation &&
                            isModerationWord(typedName) &&
                            !(here && responses && serverOwnsWord(config.serverId, typedName))
                                ? typedName
                                : undefined
                        // These commands end in text that needs no quotes, so a quote that never closes there is an ordinary character
                        const reread =
                            (word || (typedName && FREE_TEXT_COMMANDS.has(typedName))) && quoted && "reason" in quoted
                                ? commands.parseQuoted(
                                      { message, prefix: invocationPrefix!, source: quotable! },
                                      { allowUnmatchedQuotes: true },
                                  )
                                : quoted
                        const typed = reread && !("reason" in reread) ? reread : undefined
                        // The quoted parser names a quote that never closes or a backslash with nothing to escape
                        const syntaxProblem =
                            quoted && "reason" in quoted ? `${quoted.reason}.` : "Check quoting and syntax."
                        const replied = here ? repliedMessage(message) : undefined
                        // !jail @member acts on a member like !mod jail, and every other !jail form sets jail up
                        const jailing = typedName === "jail" && !!typed && jailsMember(typed.args, replied)
                        const name = word ? wordFeature(word) : jailing ? "mod" : typedName
                        // The newer built-in commands give way to a custom command that had their name first. The prefix read named it, so
                        // this reads only memory
                        const builtIn =
                            here && responses && isYieldingCommand(name) && serverOwnsCommand(config.serverId, name)
                                ? undefined
                                : name
                        // `!<command> help all [next]` lists the forms a command's help leaves out. It parses and passes the gates as that command's help
                        const helpAll = typed && !helpMention ? helpAllRequest(builtIn, typed.args) : undefined
                        const command = helpAll ? { ...typed!, args: helpAll.helpArgs } : typed
                        // Parser usage text names the prefix this command was invoked with, and in a multi-server DM
                        // the server selector the help it points to needs
                        const usage = <T>(parsed: T): T =>
                            parsed &&
                            typeof parsed === "object" &&
                            "error" in parsed &&
                            typeof parsed.error === "string"
                                ? {
                                      ...parsed,
                                      error: ((text) =>
                                          message.guildId === undefined ? serverCommands(text, config) : text)(
                                          withPrefix(parsed.error, invocationPrefix!),
                                      ),
                                  }
                                : parsed
                        const quotingError = (hint: string) => {
                            const error = `${syntaxProblem} Use ${invocationPrefix}${hint}`
                            return { error: message.guildId === undefined ? serverCommands(error, config) : error }
                        }
                        if (name === "backup") {
                            // Backups run beside the serial message handler, so a long export never blocks other commands
                            const backup = handleBackupCommand(
                                backups,
                                config,
                                command
                                    ? parseBackupCommand(command.args)
                                    : { error: `${syntaxProblem} Use !backup help privately` },
                                context,
                            ).pipe(Effect.catchCause((cause) => warnFailure("Backup command stopped", cause)))
                            yield* backupScope
                                ? backup.pipe(Effect.forkIn(backupScope))
                                : backup.pipe(Effect.forkDetach)
                            return
                        }
                        if (name === "export") {
                            // An export reads many pages, so it also runs beside the serial message handler
                            const exporting = handleServerExportCommand(
                                stores.serverExport,
                                config,
                                command?.args ?? ["invalid quoting"],
                                context,
                            ).pipe(Effect.catchCause((cause) => warnFailure("Export command stopped", cause)))
                            yield* backupScope
                                ? exporting.pipe(Effect.forkIn(backupScope))
                                : exporting.pipe(Effect.forkDetach)
                            return
                        }
                        const safetyName = safetyNames.includes(name as SafetyName) ? (name as SafetyName) : undefined
                        const metadataInvocation = name === "logs" && command && isMetadataLogCommand(command.args)
                        const parsedMetadata = metadataInvocation
                            ? usage(parseMetadataLogCommand(command.args))
                            : undefined
                        const parsedSafety = safetyName
                            ? command
                                ? usage(
                                      word
                                          ? parseModerationWord(
                                                word,
                                                command.args,
                                                here ? message.channelId : undefined,
                                                replied,
                                            )
                                          : parseSafetyCommand(
                                                safetyName,
                                                jailing ? ["jail", ...command.args] : command.args,
                                                replied,
                                            ),
                                  )
                                : quotingError(word ? `${word} help` : `${safetyName} help for examples`)
                            : undefined
                        const parsedPublishing =
                            name === "publish"
                                ? command
                                    ? usage(parsePublishingCommand(command.args, commandBody))
                                    : quotingError("publish help for examples")
                                : undefined
                        const roleName = ["roles", "verify", "autorole"].includes(name ?? "")
                            ? (name as RoleCommandName)
                            : undefined
                        const parsedRoles = roleName
                            ? command
                                ? usage(parseRoleCommand(roleName, command.args, commandBody))
                                : quotingError(`${roleName} help for examples`)
                            : undefined
                        const parsedRolePicker =
                            name === "rolepicker"
                                ? command
                                    ? parseRolePickerCommand(command.args)
                                    : quotingError("rolepicker help")
                                : undefined
                        const parsedTemporaryRole =
                            name === "temprole"
                                ? command
                                    ? parseTemporaryRoleCommand(command.args)
                                    : quotingError("temprole help")
                                : undefined
                        const parsedOnboarding =
                            name === "onboarding"
                                ? command
                                    ? usage(parseOnboardingCommand(command.args))
                                    : quotingError("onboarding help")
                                : undefined
                        const parsedShowcase =
                            name === "showcase"
                                ? command
                                    ? usage(parseShowcaseCommand(command.args))
                                    : quotingError("showcase help")
                                : undefined
                        const parsedProfile =
                            name === "profile"
                                ? command
                                    ? usage(parseProfileCommand(command.args))
                                    : quotingError("profile help")
                                : undefined
                        const greetingName = name === "welcome" || name === "goodbye" ? name : undefined
                        const parsedGreeting = greetingName
                            ? command
                                ? usage(parseGreetingsCommand(greetingName, command.args, commandBody))
                                : quotingError(`${greetingName} help for examples`)
                            : undefined
                        const parsedTicket =
                            name === "ticket"
                                ? command
                                    ? usage(parseTicketCommand(command.args, commandBody))
                                    : quotingError("ticket help for examples")
                                : undefined
                        const parsedMilestone =
                            name === "milestone"
                                ? command
                                    ? parseMilestoneCommand(command.args)
                                    : { error: `${syntaxProblem} Use !milestone help in private` }
                                : undefined
                        const parsedSuggestion =
                            name === "suggest"
                                ? command
                                    ? usage(parseSuggestionCommand(command.args, commandBody))
                                    : quotingError("suggest help")
                                : undefined
                        const parsedCleanup =
                            name === "cleanup"
                                ? command
                                    ? usage(parseCleanupCommand(command.args))
                                    : quotingError("cleanup help")
                                : undefined
                        const parsedVoice =
                            name === "voice"
                                ? command
                                    ? usage(parseVoiceCommand(command.args))
                                    : quotingError("voice help")
                                : undefined
                        const parsedLfg =
                            name === "lfg"
                                ? command
                                    ? usage(parseLfgCommand(command.args))
                                    : quotingError("lfg help")
                                : undefined
                        // The words after !report are free text, so quotes and apostrophes in a reason need no pairs
                        const parsedReport =
                            builtIn === "report"
                                ? usage(
                                      parseReportCommand(
                                          commandBody!.slice("report".length),
                                          message.type === MessageType.Reply,
                                      ),
                                  )
                                : undefined
                        const parsedRemind =
                            name === "remind" ? usage(parseRemindCommand(command?.args, commandBody!)) : undefined
                        const parsedGiveaway =
                            name === "giveaway"
                                ? command
                                    ? usage(parseGiveawayCommand(command.args))
                                    : quotingError("giveaway help")
                                : undefined
                        const levelName =
                            name === "level" || name === "rank" || name === "leaderboard" ? name : undefined
                        const eventName = name === "event" ? name : undefined
                        const parsedEvent = eventName
                            ? command
                                ? usage(parseEventCommand(command.args))
                                : quotingError("event help for examples")
                            : undefined
                        const privateInvocation = message.guildId !== config.serverId
                        if (privateInvocation) {
                            if (message.guildId !== undefined) return
                            // Every other command sent in a DM gets one line that says where it works
                            if (!(
                                (metadataInvocation && metadata) ||
                                (name === "milestone" && milestones) ||
                                (name === "ticket" && tickets) ||
                                (parsedReport && reports) ||
                                (safetyName && moderation)
                            )) {
                                yield* reply({ content: serverOnlyReply(name, configured) })
                                return
                            }
                            const verified = yield* name === "milestone"
                                ? verifyMilestonePrivateAuthor(
                                      context.client,
                                      message.channelId,
                                      message.author.id,
                                  ).pipe(
                                      Effect.as(true),
                                      Effect.catch(() => Effect.succeed(false)),
                                  )
                                : name === "ticket" || metadataInvocation
                                  ? verifyTicketPrivateAuthor(
                                        context.client,
                                        message.channelId,
                                        message.author.id,
                                    ).pipe(
                                        Effect.as(true),
                                        Effect.catch(() => Effect.succeed(false)),
                                    )
                                  : verifyPrivateAuthor(context.client, message.channelId, message.author.id).pipe(
                                        Effect.as(true),
                                        Effect.catch(() => Effect.succeed(false)),
                                    )
                            if (!verified) return
                        }
                        let protectionUnknown = false
                        if (moderation && !metadataInvocation) {
                            const publishingCritical =
                                parsedPublishing &&
                                !("error" in parsedPublishing) &&
                                (parsedPublishing.type === "module" ||
                                    parsedPublishing.type === "reconcile" ||
                                    (parsedPublishing.type === "query" &&
                                        ["post-show", "post-list"].includes(parsedPublishing.operation.type)) ||
                                    (parsedPublishing.type === "schedule" &&
                                        scheduleCritical(parsedPublishing.command)))
                            const roleCritical =
                                parsedRoles &&
                                !("error" in parsedRoles) &&
                                (parsedRoles.type === "status" ||
                                    parsedRoles.type === "jobs" ||
                                    parsedRoles.type === "resume" ||
                                    (parsedRoles.type === "module" && !parsedRoles.enabled) ||
                                    parsedRoles.type === "member")
                            const rolePublic =
                                parsedRoles &&
                                !("error" in parsedRoles) &&
                                (parsedRoles.type === "verify" || parsedRoles.type === "choose")
                            const parsedLevel =
                                levelName === "level" && command ? parseLevelCommand(command.args) : undefined
                            const levelCritical =
                                parsedLevel &&
                                !("error" in parsedLevel) &&
                                (parsedLevel.type === "config" ||
                                    parsedLevel.type === "status" ||
                                    parsedLevel.type === "audit" ||
                                    parsedLevel.type === "reconcile" ||
                                    parsedLevel.type === "reset-member" ||
                                    parsedLevel.type === "reset-server" ||
                                    parsedLevel.type === "clear" ||
                                    (parsedLevel.type === "module" && !parsedLevel.enabled) ||
                                    parsedLevel.type === "correct")
                            // Independent feature handlers apply their own backend authorization and DEFCON policy.
                            // The moderation read still supplies presence and native message protection.
                            const gateClass =
                                metadataInvocation ||
                                name === "ticket" ||
                                name === "milestone" ||
                                name === "cleanup" ||
                                parsedReport ||
                                // These must stay reachable at DEFCON 1
                                name === "recovery" ||
                                name === "preset" ||
                                (name === "lockdown" &&
                                    command &&
                                    lockdownCritical(parseLockdownCommand(command.args))) ||
                                (name === "antinuke" &&
                                    command &&
                                    antiNukeCritical(parseAntiNukeCommand(command.args))) ||
                                (name === "jail" && command && jailCritical(parseJailCommand(command.args)))
                                    ? "critical"
                                    : safetyName
                                      ? safetyGateClass(safetyName, parsedSafety!)
                                      : publishingCritical ||
                                          roleCritical ||
                                          levelCritical ||
                                          (parsedGreeting && greetingsCritical(parsedGreeting)) ||
                                          (parsedEvent && eventCritical(parsedEvent)) ||
                                          (parsedSuggestion && suggestionCritical(parsedSuggestion)) ||
                                          (parsedRolePicker && rolePickerCritical(parsedRolePicker)) ||
                                          (parsedTemporaryRole && temporaryRoleCritical(parsedTemporaryRole)) ||
                                          (parsedOnboarding && onboardingCritical(parsedOnboarding)) ||
                                          (parsedRemind && remindCritical(parsedRemind)) ||
                                          (parsedGiveaway && giveawayCritical(parsedGiveaway))
                                        ? "critical"
                                        : greetingName ||
                                            (roleName && !rolePublic) ||
                                            parsedRolePicker ||
                                            parsedTemporaryRole ||
                                            (parsedOnboarding && !onboardingPublic(parsedOnboarding)) ||
                                            (parsedShowcase && !showcasePublic(parsedShowcase)) ||
                                            (parsedProfile && !profilePublic(parsedProfile)) ||
                                            name === "setup" ||
                                            name === "health" ||
                                            name === "stats" ||
                                            name === "prefix" ||
                                            name === "replies" ||
                                            name === "nickname" ||
                                            name === "commands" ||
                                            name === "sticky" ||
                                            builtIn === "previews" ||
                                            name === "youtube" ||
                                            name === "twitch" ||
                                            name === "feed" ||
                                            name === "counter" ||
                                            name === "board" ||
                                            name === "sidebar" ||
                                            name === "memberlist" ||
                                            name === "alerts" ||
                                            name === "lockdown" ||
                                            name === "antinuke" ||
                                            name === "jail" ||
                                            name === "invites" ||
                                            name === "helpdesk" ||
                                            name === "answer" ||
                                            name === "escalate" ||
                                            name === "custom" ||
                                            name === "auto" ||
                                            name === "publish" ||
                                            levelName === "level" ||
                                            (parsedEvent && !eventPublic(parsedEvent)) ||
                                            (parsedSuggestion &&
                                                !("error" in parsedSuggestion) &&
                                                !suggestionPublic(parsedSuggestion)) ||
                                            (parsedVoice && !voicePublic(parsedVoice)) ||
                                            (parsedLfg && lfgStaff(parsedLfg)) ||
                                            (parsedRemind && remindStaff(parsedRemind)) ||
                                            parsedGiveaway
                                          ? "staff"
                                          : "public"
                            // DEFCON 3 admits every command whoever sends it, so the author's authority is read before the gate only while the last
                            // answer reported a raised DEFCON, and after a refusal the hint did not expect
                            const privileged = !(
                                name === "ticket" ||
                                name === "milestone" ||
                                name === "cleanup" ||
                                parsedReport ||
                                gateClass === "public" ||
                                gateClass === "appeal"
                            )
                            let sender: ModerationActor | undefined
                            const authority = readSafetyAuthority(
                                context.client,
                                config.serverId,
                                message.author.id,
                            ).pipe(
                                Effect.map(moderationActor),
                                Effect.tap((actor) =>
                                    Effect.sync(() => {
                                        sender = actor
                                    }),
                                ),
                            )
                            const read = privileged && moderationHints!.defcon() !== 3
                            const admitted = yield* admitMemberMessage(
                                moderation,
                                moderationHints!,
                                config,
                                "create",
                                message,
                                context.client,
                                {
                                    actor: read ? yield* authority : unprivilegedActor(message.author.id),
                                    command: gateClass,
                                    ...(word ? { word: true as const } : {}),
                                },
                                !privateInvocation,
                                commandBody === undefined && !helpMention,
                            ).pipe(
                                // While the backend is unreachable it admits no command, and !health is the one that says so
                                Effect.catchIf(
                                    () => name === "health" && !privateInvocation && !helpAll,
                                    () =>
                                        handleHealthCommand(
                                            setup,
                                            config.serverId,
                                            prefix,
                                            command?.args ?? [],
                                            context,
                                        ).pipe(Effect.as(undefined)),
                                ),
                            )
                            if (!admitted) return
                            const gate =
                                privileged && !read && !admitted.gate.allowed
                                    ? yield* moderation.gate({
                                          serverId: config.serverId,
                                          actor: yield* authority,
                                          command: gateClass,
                                          ...(word ? { word: true as const } : {}),
                                      })
                                    : admitted.gate
                            const blocked = admitted.blocked
                            yield* applyDefconPresence(context.client, config, gate.defcon)
                            if (
                                (name !== "ticket" &&
                                    name !== "milestone" &&
                                    name !== "cleanup" &&
                                    !parsedReport &&
                                    !gate.allowed) ||
                                blocked === true
                            ) {
                                // Automod may have acted on the words of a report without deleting it, and it still names its author
                                if (
                                    reports &&
                                    parsedReport &&
                                    !("error" in parsedReport) &&
                                    parsedReport.type === "report" &&
                                    !privateInvocation
                                ) {
                                    yield* reports.hide(message)
                                    return
                                }
                                // Staff who raised the level in a raid must learn why nothing happens. Members get no answer, as at DEFCON 2, and a
                                // moderation word stays silent while it may belong to another bot
                                if (
                                    blocked !== true &&
                                    privileged &&
                                    gate.defcon === 1 &&
                                    sender &&
                                    isStaff(sender, moderationHints!.settings()) &&
                                    !(word && !gate.manualModerationEnabled)
                                )
                                    yield* replyText(
                                        context,
                                        `DEFCON is 1, which stops this command. The owner or an Administrator can end that with ${code(`${prefix}defcon set 3`)}`,
                                    )
                                if (!privateInvocation && store)
                                    yield* handleAfk(store, config.serverId, context, false, prefix)
                                return
                            }
                            // The words answer staff only once manual moderation is on, since another bot may own them until then, and a
                            // member's text that no word can read stays unanswered, as it was before the words existed
                            if (
                                word &&
                                here &&
                                !(yield* answersWord(word, gate, parsedSafety!, context, invocationPrefix!))
                            ) {
                                if (store) yield* handleAfk(store, config.serverId, context, false, prefix)
                                return
                            }
                            // A message protection could not judge gets no public command or reply. Leveling collection still runs
                            protectionUnknown = blocked === "unknown" && gateClass === "public"
                            // A rule comes after the DEFCON refusal and never holds back a critical form, such as turning a feature off.
                            // A command without a rule reads only memory
                            const commandRule =
                                commandBody !== undefined && !helpMention && gateClass !== "critical"
                                    ? serverCommandRule(config.serverId, builtIn)
                                    : undefined
                            if (commandRule && !protectionUnknown) {
                                const refusal = yield* commandRuleRefusal(
                                    context.client,
                                    config.serverId,
                                    commandRule,
                                    message,
                                )
                                if (refusal) {
                                    yield* refuseCommand(context, config.serverId, prefix, commandRule, refusal)
                                    if (store) yield* handleAfk(store, config.serverId, context, false, prefix)
                                    return
                                }
                            }
                        } else if (
                            privateInvocation &&
                            name !== "ticket" &&
                            name !== "milestone" &&
                            !metadataInvocation
                        )
                            return
                        // A jailed member's commands could carry their text out of the jail channel or hand them a room, so only a few work. The
                        // check reads memory, so nobody else pays for it
                        if (name && isConfined(config.serverId, message.author.id) && !JAILED_COMMANDS.has(name)) {
                            yield* reply({ content: jailedRefusal(invocationPrefix ?? "!") })
                            return
                        }
                        // Collection adds only bounded hashing and a dropping queue offer to this serialized path.
                        if (
                            !privateInvocation &&
                            levelCredits &&
                            config.backend &&
                            commandBody === undefined &&
                            !helpMention
                        ) {
                            const candidate = levelCandidate(message, config.serverId, config.backend.secret)
                            if (candidate && (yield* levelCredits.wanted) && (yield* optional("levels")))
                                yield* levelCredits.offer(candidate)
                        }
                        // Link previews search the text here, and everything else runs beside this path
                        if (
                            linkPreviews &&
                            !privateInvocation &&
                            !protectionUnknown &&
                            commandBody === undefined &&
                            !helpMention &&
                            !isConfined(config.serverId, message.author.id)
                        )
                            yield* linkPreviews.message(message)
                        if (protectionUnknown) {
                            if (store) yield* handleAfk(store, config.serverId, context, false, prefix)
                            return
                        }
                        const answer = Effect.gen(function* () {
                            const pingExit: Exit.Exit<void, unknown> =
                                name === "ping"
                                    ? yield* Effect.exit(reply({ content: "Pong!" }).pipe(Effect.asVoid))
                                    : Exit.void
                            if (Exit.isFailure(pingExit) && Cause.hasInterrupts(pingExit.cause))
                                return yield* Effect.failCause(pingExit.cause)
                            // AFK and responses are independent, so their backend calls run side by side and each keeps its own failure
                            const afk: Effect.Effect<void, unknown> =
                                // An AFK answer would name the member whose report NeonFlux is about to hide
                                store && !privateInvocation && !parsedReport
                                    ? handleAfk(store, config.serverId, context, true, prefix)
                                    : Effect.void
                            const [afkExit, responseExit] = yield* Effect.all(
                                [
                                    Effect.exit(afk),
                                    Effect.exit(
                                        Effect.gen(function* () {
                                            if (name === "afk" || name === "ping") return
                                            if (!privateInvocation && name === "prefix") {
                                                yield* handlePrefixCommand(
                                                    general,
                                                    config.serverId,
                                                    command?.args ?? ["invalid quoting"],
                                                    context,
                                                )
                                                return
                                            }
                                            if (!privateInvocation && name === "commands") {
                                                yield* handleCommandRulesCommand(
                                                    general,
                                                    stores.commandRules,
                                                    config,
                                                    command
                                                        ? usage(parseCommandRulesCommand(command.args))
                                                        : quotingError("commands help"),
                                                    context,
                                                )
                                                return
                                            }
                                            if (!privateInvocation && name === "replies") {
                                                yield* handleRepliesCommand(
                                                    general,
                                                    config.serverId,
                                                    command?.args ?? ["invalid quoting"],
                                                    context,
                                                )
                                                return
                                            }
                                            if (!privateInvocation && name === "nickname") {
                                                yield* handleNicknameCommand(
                                                    general,
                                                    config.serverId,
                                                    command?.args ?? ["invalid quoting"],
                                                    context,
                                                )
                                                return
                                            }
                                            if (!privateInvocation && name === "help") {
                                                yield* handleHelpCommand(
                                                    config,
                                                    prefix,
                                                    helpMention
                                                        ? mention![2]
                                                            ? [mention![2]]
                                                            : []
                                                        : (command?.args ?? []),
                                                    context,
                                                )
                                                return
                                            }
                                            if (helpAll) {
                                                yield* handleHelpAll(config, prefix, helpAll, context)
                                                return
                                            }
                                            if (!privateInvocation && (name === "health" || name === "setup")) {
                                                yield* (name === "health" ? handleHealthCommand : handleSetupCommand)(
                                                    setup,
                                                    config.serverId,
                                                    prefix,
                                                    command?.args ?? [],
                                                    context,
                                                    config,
                                                )
                                                return
                                            }
                                            if (!privateInvocation && name === "recovery") {
                                                yield* handleRecoveryCommand(
                                                    setup,
                                                    config.serverId,
                                                    prefix,
                                                    command?.args ?? ["invalid quoting"],
                                                    context,
                                                )
                                                return
                                            }
                                            if (!privateInvocation && name === "stats") {
                                                yield* handleStatsCommand(
                                                    stores.analytics,
                                                    analyticsWorker,
                                                    config.serverId,
                                                    command?.args ?? ["invalid quoting"],
                                                    context,
                                                )
                                                return
                                            }
                                            if (!privateInvocation && name === "sticky") {
                                                yield* handleStickyCommand(
                                                    stores.sticky,
                                                    stickyMessages,
                                                    config,
                                                    command?.args ?? ["invalid quoting"],
                                                    context,
                                                    commandBody,
                                                )
                                                return
                                            }
                                            if (parsedReport) {
                                                yield* handleReportCommand(
                                                    stores.reports,
                                                    reports,
                                                    moderation,
                                                    config,
                                                    parsedReport,
                                                    context,
                                                )
                                                return
                                            }
                                            if (!privateInvocation && builtIn === "previews") {
                                                yield* handlePreviewsCommand(
                                                    stores.links,
                                                    linkPreviews,
                                                    config,
                                                    command?.args ?? ["invalid quoting"],
                                                    context,
                                                )
                                                return
                                            }
                                            if (!privateInvocation && name === "youtube") {
                                                yield* handleYoutubeCommand(
                                                    stores.youtube,
                                                    config,
                                                    command?.args ?? ["invalid quoting"],
                                                    context,
                                                )
                                                return
                                            }
                                            if (!privateInvocation && name === "counter") {
                                                yield* handleCounterCommand(
                                                    stores.counters,
                                                    counters,
                                                    config,
                                                    command?.args ?? ["invalid quoting"],
                                                    context,
                                                )
                                                return
                                            }
                                            if (!privateInvocation && name === "board") {
                                                yield* handleBoardCommand(
                                                    stores.boards,
                                                    boards,
                                                    config,
                                                    command?.args ?? ["invalid quoting"],
                                                    context,
                                                )
                                                return
                                            }
                                            if (!privateInvocation && name === "feed") {
                                                yield* handleFeedCommand(
                                                    stores.feed,
                                                    config,
                                                    command?.args ?? ["invalid quoting"],
                                                    context,
                                                )
                                                return
                                            }
                                            if (!privateInvocation && name === "twitch") {
                                                yield* handleTwitchCommand(
                                                    stores.twitch,
                                                    config,
                                                    command?.args ?? ["invalid quoting"],
                                                    context,
                                                )
                                                return
                                            }
                                            if (!privateInvocation && name === "sidebar") {
                                                yield* handleSidebarCommand(
                                                    stores.sidebar,
                                                    config,
                                                    command?.args ?? ["invalid quoting"],
                                                    context,
                                                )
                                                return
                                            }
                                            if (!privateInvocation && parsedOnboarding) {
                                                yield* handleOnboardingCommand(
                                                    stores.onboarding,
                                                    onboarding,
                                                    config,
                                                    parsedOnboarding,
                                                    context,
                                                    { roles, greetings },
                                                )
                                                return
                                            }
                                            if (!privateInvocation && parsedShowcase) {
                                                yield* handleShowcaseCommand(
                                                    stores.showcases,
                                                    config,
                                                    parsedShowcase,
                                                    context,
                                                )
                                                return
                                            }
                                            if (!privateInvocation && parsedProfile) {
                                                yield* handleProfileCommand(
                                                    stores.profiles,
                                                    config,
                                                    parsedProfile,
                                                    context,
                                                )
                                                return
                                            }
                                            if (!privateInvocation && name === "preset") {
                                                const parsedPreset = command
                                                    ? usage(parsePresetCommand(command.args))
                                                    : quotingError("preset help")
                                                const applyingPreset =
                                                    !("error" in parsedPreset) &&
                                                    parsedPreset.type === "apply" &&
                                                    Boolean(parsedPreset.token)
                                                // A preset can change moderation, leveling, events, analytics or help desk settings
                                                yield* handlePresetCommand(
                                                    stores.presets,
                                                    config,
                                                    parsedPreset,
                                                    context,
                                                ).pipe(
                                                    Effect.ensuring(
                                                        Effect.sync(() => {
                                                            moderationHints?.recheck()
                                                            autoTriggers.forget()
                                                            if (applyingPreset)
                                                                forgetEventCards(context.client, config.serverId)
                                                        }).pipe(
                                                            Effect.andThen(levelCredits?.recheck() ?? Effect.void),
                                                            Effect.andThen(
                                                                applyingPreset
                                                                    ? (analyticsWorker?.reload() ?? Effect.void)
                                                                    : Effect.void,
                                                            ),
                                                            Effect.andThen(
                                                                applyingPreset && helpDesk
                                                                    ? helpDesk
                                                                          .reload()
                                                                          .pipe(Effect.catch(() => Effect.void))
                                                                    : Effect.void,
                                                            ),
                                                        ),
                                                    ),
                                                )
                                                return
                                            }
                                            if (!privateInvocation && name === "memberlist") {
                                                yield* handleMemberListCommand(
                                                    stores.memberList,
                                                    config,
                                                    command?.args ?? ["invalid quoting"],
                                                    context,
                                                )
                                                return
                                            }
                                            if (!privateInvocation && name === "lockdown") {
                                                yield* handleLockdownCommand(
                                                    stores.lockdown,
                                                    () => lockdownRuntimes.get(config.serverId),
                                                    config,
                                                    command?.args ?? ["invalid quoting"],
                                                    context,
                                                    () => metadataWorker?.notify() ?? Effect.void,
                                                )
                                                return
                                            }
                                            if (!privateInvocation && name === "jail") {
                                                yield* handleJailCommand(
                                                    stores.jail,
                                                    jail,
                                                    config,
                                                    command?.args ?? ["invalid quoting"],
                                                    context,
                                                )
                                                return
                                            }
                                            if (!privateInvocation && name === "antinuke") {
                                                yield* handleAntiNukeCommand(
                                                    stores.antiNuke,
                                                    antiNuke,
                                                    config,
                                                    command?.args ?? ["invalid quoting"],
                                                    context,
                                                )
                                                return
                                            }
                                            if (!privateInvocation && (name === "alerts" || name === "invites")) {
                                                yield* name === "alerts"
                                                    ? handleAlertsCommand(
                                                          stores.alerts,
                                                          securityAlerts,
                                                          config,
                                                          command?.args ?? ["invalid quoting"],
                                                          context,
                                                      )
                                                    : handleInvitesCommand(
                                                          config,
                                                          command?.args ?? ["invalid quoting"],
                                                          context,
                                                      )
                                                return
                                            }
                                            if (!privateInvocation && name && helpDeskCommands.includes(name)) {
                                                yield* handleHelpDeskInvocation(
                                                    name,
                                                    stores,
                                                    helpDesk,
                                                    config,
                                                    command?.args ?? ["invalid quoting"],
                                                    context,
                                                    commandBody,
                                                )
                                                return
                                            }
                                            if (!privateInvocation && parsedRolePicker) {
                                                yield* handleRolePickerCommand(
                                                    stores.rolePicker,
                                                    config,
                                                    parsedRolePicker,
                                                    context,
                                                    roles,
                                                )
                                                return
                                            }
                                            if (metadataInvocation) {
                                                // Gateway admission pauses while logs are off, so a settings change rechecks it.
                                                // A read, help or a forgotten record changes no setting and keeps the message text
                                                const changes =
                                                    !("error" in parsedMetadata!) &&
                                                    parsedMetadata!.type === "manage" &&
                                                    parsedMetadata!.operation.type !== "forget"
                                                if (metadata)
                                                    yield* handleMetadataLogCommand(
                                                        metadata,
                                                        config,
                                                        parsedMetadata!,
                                                        context,
                                                        metadataWorker,
                                                    ).pipe(
                                                        Effect.ensuring(
                                                            changes
                                                                ? (admitMetadata?.recheck() ?? Effect.void)
                                                                : Effect.void,
                                                        ),
                                                    )
                                                return
                                            }
                                            if (name === "cleanup") {
                                                if (cleanup)
                                                    yield* handleCleanupCommand(
                                                        cleanup,
                                                        config,
                                                        parsedCleanup!,
                                                        context,
                                                        cleanupWorker,
                                                    )
                                                else
                                                    yield* reply({
                                                        content: notSetUp("Message cleanup"),
                                                    })
                                                return
                                            }
                                            if (name === "temprole") {
                                                yield* handleTemporaryRoleCommand(
                                                    temporaryRoles,
                                                    roles,
                                                    config,
                                                    parsedTemporaryRole!,
                                                    context,
                                                )
                                                return
                                            }
                                            if (name === "voice") {
                                                if (voice && voiceRooms)
                                                    yield* handleVoiceCommand(
                                                        voice,
                                                        voiceRooms,
                                                        config,
                                                        parsedVoice!,
                                                        context,
                                                    )
                                                else
                                                    yield* reply({
                                                        content: notSetUp("Temporary voice rooms"),
                                                    })
                                                return
                                            }
                                            if (!privateInvocation && name === "remind") {
                                                yield* handleRemindCommand(
                                                    stores.reminders,
                                                    config,
                                                    parsedRemind!,
                                                    context,
                                                )
                                                return
                                            }
                                            if (!privateInvocation && name === "giveaway") {
                                                yield* handleGiveawayCommand(
                                                    stores.giveaways,
                                                    () => wakers.giveaways?.() ?? Effect.void,
                                                    config,
                                                    parsedGiveaway!,
                                                    context,
                                                )
                                                return
                                            }
                                            if (name === "lfg") {
                                                yield* handleLfgCommand(
                                                    stores.lfg,
                                                    voiceRooms,
                                                    config,
                                                    parsedLfg!,
                                                    context,
                                                )
                                                return
                                            }
                                            if (name === "suggest") {
                                                if (suggestions)
                                                    yield* handleSuggestionCommand(
                                                        suggestions,
                                                        config,
                                                        parsedSuggestion!,
                                                        context,
                                                        suggestionWorker,
                                                    )
                                                else
                                                    yield* reply({
                                                        content: notSetUp("Suggestions"),
                                                    })
                                                return
                                            }
                                            if (name === "milestone") {
                                                if (milestones)
                                                    yield* handleMilestoneCommand(
                                                        milestones,
                                                        publishing,
                                                        config,
                                                        parsedMilestone!,
                                                        context,
                                                        milestoneWorker,
                                                    )
                                                return
                                            }
                                            if (eventName) {
                                                if (!events)
                                                    yield* reply({
                                                        content: notSetUp("Events"),
                                                    })
                                                else
                                                    yield* handleEventCommand(
                                                        events,
                                                        publishing,
                                                        config,
                                                        parsedEvent!,
                                                        context,
                                                        eventWorker,
                                                    )
                                                return
                                            }
                                            if (levelName) {
                                                if (!levels)
                                                    yield* reply({
                                                        content: notSetUp("Leveling"),
                                                    })
                                                else if (!command)
                                                    yield* reply({
                                                        content: `${syntaxProblem} Use ${invocationPrefix}${levelName === "level" ? "level help" : levelName} for examples`,
                                                    })
                                                else if (levelName === "level")
                                                    yield* handleLevelCommand(
                                                        levels,
                                                        config,
                                                        {
                                                            name: "level",
                                                            command: usage(parseLevelCommand(command.args)),
                                                        },
                                                        context,
                                                        levelRewards,
                                                        roles,
                                                    ).pipe(Effect.ensuring(levelCredits?.recheck() ?? Effect.void))
                                                else if (levelName === "rank")
                                                    yield* handleLevelCommand(
                                                        levels,
                                                        config,
                                                        {
                                                            name: "rank",
                                                            command: usage(parseRankCommand(command.args)),
                                                        },
                                                        context,
                                                    )
                                                else
                                                    yield* handleLevelCommand(
                                                        levels,
                                                        config,
                                                        {
                                                            name: "leaderboard",
                                                            command: usage(parseLeaderboardCommand(command.args)),
                                                        },
                                                        context,
                                                    )
                                                return
                                            }
                                            if (name === "ticket") {
                                                if (!tickets)
                                                    yield* reply({
                                                        content: notSetUp("Tickets"),
                                                    })
                                                else
                                                    yield* handleTicketCommand(
                                                        tickets,
                                                        publishing,
                                                        config,
                                                        parsedTicket!,
                                                        context,
                                                        ticketPanels,
                                                    )
                                                return
                                            }
                                            if (greetingName) {
                                                if (!greetings)
                                                    yield* reply({
                                                        content: notSetUp("Welcome and goodbye"),
                                                    })
                                                else
                                                    yield* handleGreetingsCommand(
                                                        greetings,
                                                        publishing,
                                                        config,
                                                        parsedGreeting!,
                                                        context,
                                                        greetingWorker,
                                                    )
                                                return
                                            }
                                            if (roleName) {
                                                if (
                                                    parsedRoles &&
                                                    !("error" in parsedRoles) &&
                                                    parsedRoles.type === "verification-review" &&
                                                    roles
                                                ) {
                                                    if (!verification) {
                                                        yield* reply({
                                                            content: withPrefix(
                                                                "Web verification is not set up on this NeonFlux",
                                                                invocationPrefix!,
                                                            ),
                                                        })
                                                        return
                                                    }
                                                    const failure = yield* reviewVerificationRequest(
                                                        verification,
                                                        roles,
                                                        config,
                                                        context.client,
                                                        parsedRoles.challengeId,
                                                        message.author.id,
                                                    ).pipe(
                                                        Effect.as(undefined),
                                                        // Any failed review is answered in the channel
                                                        Effect.catchCause((cause) =>
                                                            Cause.hasInterrupts(cause)
                                                                ? Effect.failCause(cause)
                                                                : warnFailure(
                                                                      "A verification review could not be recorded",
                                                                      cause,
                                                                  ).pipe(
                                                                      Effect.as(
                                                                          verificationReviewFailure(
                                                                              Cause.squash(cause),
                                                                          ),
                                                                      ),
                                                                  ),
                                                        ),
                                                    )
                                                    yield* reply({
                                                        content: withPrefix(
                                                            failure ??
                                                                "Review recorded. The access role follows shortly",
                                                            invocationPrefix!,
                                                        ),
                                                    })
                                                    return
                                                }
                                                // A member's own role request, and a staff reconcile of a member, run in that member's line
                                                // beside the event handlers, and say so first when they have to wait for the member's other role
                                                // work
                                                const lined =
                                                    roles && parsedRoles && !("error" in parsedRoles)
                                                        ? parsedRoles
                                                        : undefined
                                                const own = lined?.type === "verify" || lined?.type === "choose",
                                                    reconciled =
                                                        lined?.type === "member" && lined.operation === "reconcile"
                                                            ? (lined.userId ?? message.author.id)
                                                            : undefined
                                                const respond = (joinedAt?: string) =>
                                                    Effect.gen(function* () {
                                                        const link =
                                                            roleName === "verify" &&
                                                            command?.args.length === 0 &&
                                                            verification &&
                                                            roles
                                                                ? yield* answerVerificationLink(
                                                                      verification,
                                                                      roles,
                                                                      config,
                                                                      context.client,
                                                                      message.author.id,
                                                                  )
                                                                : undefined
                                                        if (link) {
                                                            yield* reply({
                                                                content: withPrefix(
                                                                    verificationLinkReplies[link],
                                                                    invocationPrefix!,
                                                                ),
                                                            })
                                                            return
                                                        }
                                                        if (!roles)
                                                            yield* reply({
                                                                content: notSetUp(
                                                                    {
                                                                        roles: "Reaction roles",
                                                                        verify: "Rules verification",
                                                                        autorole: "Autorole",
                                                                    }[roleName],
                                                                ),
                                                            })
                                                        else
                                                            yield* handleRoleCommand(
                                                                roles,
                                                                publishing,
                                                                config,
                                                                roleName,
                                                                parsedRoles!,
                                                                context,
                                                                roleWorker,
                                                                joinedAt,
                                                            )
                                                    })
                                                if (!own && !reconciled) return yield* respond()
                                                const joinedAt = own
                                                    ? (yield* context.client.members.get({
                                                          guildId: config.serverId,
                                                          userId: message.author.id,
                                                      }))?.joinedAt
                                                    : undefined
                                                yield* memberRoleWork(
                                                    context.client,
                                                    config.serverId,
                                                    reconciled ?? message.author.id,
                                                    respond(joinedAt).pipe(
                                                        Effect.catchCause((cause) =>
                                                            Cause.hasInterrupts(cause)
                                                                ? Effect.failCause(cause)
                                                                : warnFailure(
                                                                      "A role request could not be answered",
                                                                      cause,
                                                                  ),
                                                        ),
                                                    ),
                                                    reply({
                                                        content: own
                                                            ? "Your other role changes finish first. NeonFlux replies here when this one is done"
                                                            : "That member's other role changes finish first. NeonFlux replies here when this one is done",
                                                    }),
                                                )
                                                return
                                            }
                                            if (name === "publish") {
                                                if (!publishing)
                                                    yield* reply({
                                                        content: notSetUp("Publishing"),
                                                    })
                                                else
                                                    yield* handlePublishing(
                                                        publishing,
                                                        config,
                                                        parsedPublishing!,
                                                        context,
                                                        schedules,
                                                        scheduleWorker,
                                                        events,
                                                    )
                                                return
                                            }
                                            if (safetyName) {
                                                if (!moderation)
                                                    yield* reply({
                                                        content: notSetUp("Moderation"),
                                                    })
                                                else if (parsedSafety && "error" in parsedSafety)
                                                    yield* reply({
                                                        content: parsedSafety.error,
                                                    })
                                                else
                                                    yield* handleSafetyCommand(
                                                        moderation,
                                                        config,
                                                        safetyName,
                                                        parsedSafety!,
                                                        context,
                                                        privateInvocation,
                                                        stores.rights,
                                                    )
                                                return
                                            }
                                            if (name === "custom" || name === "auto") {
                                                const parsed = command
                                                    ? usage(parseManagement(name, command.args))
                                                    : quotingError(`${name} help for examples`)
                                                if ("error" in parsed) yield* reply({ content: parsed.error })
                                                else if ("help" in parsed)
                                                    yield* replyCard(
                                                        context,
                                                        config.serverId,
                                                        commandHelp(invocationPrefix!, name, parsed.help),
                                                    )
                                                else if (responses) {
                                                    // Forgotten once the change is done, whatever became of it, so no answer from before it is kept
                                                    yield* handleManagement(
                                                        responses,
                                                        config.serverId,
                                                        parsed,
                                                        context,
                                                    ).pipe(
                                                        Effect.ensuring(
                                                            Effect.sync(() => {
                                                                if (name === "auto") autoTriggers.forget()
                                                                // The prefix read also names the moderation words custom commands answer to
                                                                else refreshPrefix(config.serverId)
                                                            }),
                                                        ),
                                                    )
                                                } else {
                                                    yield* reply({
                                                        content: notSetUp(
                                                            name === "custom" ? "Custom commands" : "Autoresponders",
                                                        ),
                                                    })
                                                }
                                                return
                                            }
                                            // A prefixed message can only match the custom command of its name, so it is the member's own command
                                            // and has no limit, and a prefix without a command name matches nothing. Other text is an autoresponder check, which has a
                                            // limit and asks the backend only when the text fires the trigger of an enabled autoresponder. Text that starts like a prefix asks
                                            // while there are any, since a prefix just changed on the website makes it a command. Limited or paused evaluation skips the hint too, since a custom command of that name may exist
                                            const evaluated = !responses
                                                ? true
                                                : invocationPrefix
                                                  ? name !== undefined && (yield* optional("custom"))
                                                  : (autoTriggers.mayAnswer(content) ||
                                                        (autoTriggers.any() && PREFIX_START.test(content))) &&
                                                    (yield* optional("responses"))
                                            const response =
                                                responses && evaluated
                                                    ? yield* handleResponse(
                                                          responses,
                                                          config.serverId,
                                                          context,
                                                          invocationPrefix ? undefined : autoTriggers,
                                                      )
                                                    : undefined
                                            // An unknown command close to ones the member can use gets one hint. Other text after the prefix stays unanswered, so chat stays quiet
                                            const suggestion =
                                                evaluated && !response?.known && name && !privateInvocation
                                                    ? yield* commandHint(
                                                          config.serverId,
                                                          name,
                                                          response?.customNames ?? [],
                                                          commandBody!.trim().split(/\s+/).length - 1,
                                                          context,
                                                          moderationHints?.settings()?.manualModerationEnabled ?? false,
                                                      )
                                                    : []
                                            // The one command of help that stays silent in a server, unless a custom command has its name
                                            if (
                                                evaluated &&
                                                !response?.known &&
                                                name === "mydata" &&
                                                !privateInvocation
                                            )
                                                yield* reply({
                                                    content:
                                                        "Send !mydata to NeonFlux in a direct message. It does not answer here, so nobody else sees your data",
                                                })
                                            else if (suggestion.length)
                                                yield* reply({
                                                    content: `Did you mean ${anyOf(suggestion.map((known) => `${invocationPrefix}${known}`))}? Send ${invocationPrefix}help to list the commands you can use`,
                                                })
                                        }),
                                    ),
                                ],
                                { concurrency: 2 },
                            )
                            for (const outcome of [afkExit, responseExit])
                                if (Exit.isFailure(outcome) && Cause.hasInterrupts(outcome.cause))
                                    return yield* Effect.failCause(outcome.cause)
                            let cause: Cause.Cause<unknown> = Cause.empty
                            for (const outcome of [pingExit, afkExit, responseExit]) {
                                if (Exit.isFailure(outcome)) cause = Cause.combine(cause, outcome.cause)
                            }
                            if (cause.reasons.length) return yield* Effect.failCause(cause)
                        })
                        // A command runs beside this path, so a slow one holds up nobody else. Other text joins it while a command of the member
                        // still runs, so it never overtakes, for example, the !afk it should end
                        yield* commandBody !== undefined ||
                        helpMention ||
                        askedBefore(context.client, config.serverId, message.author.id)
                            ? besideHandlers(context.client, config.serverId, message.author.id, answer)
                            : answer
                    }),
            },
            messageUpdate: {
                handler: ({ event, client }) =>
                    Effect.gen(function* () {
                        if (admitMetadata) yield* admitMetadata("messageUpdate", event, client, earlierMessageOf(event))
                        if (
                            !moderation ||
                            event.guildId !== config.serverId ||
                            event.author.isSystem ||
                            event.webhookId ||
                            (event.type !== MessageType.Default && event.type !== MessageType.Reply)
                        )
                            return
                        yield* admitMemberMessage(
                            moderation,
                            moderationHints!,
                            config,
                            "edit",
                            event,
                            client,
                            {
                                actor: unprivilegedActor(event.author.id),
                                command: "public",
                            },
                            true,
                            true,
                        )
                    }),
            },
            guildMemberAdd: {
                handler: (context) =>
                    Effect.gen(function* () {
                        if (admitMetadata) yield* admitMetadata("guildMemberAdd", context.event, context.client)
                        if (context.event.guildId !== config.serverId) return
                        if (!context.event.isBot)
                            rememberMemberName(config.serverId, context.event.userId, [
                                context.event.user?.username ?? context.event.username,
                                context.event.user?.displayName,
                                context.event.nickname,
                            ])
                        // A jailed member who came back goes straight to the jail role, before anything can give them another. Memory answers
                        // for everyone else, so an ordinary join costs nothing here
                        const rejailed = jail ? yield* jail.memberJoined(context.event.userId, context.client) : false
                        if (analyticsWorker && (yield* optional("analytics"))) yield* analyticsWorker.join()
                        if (milestoneWorker) yield* milestoneWorker.notifyMember(context.event.userId)
                        if (levelPresence && !context.event.isBot) yield* levelPresence(context.event.userId, false)
                        // Whether join protection and the DEFCON level allow roles and a welcome. It fails while the backend gives no answer
                        const judged = Effect.gen(function* () {
                            // Join protection's answer carries the settings, so while the last answer reported join checks on, a checked join needs no gate
                            let allowed = true
                            let burstActive = false
                            if (moderation) {
                                const tried = moderationHints!.joinProtection()
                                const checked = tried
                                    ? yield* containProtection(
                                          handleProtectionJoin(moderation, config, context, moderationHints),
                                          undefined,
                                      )
                                    : undefined
                                if (checked) {
                                    allowed = moderationGate(checked.settings, "public").allowed
                                    burstActive = checked.burstActive
                                } else {
                                    const gate = yield* moderation.gate({
                                        serverId: config.serverId,
                                        actor: unprivilegedActor(context.event.userId),
                                        command: "public",
                                    })
                                    allowed = gate.allowed
                                    if (gate.joinProtectionEnabled && !tried) {
                                        const fallback = yield* containProtection(
                                            handleProtectionJoin(moderation, config, context, moderationHints),
                                            undefined,
                                        )
                                        if (fallback) burstActive = fallback.burstActive
                                    }
                                }
                            }
                            return { allowed, burstActive }
                        })
                        // The welcome and the roles, right away or once a held join got its answer
                        const admit = ({ allowed, burstActive }: Effect.Success<typeof judged>) =>
                            Effect.gen(function* () {
                                const jailed = rejailed || isJailed(config.serverId, context.event.userId)
                                if (
                                    greetings &&
                                    !jailed &&
                                    !burstActive &&
                                    !context.event.isBot &&
                                    (yield* greetingGate!.any)
                                )
                                    yield* observeGreetingJoin(
                                        greetings,
                                        config.serverId,
                                        context.client,
                                        context.event.userId,
                                        context.event.joinedAt,
                                    ).pipe(
                                        Effect.flatMap((recorded) =>
                                            recorded ? wake(context.event.userId) : Effect.void,
                                        ),
                                        Effect.catchCause((cause) =>
                                            Cause.hasInterrupts(cause)
                                                ? Effect.failCause(cause)
                                                : warnFailure(
                                                      "Greeting admission could not be verified. Existing join protection and role handling remain independent",
                                                      cause,
                                                  ),
                                        ),
                                    )
                                // While a jail or DEFCON holds a member back, their running temporary roles move to the new membership and wait, so an
                                // ended one never becomes permanent
                                if (temporaryRoles && temporaryHeld && (jailed || !allowed))
                                    yield* restoreTemporaryRoles(
                                        temporaryRoles,
                                        config.serverId,
                                        context.event.userId,
                                        context.event.joinedAt,
                                    ).pipe(
                                        Effect.catchCause((cause) =>
                                            Cause.hasInterrupts(cause)
                                                ? Effect.failCause(cause)
                                                : warnFailure(
                                                      "Temporary roles of a held member who rejoined could not be moved. The temporary role worker moves them at its next check",
                                                      cause,
                                                  ),
                                        ),
                                    )
                                if (roles && (jailed || !allowed) && !context.event.isBot)
                                    yield* waitForJoinRoles(
                                        roles,
                                        config.serverId,
                                        context.event.userId,
                                        context.event.joinedAt,
                                        context.event.roleIds,
                                    )
                                if (unverified && (jailed || !allowed)) yield* unverified.joined(context.event)
                                if (roles && allowed && !jailed) {
                                    const joined = yield* Effect.exit(
                                        handleRoleJoin(
                                            roles,
                                            config.serverId,
                                            context.client,
                                            context.event.userId,
                                            context.event.joinedAt,
                                            () => joinWork,
                                        ),
                                    )
                                    // After the roles, whose answer tells whether the server kicks at all
                                    if (unverified) yield* unverified.joined(context.event)
                                    // A member who rejoins before a temporary role ends gets it back, whatever autorole did
                                    if (temporaryRoles && temporaryHeld)
                                        yield* restoreTemporaryRoles(
                                            temporaryRoles,
                                            config.serverId,
                                            context.event.userId,
                                            context.event.joinedAt,
                                            Effect.suspend(() => wakers.temproles?.() ?? Effect.void),
                                        ).pipe(
                                            Effect.tap((held) =>
                                                Effect.sync(() => {
                                                    if (held !== undefined) temporaryHeld = held
                                                }),
                                            ),
                                            Effect.catchCause((cause) =>
                                                Cause.hasInterrupts(cause)
                                                    ? Effect.failCause(cause)
                                                    : warnFailure(
                                                          "Temporary roles of a rejoined member could not be given back. !temprole reconcile gives them back",
                                                          cause,
                                                      ),
                                            ),
                                        )
                                    if (Exit.isFailure(joined))
                                        return yield* Effect.failCause(joined.cause).pipe(
                                            Effect.mapError(() => new RoleHandlingError({ stage: "eligibility" })),
                                        )
                                }
                            })
                        const first = yield* Effect.exit(judged)
                        if (Exit.isFailure(first)) {
                            if (Cause.hasInterrupts(first.cause) || !backupScope)
                                return yield* Effect.failCause(first.cause)
                            yield* holdJoin(
                                judged.pipe(
                                    Effect.map((answer) =>
                                        contained(admit(answer), "A held join could not be finished"),
                                    ),
                                    Effect.catch(() => Effect.succeed(undefined)),
                                    Effect.flatMap((work) => (work ? Effect.as(work, true) : Effect.succeed(false))),
                                ),
                                first.cause,
                                backupScope,
                            )
                        }
                        // After join protection, so an impersonation check's staff read never delays it
                        if (securityAlerts) yield* securityAlerts.memberAdd(context.event, context.client)
                        if (Exit.isSuccess(first)) yield* admit(first.value)
                    }),
            },
            guildMemberRemove: {
                handler: ({ event, client, context }) =>
                    Effect.gen(function* () {
                        if (admitMetadata) yield* admitMetadata("guildMemberRemove", event, client)
                        if (event.guildId !== config.serverId) return
                        if (context.previous && !context.previous.isBot)
                            rememberMemberName(config.serverId, event.userId, [
                                context.previous.user?.username ?? context.previous.username,
                                context.previous.user?.displayName,
                                context.previous.nickname,
                            ])
                        if (analyticsWorker && (yield* optional("analytics"))) yield* analyticsWorker.leave()
                        if (eventWorker) yield* eventWorker.notifyMember(event.userId)
                        if (milestoneWorker) yield* milestoneWorker.notifyMember(event.userId)
                        if (levelPresence) yield* levelPresence(event.userId, true)
                        // An away status ends with the member's next message, which someone who left never sends here
                        if (store)
                            yield* contained(
                                store.observe(event.userId, []),
                                "The away status of a member who left could not be removed",
                            )
                        if (stores.lfg)
                            yield* contained(
                                leaveLfgGroups(stores.lfg, config.serverId, client, event.userId),
                                "A member who left could not be taken out of their groups",
                            )
                        if (roles)
                            yield* contained(
                                roles.observe({
                                    serverId: config.serverId,
                                    mode: "left",
                                    userId: event.userId,
                                    observedAt: yield* Clock.currentTimeMillis,
                                }),
                                "The role records of a member who left could not be marked for deletion",
                            )
                        if (greetings && (yield* greetingGate!.any))
                            yield* observeGreetingMembership(
                                greetings,
                                config.serverId,
                                client,
                                event.userId,
                                true,
                            ).pipe(Effect.flatMap((recorded) => (recorded ? wake(event.userId) : Effect.void)))
                    }),
            },
            guildMemberUpdate: {
                handler: ({ event, client, context }) =>
                    Effect.gen(function* () {
                        if (admitMetadata) yield* admitMetadata("guildMemberUpdate", event, client, context.previous)
                        if (event.guildId !== config.serverId) return
                        if (!event.isBot)
                            rememberMemberName(config.serverId, event.userId, [
                                event.user?.username ?? event.username,
                                event.user?.displayName,
                                event.nickname,
                            ])
                        if (pickerWatch) yield* pickerWatch.changed(event.userId, event.roleIds)
                        if (jail) yield* jail.memberUpdated(event, client)
                        if (staffReport && !isJailed(config.serverId, event.userId))
                            yield* staffReport.memberUpdated(client, event, context.previous)
                        if (securityAlerts) yield* securityAlerts.memberUpdate(event, client)
                        // Milestones follow joins and leaves only. An update keeps the join time, and delivery rechecks membership
                        // A role change may finish the newcomer checklist. Protection already ran when the member joined, and the check never fails the handler
                        if (onboarding && !isJailed(config.serverId, event.userId))
                            yield* onboarding.memberUpdated(client, event)
                        if (greetings && (yield* greetingUpdate(greetingGate!, event, context.previous)))
                            yield* observeGreetingMembership(greetings, config.serverId, client, event.userId).pipe(
                                Effect.flatMap((recorded) => (recorded ? wake(event.userId) : Effect.void)),
                            )
                    }),
            },
            guildBanAdd: {
                handler: ({ event, client }) =>
                    Effect.gen(function* () {
                        if (event.guildId !== config.serverId) return
                        const cached = yield* client.users.get(event.userId)
                        const fallback = cached && !cached.isBot ? [cached.username, cached.displayName] : undefined
                        const now = yield* Clock.currentTimeMillis
                        if (recordRecentBanName(config.serverId, event.userId, fallback, now)) return
                        // Fluxer's ban names only the account, and the ban took a member who had been quiet out of the member cache. The
                        // lookalike check needs the name, so it is read once while that check is on, and a mass ban reads only some
                        const known = moderationHints?.settings()
                        if (!moderation || (known && !altGuardSettings(known).altGuardEnabled)) return
                        while (banNameReads.length && now - banNameReads[0]! >= BAN_NAME_READS_MS) banNameReads.shift()
                        if (banNameReads.length >= BAN_NAME_READS) return
                        banNameReads.push(now)
                        const user = yield* client.users
                            .fetch(event.userId, { timeoutMs: 5000 })
                            .pipe(Effect.catch(() => Effect.succeed(undefined)))
                        if (user && !user.isBot)
                            recordRecentBanName(config.serverId, event.userId, [user.username, user.displayName], now)
                    }),
            },
            guildBanRemove: {
                handler: ({ event }) =>
                    Effect.sync(() => {
                        if (event.guildId !== config.serverId) return
                        forgetRecentBanName(config.serverId, event.userId)
                    }),
            },
            // A deleted message's record shows what the process remembered of it, and the memory forgets it
            messageDelete: {
                handler: ({ event, client }) =>
                    Effect.suspend(() => {
                        const previous = messageRevisionsOf(client).deleted(event.id)
                        return admitMetadata?.("messageDelete", event, client, previous) ?? Effect.void
                    }).pipe(
                        Effect.ensuring(boards?.messagesDeleted([event.id]) ?? Effect.void),
                        Effect.ensuring(linkPreviews?.messagesDeleted([event.id]) ?? Effect.void),
                    ),
            },
            messageDeleteBulk: {
                handler: ({ event, client }) =>
                    Effect.suspend(() => {
                        const memory = messageRevisionsOf(client)
                        const previous = event.ids.map((id) => memory.deleted(id))
                        return admitMetadata?.("messageDeleteBulk", event, client, previous) ?? Effect.void
                    }).pipe(
                        Effect.ensuring(boards?.messagesDeleted(event.ids) ?? Effect.void),
                        Effect.ensuring(linkPreviews?.messagesDeleted(event.ids) ?? Effect.void),
                    ),
            },
            // Resource changes compare against Fluxerly's cached prior snapshot delivered on context.previous
            guildRoleCreate: {
                handler: ({ event, client }) =>
                    Effect.andThen(
                        staffChanged(event.guildId, client),
                        admitMetadata?.("guildRoleCreate", event, client) ?? Effect.void,
                    ),
            },
            guildRoleUpdate: {
                handler: ({ event, client, context }) =>
                    Effect.andThen(
                        staffChanged(event.guildId, client),
                        admitMetadata?.("guildRoleUpdate", event, client, context.previous) ?? Effect.void,
                    ),
            },
            guildRoleDelete: {
                handler: ({ event, client }) =>
                    Effect.andThen(
                        staffChanged(event.guildId, client),
                        admitMetadata?.("guildRoleDelete", event, client) ?? Effect.void,
                    ),
            },
            guildRoleUpdateBulk: {
                handler: ({ event, client }) =>
                    Effect.andThen(
                        staffChanged(event.guildId, client),
                        admitMetadata?.("guildRoleUpdateBulk", event, client) ?? Effect.void,
                    ),
            },
            guildChannelCreate: {
                handler: ({ event, client }) =>
                    Effect.andThen(
                        structureChanged,
                        admitMetadata?.("guildChannelCreate", event, client) ?? Effect.void,
                    ).pipe(
                        Effect.andThen(
                            jail && event.guildId === config.serverId ? jail.channelSeen(event, client) : Effect.void,
                        ),
                    ),
            },
            // A changed category can move its channels or change their permissions, so the threads kept for
            // the server are forgotten
            guildChannelUpdate: {
                handler: ({ event, client, context }) =>
                    Effect.suspend(() => {
                        // A counter's own rename moves nothing, so it wipes no memory, leaves the structure editor's read
                        // current and stays out of logs. Each rename answers once, so staff restoring that name are logged
                        const own = !!event.name && !!counters?.takeRename(event.id, event.name)
                        if (!own && event.type === ChannelType.Category) forgetServerThreads(client, event.guildId)
                        const previous = admitMetadata ? context.previous : undefined
                        if (own && (!previous || channelChanges(previous, event).every((c) => c.field === "name")))
                            return Effect.void
                        return Effect.andThen(
                            structureChanged,
                            admitMetadata?.("guildChannelUpdate", event, client, previous) ?? Effect.void,
                        ).pipe(
                            // A private channel opened to everyone later needs the denial it did not get
                            Effect.andThen(
                                jail && event.guildId === config.serverId
                                    ? jail.channelSeen(event, client)
                                    : Effect.void,
                            ),
                            // Reports wait while everyone can read the staff channel, and follow once it is private
                            Effect.andThen(
                                reports && event.guildId === config.serverId
                                    ? reports.channelChanged(event.id)
                                    : Effect.void,
                            ),
                        )
                    }),
            },
            guildChannelDelete: {
                handler: ({ event, client }) =>
                    Effect.gen(function* () {
                        // Fluxer deletes a channel's threads with it and sends no thread events for them
                        if (event.type === ChannelType.Category) forgetServerThreads(client, event.guildId)
                        const threadIds = event.type === ChannelType.Category ? [] : forgetThreadsOf(client, event.id)
                        if (voiceRooms && event.guildId === config.serverId) yield* voiceRooms.channelDeleted(event.id)
                        if (boards && event.guildId === config.serverId) yield* boards.channelDeleted(event.id, false)
                        if (onboarding && event.guildId === config.serverId)
                            yield* contained(
                                onboarding.channelDeleted(event.id),
                                "A deleted channel could not be taken off the newcomer checklist. !onboarding status does it",
                            )
                        // A ticket whose channel someone deleted would go on taking one of its member's three places
                        if (tickets && event.guildId === config.serverId && event.type === ChannelType.Text)
                            yield* contained(
                                tickets.channelDeleted({ serverId: config.serverId, channelId: event.id }),
                                "A deleted channel could not be checked for a ticket. !ticket reconcile closes the ticket",
                            )
                        yield* structureChanged
                        if (admitMetadata) {
                            yield* admitMetadata("guildChannelDelete", event, client)
                            if (threadIds.length)
                                yield* admitMetadata(
                                    "threadsDeletedWithParent",
                                    { guildId: event.guildId, id: event.id, threadIds },
                                    client,
                                )
                        }
                    }),
            },
            // Metadata logs record thread creation, changes and deletion
            threadCreate: {
                handler: ({ event, client }) =>
                    Effect.gen(function* () {
                        rememberThread(client, event)
                        // A bot joining an existing thread is not a creation
                        if (admitMetadata && event.isNewlyCreated) yield* admitMetadata("threadCreate", event, client)
                        if (helpDesk) yield* helpDesk.threadCreated(event)
                        if (suggestions)
                            yield* handleSuggestionForumThreadCreate(suggestions, config.serverId, client, event, {
                                worker: suggestionWorker,
                                allowed: Effect.sync(() => !paused()),
                            })
                    }),
            },
            threadUpdate: {
                handler: ({ event, client, context }) => {
                    rememberThread(client, event)
                    return admitMetadata?.("threadUpdate", event, client, context.previous) ?? Effect.void
                },
            },
            threadDelete: {
                handler: ({ event, client }) => {
                    forgetThread(client, event.id)
                    return (admitMetadata?.("threadDelete", event, client) ?? Effect.void).pipe(
                        Effect.ensuring(boards?.channelDeleted(event.id, true) ?? Effect.void),
                    )
                },
            },
            threadListSync: {
                handler: ({ event, client }) =>
                    Effect.sync(() => {
                        for (const thread of event.threads) rememberThread(client, thread)
                    }),
            },
            stageInstanceCreate: {
                handler: ({ event, client, context }) =>
                    admitMetadata?.("stageInstanceCreate", event, client, undefined, context.receipt) ?? Effect.void,
            },
            stageInstanceUpdate: {
                handler: ({ event, client, context }) =>
                    admitMetadata?.("stageInstanceUpdate", event, client, undefined, context.receipt) ?? Effect.void,
            },
            stageInstanceDelete: {
                handler: ({ event, client, context }) =>
                    admitMetadata?.("stageInstanceDelete", event, client, undefined, context.receipt) ?? Effect.void,
            },
            voiceStateUpdate: {
                handler: ({ event, client, context }) =>
                    Effect.gen(function* () {
                        if (voiceXp) yield* voiceXp.changed
                        if (voiceRooms) yield* voiceRooms.voiceState(event, context.receipt, context.previous)
                        if (admitMetadata)
                            yield* admitMetadata.voiceState(event, client, context.receipt, context.previous)
                    }),
            },
            voiceStateSnapshot: {
                handler: ({ event, client, context }) =>
                    Effect.gen(function* () {
                        if (voiceXp) yield* voiceXp.changed
                        if (voiceRooms) yield* voiceRooms.snapshot(event, context.sessionEpoch, context.receipt)
                        if (reactionSession !== context.sessionEpoch) {
                            reactionSession = context.sessionEpoch
                            if (missedReactions) yield* missedReactions.wake
                        }
                        if (admitMetadata) yield* admitMetadata.voiceSnapshot(event, client, context.receipt)
                    }),
            },
            guildDelete: {
                handler: ({ event, context }) =>
                    Effect.gen(function* () {
                        if (voiceXp && event.id === config.serverId) yield* voiceXp.changed
                        if (voiceRooms && event.id === config.serverId) yield* voiceRooms.unavailable(context.receipt)
                        if (admitMetadata && event.id === config.serverId) {
                            yield* admitMetadata.voiceClear(context.receipt)
                            yield* admitMetadata.stageClear(context.receipt)
                        }
                    }),
            },
            guildChannelUpdateBulk: {
                handler: ({ event, client }) =>
                    Effect.suspend(() => {
                        forgetServerThreads(client, event.guildId)
                        return Effect.andThen(
                            structureChanged,
                            admitMetadata?.("guildChannelUpdateBulk", event, client) ?? Effect.void,
                        )
                    }),
            },
            guildUpdate: {
                handler: ({ event, client, context }) =>
                    Effect.andThen(
                        staffChanged(event.id, client),
                        admitMetadata?.("guildUpdate", event, client, context.previous) ?? Effect.void,
                    ),
            },
            guildAuditLogEntryCreate: {
                handler: ({ event, client }) =>
                    Effect.gen(function* () {
                        if (admitMetadata) yield* admitMetadata("guildAuditLogEntryCreate", event, client)
                        if (securityAlerts && event.guildId === config.serverId)
                            yield* securityAlerts.audit(event, client)
                        if (antiNuke && event.guildId === config.serverId) yield* antiNuke.audit(event, client)
                    }),
            },
            // Invite logs belong to security alerts, whose records name the invite code for staff
            inviteCreate: {
                handler: ({ event }) => securityAlerts?.inviteCreated(event) ?? Effect.void,
            },
            inviteDelete: {
                handler: ({ event }) => securityAlerts?.inviteDeleted(event) ?? Effect.void,
            },
            messageReactionAdd: {
                handler: ({ event, client }) =>
                    unlessOwnReaction(
                        client,
                        event.userId,
                        // Beside the handlers like a command, so a slow card holds up nobody else's reaction
                        besideHandlers(
                            client,
                            config.serverId,
                            event.userId,
                            Effect.gen(function* () {
                                // Room controls cards read only memory on any other message
                                if (
                                    voice &&
                                    voiceRooms &&
                                    (yield* handleVoicePanelReaction(
                                        voice,
                                        voiceRooms,
                                        client,
                                        config.serverId,
                                        event,
                                        event.userId,
                                    ))
                                )
                                    return true
                                // Then ticket panels. A reaction on a message that is no panel needs no member or backend read
                                if (
                                    tickets &&
                                    ticketPanels &&
                                    (yield* handleTicketPanelReaction(
                                        tickets,
                                        ticketPanels,
                                        config,
                                        client,
                                        event,
                                        event.userId,
                                    ))
                                )
                                    return true
                                if (!roles || !(yield* panelIndex.mayBePanel(event.id))) return false
                                yield* liveRoleReaction(
                                    roles,
                                    config.serverId,
                                    client,
                                    { ...event, emojis: [event.emoji] },
                                    event.userId,
                                    syncPanel(client),
                                    (yield* panelIndex.mayBeVerification(event.id))
                                        ? rulesReaction(client, event, event.userId)
                                        : undefined,
                                    true,
                                )
                                return yield* panelIndex.isKnownPanel(event.id)
                            }).pipe(
                                Effect.mapError(() => new RoleHandlingError({ stage: "eligibility" })),
                                Effect.flatMap((handled) =>
                                    handled
                                        ? Effect.void
                                        : reportReaction(event, event.userId).pipe(
                                              Effect.andThen(suggestionReaction(event, client, true)),
                                              Effect.andThen(lfgReaction(event, client, true)),
                                              Effect.andThen(eventReaction(event, client, true)),
                                          ),
                                ),
                            ),
                            "reaction",
                        ).pipe(
                            // A board reads only memory unless a board uses this emoji, and a failure before it never stops the count
                            Effect.ensuring(boards?.reactionAdded(client, event, event.emoji) ?? Effect.void),
                        ),
                    ),
            },
            messageReactionAddMany: {
                handler: ({ event, client }) =>
                    client.users.getSelf().pipe(
                        Effect.flatMap((self) => {
                            const others = event.reactions.filter((reaction) => reaction.userId !== self?.id)
                            // Each member's reactions run in their own line, beside those of the others
                            return Effect.forEach(
                                Map.groupBy(others, (reaction) => reaction.userId),
                                ([userId, own]) =>
                                    besideHandlers(
                                        client,
                                        config.serverId,
                                        userId,
                                        Effect.gen(function* () {
                                            const emojis = own.map((reaction) => reaction.emoji)
                                            if (voice && voiceRooms?.panelRoom(event.id)) {
                                                for (const emoji of emojis)
                                                    yield* handleVoicePanelReaction(
                                                        voice,
                                                        voiceRooms,
                                                        client,
                                                        config.serverId,
                                                        { ...event, emoji },
                                                        userId,
                                                    )
                                                return true
                                            }
                                            if (
                                                tickets &&
                                                ticketPanels &&
                                                event.guildId === config.serverId &&
                                                (yield* ticketPanels.panel(event.id))
                                            ) {
                                                for (const emoji of emojis)
                                                    yield* handleTicketPanelReaction(
                                                        tickets,
                                                        ticketPanels,
                                                        config,
                                                        client,
                                                        { ...event, emoji },
                                                        userId,
                                                    )
                                                return true
                                            }
                                            if (!roles || !(yield* panelIndex.mayBePanel(event.id))) return false
                                            yield* liveRoleReaction(
                                                roles,
                                                config.serverId,
                                                client,
                                                { ...event, emojis },
                                                userId,
                                                syncPanel(client),
                                                (yield* panelIndex.mayBeVerification(event.id))
                                                    ? rulesReaction(client, event, userId)
                                                    : undefined,
                                                true,
                                            )
                                            return yield* panelIndex.isKnownPanel(event.id)
                                        }).pipe(
                                            Effect.mapError(() => new RoleHandlingError({ stage: "eligibility" })),
                                            Effect.flatMap((handled) =>
                                                handled
                                                    ? Effect.void
                                                    : Effect.forEach(
                                                          own,
                                                          ({ emoji }) => {
                                                              const one = { ...event, userId, emoji }
                                                              return reportReaction(one, userId).pipe(
                                                                  Effect.andThen(suggestionReaction(one, client, true)),
                                                                  Effect.andThen(lfgReaction(one, client, true)),
                                                                  Effect.andThen(eventReaction(one, client, true)),
                                                              )
                                                          },
                                                          { discard: true },
                                                      ),
                                            ),
                                        ),
                                        "reaction",
                                    ),
                                { discard: true },
                            ).pipe(
                                Effect.ensuring(
                                    Effect.forEach(
                                        others,
                                        (reaction) =>
                                            boards?.reactionAdded(client, event, reaction.emoji) ?? Effect.void,
                                        { discard: true },
                                    ),
                                ),
                            )
                        }),
                    ),
            },
            messageReactionRemove: {
                handler: ({ event, client }) =>
                    unlessOwnReaction(
                        client,
                        event.userId,
                        besideHandlers(
                            client,
                            config.serverId,
                            event.userId,
                            Effect.gen(function* () {
                                if (!roles || !(yield* panelIndex.mayBePanel(event.id))) return false
                                yield* liveRoleReaction(
                                    roles,
                                    config.serverId,
                                    client,
                                    { ...event, emojis: [event.emoji] },
                                    event.userId,
                                    syncPanel(client),
                                )
                                return yield* panelIndex.isKnownPanel(event.id)
                            }).pipe(
                                Effect.mapError(() => new RoleHandlingError({ stage: "eligibility" })),
                                Effect.flatMap((handled) =>
                                    handled
                                        ? Effect.void
                                        : suggestionReaction(event, client, false).pipe(
                                              Effect.andThen(lfgReaction(event, client, false)),
                                              Effect.andThen(eventReaction(event, client, false)),
                                          ),
                                ),
                            ),
                            "reaction",
                        ).pipe(Effect.ensuring(boards?.reactionRemoved(client, event, event.emoji) ?? Effect.void)),
                    ),
            },
            // Someone who clears a panel's message takes no role from anyone, so only NeonFlux's own reactions come back
            messageReactionRemoveAll: {
                handler: ({ event, client }) =>
                    Effect.gen(function* () {
                        if (
                            (event.guildId !== undefined && event.guildId !== config.serverId) ||
                            !roles ||
                            !(yield* panelIndex.mayBePanel(event.id))
                        )
                            return
                        yield* restorePanelReactions(roles, config.serverId, client, event)
                    }).pipe(
                        Effect.andThen(suggestionReactionsCleared(event, client)),
                        Effect.andThen(restoreCardReactions(event, client)),
                        Effect.andThen(restoreEntryReactions(event, client)),
                        Effect.ensuring(boards?.reactionRemoved(client, event) ?? Effect.void),
                    ),
            },
            messageReactionRemoveEmoji: {
                handler: ({ event, client }) =>
                    Effect.gen(function* () {
                        if (
                            (event.guildId !== undefined && event.guildId !== config.serverId) ||
                            !roles ||
                            !(yield* panelIndex.mayBePanel(event.id))
                        )
                            return
                        yield* restorePanelReactions(roles, config.serverId, client, event, event.emoji)
                    }).pipe(
                        Effect.andThen(suggestionReactionsCleared(event, client)),
                        Effect.andThen(restoreCardReactions(event, client, event.emoji)),
                        Effect.andThen(restoreEntryReactions(event, client, event.emoji)),
                        Effect.ensuring(boards?.reactionRemoved(client, event, event.emoji) ?? Effect.void),
                    ),
            },
        },
    } satisfies Pick<BotOptions<unknown>, "setup" | "events">
    return {
        ...options,
        wake: (kind: ServiceWorkKind, passes?: readonly ServiceDashboardWork[]) =>
            wakers[kind]?.(passes) ?? Effect.void,
        intakeReply: (context: BotEventContext<"messageCreate">, intakeNo: number) =>
            tickets
                ? besideHandlers(
                      context.client,
                      config.serverId,
                      context.message.author.id,
                      handleTicketCommand(
                          tickets,
                          publishing,
                          config,
                          { type: "intake-reply", intakeNo, text: context.message.content.trim() },
                          context,
                          ticketPanels,
                      ),
                  )
                : Effect.void,
        webhookPost: (message: Message, client: Client) => admitMetadata?.webhookPost(message, client) ?? Effect.void,
        botMessages: {
            enabled: () => moderationHints?.botMessages() ?? false,
            handle: (event: "create" | "edit", message: Message, client: Client) =>
                moderation
                    ? containProtection(
                          handleBotProtectionMessage(moderation, config, event, message, client),
                          undefined,
                      )
                    : Effect.void,
        },
    }
}
