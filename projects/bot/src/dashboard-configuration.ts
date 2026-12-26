import { dashboardPage } from "./signalled-worker.ts"
import type { EventsCalendar, EventsResolvedDate } from "@neonflux/contracts/events"
import type { SchedulesCalendar } from "@neonflux/contracts/schedules"
import type { RolesMemberContext, RolesRoleSnapshot } from "@neonflux/contracts/shared"
import {
    DashboardConfigurationClaim,
    DashboardConfigurationExecuteResult,
    DashboardConfigurationReadyResult,
} from "@neonflux/contracts/dashboard"
import type * as D from "@neonflux/contracts/dashboard"
import { isGameStore } from "@neonflux/contracts/feeds"
import { ChannelType, hierarchy, Permissions, type Client, type GuildChannel } from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Data, Effect, Schema } from "effect"
import { isDeepStrictEqual } from "node:util"
import type { BotConfig } from "./config.ts"
import { BackendRequestError, createBackendRequest, refusedReason } from "./backend-http.ts"
import {
    readChannels,
    readSafetyAuthority,
    SafetyPermissionError,
    shareServerReads,
    readNativeAccount,
    nativeBotAccount,
    nativeHumanAccount,
} from "./safety-permissions.ts"
import { readCleanupContext } from "./cleanup-permissions.ts"
import { readRoleAuthority, RolePermissionError, rolePermissionFix } from "./role-permissions.ts"
import { readTicketAuthority, TicketPermissionError } from "./ticket-permissions.ts"
import {
    forumType,
    postChannel,
    readEventsContext,
    readPublishingAuthority,
    verifyPublishingMessage,
} from "./publishing-permissions.ts"
import { publishingMessageContent } from "./publishing-content.ts"
import { readSchedulesContext } from "./schedule-permissions.ts"
import { readWelcomeDestination } from "./welcome-permissions.ts"
import { roleSnapshots } from "./roles.ts"
import { createRolesStore } from "./roles-store.ts"
import { moderationActor } from "./moderation.ts"
import { CivilCalendarError, calendarFailure } from "./civil-calendar.ts"
import { createEventCalendar } from "./event-calendar.ts"
import { createScheduleCalendar } from "./schedule-calendar.ts"
import type { PublishingStore } from "./publishing-store.ts"
import { performPublishingGrant } from "./publishing.ts"
import { applyNativeNickname, createGeneralSettingsStore, recordNicknameOutcome } from "./general-settings.ts"
import { finishVoiceDashboardJob, prepareVoiceDashboardJob, VoiceDashboardError } from "./voice-management.ts"
import { rolePickerDisplay } from "./rolepicker-store.ts"
import { prepareSidebarDashboardJob, sidebarJobFix } from "./sidebar-management.ts"
import { MemberListError, prepareMemberListDashboardJob } from "./memberlist-management.ts"
import { prepareAlertsDashboardJob } from "./alerts-management.ts"
import { AntiNukeHandlingError, prepareAntiNukeDashboardJob } from "./antinuke-management.ts"
import { createAntiNukeStore } from "./antinuke-store.ts"
import { LockdownHandlingError, lockdownStaffOnly, prepareLockdownDashboardJob } from "./lockdown-management.ts"
import { JailDashboardError, prepareJailDashboardJob } from "./jail-management.ts"
import { describeTicketPanel, postTicketPanel } from "./ticket-management.ts"
import { ticketPanelIndexes } from "./ticket-panels.ts"
import { createTemporaryRoleStore } from "./temprole-store.ts"
import { settleTemporaryRole } from "./temprole-worker.ts"
import { causeFix, fixSentence } from "./permission-fix.ts"
import { channelFix, type ChannelNeeds } from "./dashboard-fix.ts"
import { alertPermissions } from "./follow-alerts.ts"
import { createModerationStore } from "./moderation-store.ts"
import { namedStaffRoles, reportChannelProblem } from "./reports.ts"
import { readChannelParent } from "./channel-parents.ts"
import { ensureSuggestionTags, readSuggestionForum, SuggestionTagError } from "./suggestion-forum.ts"
import { forgetEventCards, rememberEventCard, seedEventReactions } from "./event-reactions.ts"
import { rememberLfgChannel } from "./lfg-worker.ts"
import { reloadServerRuntime } from "./runtime-reload.ts"
import { warnFailure } from "./contained.ts"

export class DashboardConfigurationError extends Data.TaggedError("DashboardConfigurationError")<{
    readonly stage: "identity" | "reference" | "bot" | "authority" | "owner-admin" | "result" | "binding"
}> {}

class DashboardActionProblemError extends Data.TaggedError("DashboardActionProblemError")<{
    readonly problem: string
}> {}

export function readDashboardHumanIdentity(client: Client, userId: string) {
    return Effect.gen(function* () {
        const account = yield* readNativeAccount(client, userId)
        if (account?.id !== userId || !nativeHumanAccount(account))
            return yield* Effect.fail(new DashboardConfigurationError({ stage: "identity" }))
    })
}

function resolveCalendar(
    job: D.DashboardConfigurationReadyJob,
    now: number,
): EventsCalendar | SchedulesCalendar | undefined {
    let calendar: EventsCalendar | SchedulesCalendar | undefined
    if (job.family === "events" && job.operation.type === "calendar") {
        const intent = job.operation.calendar
        calendar = createEventCalendar(
            intent.localMinute,
            intent.zone,
            intent.durationMinutes,
            intent.fold,
            intent.recurrence,
        )
    } else if (job.family === "schedules" && (job.operation.type === "create" || job.operation.type === "calendar")) {
        const intent = job.operation.calendar
        calendar = createScheduleCalendar(intent.localMinute, intent.zone, intent.fold, intent.recurrence)
    }
    if (calendar) {
        const first = calendar.dates[0]!
        if (("startsAt" in first ? first.startsAt : first.dueAt) <= now)
            throw new CivilCalendarError("Choose a start in the future")
    }
    return calendar
}

const TEXT_CHANNEL = "Choose a text or announcement channel of this server"
/**
 * Why a feature cannot use a channel of this kind, in the words of its chat command. The website lists only channels that fit, while an
 * AI assistant can name any
 */
function unfitChannel(job: D.DashboardConfigurationReadyJob, channel: GuildChannel) {
    const { id, type } = channel,
        text = postChannel(channel, false)
    switch (job.family) {
        case "commandrules":
        case "responses":
            return type === ChannelType.Category ? "A category does not count, so name the channels in it" : undefined
        case "helpdesk":
            if (job.operation.type === "forum-add")
                return forumType(type) ? undefined : "Choose a forum or media channel of this server"
            return text ? undefined : "Choose a text or announcement channel for the warnings"
        case "sticky":
        case "boards":
        case "giveaways":
            return text ? undefined : TEXT_CHANNEL
        case "lfg":
            return text || job.operation.patch.channelId !== id ? undefined : TEXT_CHANNEL
        case "showcase":
            return postChannel(channel, "forum")
                ? undefined
                : "Choose a text, announcement, forum or media channel of this server"
        case "youtube":
        case "twitch":
        case "feeds":
            if (job.family === "feeds" && isGameStore(job.operation.provider)) return text ? undefined : TEXT_CHANNEL
            return text || type === ChannelType.Forum
                ? undefined
                : "Choose a text, announcement or forum channel of this server"
        default:
            return undefined
    }
}

function nativeProof(config: BotConfig, client: Client, job: D.DashboardConfigurationReadyJob) {
    return Effect.gen(function* () {
        const target = job.native,
            serverId = config.serverId
        let context: D.DashboardConfigurationExecuteRequest["context"]
        let roles: RolesRoleSnapshot[] | undefined
        const nativeOwner =
            target.ownerId ??
            (["events", "schedules", "milestones"].includes(job.family) && target.channelId
                ? yield* client.guilds.fetch(serverId).pipe(
                      Effect.timeout("5 seconds"),
                      Effect.map((guild) => guild.ownerId),
                  )
                : undefined)
        if (nativeOwner && target.channelId) {
            yield* readDashboardHumanIdentity(client, nativeOwner)
            const proof =
                job.family === "cleanup"
                    ? yield* readCleanupContext(client, serverId, nativeOwner, target.channelId, true)
                    : job.family === "events"
                      ? yield* readEventsContext(client, serverId, nativeOwner, target.channelId, {
                            staff: true,
                            write: true,
                            hasEmbed: target.hasEmbed === true,
                            forum: "forum",
                        })
                      : yield* readSchedulesContext(
                            client,
                            serverId,
                            nativeOwner,
                            target.channelId,
                            true,
                            target.hasEmbed === true,
                            job.family === "suggestions" ? "forum" : false,
                        )
            context = proof
        } else if (job.family === "greetings" && target.channelId) {
            yield* readWelcomeDestination(client, serverId, target.channelId, target.hasEmbed === true)
            context = yield* readEventsContext(client, serverId, job.actorId, target.channelId)
        } else if (job.family === "publishing" && job.operation.type === "edit" && target.channelId) {
            context = yield* readEventsContext(client, serverId, job.actorId, target.channelId, {
                staff: true,
                write: true,
                hasEmbed: target.hasEmbed === true,
                forum: false,
            })
        }
        if (job.family === "tickets") {
            const proof = yield* readTicketAuthority(client, serverId, job.actorId, {
                ...(target.parentId ? { parentId: target.parentId } : {}),
                ...(job.operation.type === "panel-post"
                    ? {
                          channelId: job.operation.channelId,
                          botPermission:
                              Permissions.ViewChannel |
                              Permissions.SendMessages |
                              Permissions.AddReactions |
                              Permissions.ReadMessageHistory,
                      }
                    : {}),
                roleIds: target.roleIds ?? [],
            })
            context = proof.context
            if (target.roleIds) roles = proof.roleSnapshots
        } else if (
            (job.family === "leveling" && job.operation.type === "mappings") ||
            (job.family === "rolepicker" && job.operation.type === "menu-set") ||
            (job.family === "onboarding" && job.operation.type === "role" && job.operation.roleId !== null)
        ) {
            const authority = yield* readRoleAuthority(client, serverId, job.actorId, {
                configuration: true,
                roleIds: target.roleIds ?? [],
                readOnly: !target.roleIds?.length,
            })
            roles = roleSnapshots(authority)
            // A menu save is checked on the menu's roles only, so a menu of many roles keeps the request small
            if (job.family === "rolepicker") roles = roles.filter((role) => target.roleIds?.includes(role.roleId))
        }
        const references: D.DashboardConfigurationReference[] = []
        // A fixed level-up channel must also take plain messages, which forum, media and category channels do not
        const levelUpId =
            job.family === "leveling" && job.operation.type === "settings"
                ? job.operation.patch.levelUp?.channelId
                : undefined
        const reportId =
            job.family === "moderation" && job.operation.type === "settings"
                ? job.operation.patch.reportChannelId
                : undefined
        const channelIds = [
            ...new Set([
                ...(target.channelIds ?? []),
                ...(target.channelId ? [target.channelId] : []),
                ...(target.parentId ? [target.parentId] : []),
            ]),
        ]
        const channels = yield* readChannels(client, serverId, channelIds)
        let reportChannel: GuildChannel | undefined
        for (const [index, channelId] of channelIds.entries()) {
            const channel = channels[index]!
            if (
                channel.id !== channelId ||
                channel.guildId !== serverId ||
                (channelId === levelUpId && !postChannel(channel, false))
            )
                return yield* Effect.fail(new DashboardConfigurationError({ stage: "reference" }))
            const unfit = unfitChannel(job, channel)
            if (unfit) return yield* Effect.fail(new DashboardActionProblemError({ problem: unfit }))
            // The first alert would turn a follow off in a channel NeonFlux cannot post in, and be lost, so the save says so as chat does
            if (job.family === "youtube" || job.family === "twitch" || job.family === "feeds") {
                const problem = yield* channelFix(client, serverId, job.actorId, channelId, {
                    permissions: alertPermissions,
                    forum: true,
                })
                if (problem) return yield* Effect.fail(new DashboardActionProblemError({ problem }))
            }
            if (channelId === reportId) reportChannel = channel
            references.push({ id: channelId, type: "channel", serverId, exists: true })
        }
        // A lockdown or temporary role grant needs Manage roles of the same member, so the website promises no more than chat allows
        const lockdownFamily = job.family === "lockdown"
        const needsManageRoles = lockdownFamily || target.requiresManageRoles === true
        const authority = yield* readSafetyAuthority(
            client,
            serverId,
            job.actorId,
            needsManageRoles ? { permission: Permissions.ManageRoles } : {},
        )
        if (lockdownFamily && !authority.nativePermissionAuthorized)
            return yield* Effect.fail(new LockdownHandlingError({ problem: "A lockdown needs Manage roles" }))
        if (target.requiresManageRoles && !authority.nativePermissionAuthorized)
            return yield* Effect.fail(
                new DashboardActionProblemError({ problem: "Managing temporary roles needs Manage roles" }),
            )
        yield* readDashboardHumanIdentity(client, job.actorId)
        const self = yield* readNativeAccount(client)
        if (self?.id !== authority.botId || !nativeBotAccount(self))
            return yield* Effect.fail(new DashboardConfigurationError({ stage: "bot" }))
        const bits = client.permissions.calculate({
            guild: authority.guild,
            member: authority.actor,
            roles: authority.roles,
        })
        const managerAuthorized =
            authority.isOwner || (bits & (Permissions.Administrator | Permissions.ManageGuild)) !== 0n
        if (!managerAuthorized) return yield* Effect.fail(new DashboardConfigurationError({ stage: "authority" }))
        if (target.requiresOwnerAdmin && !authority.isOwner && !authority.isAdmin)
            return yield* Effect.fail(new DashboardConfigurationError({ stage: "owner-admin" }))
        // The same rule as !report channel, since a report's card names who sent it
        if (reportChannel) {
            const problem = reportChannelProblem(
                reportChannel,
                serverId,
                authority.roles,
                `#${reportChannel.name ?? reportChannel.id}`,
                config.backend
                    ? yield* namedStaffRoles(createModerationStore(config.backend), serverId, authority)
                    : [],
            )
            if (problem) return yield* Effect.fail(new DashboardActionProblemError({ problem }))
        }
        if (job.family === "temproles" && job.operation.type === "remove") {
            const roleId = job.operation.roleId
            const role = authority.roles.find((row) => row.id === roleId)
            if (
                role &&
                !hierarchy.canManageRole({
                    guild: authority.guild,
                    actor: authority.actor,
                    role,
                    roles: authority.roles,
                })
            )
                return yield* Effect.fail(
                    new DashboardActionProblemError({
                        problem: "Your highest role must rank above that role to remove it",
                    }),
                )
        }
        let temporaryMember: RolesMemberContext | undefined
        if (
            job.family === "temproles" &&
            (job.operation.type === "add" || job.operation.type === "set") &&
            target.userId
        ) {
            const checked = yield* readRoleAuthority(client, serverId, job.actorId, {
                targetId: target.userId,
                roleIds: [job.operation.roleId],
                configuration: true,
            })
            const member = checked.target ?? checked.actor
            if (member.userId !== target.userId || member.communicationDisabledUntil === undefined)
                return yield* Effect.fail(new DashboardConfigurationError({ stage: "identity" }))
            temporaryMember = {
                originServerId: member.guildId,
                userId: target.userId,
                joinedAt: member.joinedAt,
                roleIds: [...member.roleIds],
                isBot: member.isBot,
                timeoutUntil: member.communicationDisabledUntil,
                botId: checked.botId,
                botAuthorized: checked.botPermissionAuthorized,
                roles: roleSnapshots(checked),
            }
        }
        let verifiedPublishing: D.DashboardConfigurationExecuteRequest["verifiedPublishing"]
        if (job.family === "publishing" && job.operation.type === "resolve" && target.publishingPost) {
            const fresh = yield* readPublishingAuthority(
                client,
                serverId,
                job.actorId,
                target.publishingPost.channelId,
                false,
                true,
            )
            const native = yield* client.messages.fetch(
                { channelId: target.publishingPost.channelId, id: target.publishingPost.messageId },
                { timeoutMs: 5000 },
            )
            yield* verifyPublishingMessage(native, {
                serverId,
                channelId: target.publishingPost.channelId,
                messageId: target.publishingPost.messageId,
                botId: fresh.botId,
                verifiedChannel: fresh.channel!,
            })
            const content = publishingMessageContent(native)
            if (!content)
                return yield* Effect.fail(
                    new DashboardActionProblemError({
                        problem: "NeonFlux could not read the published message content",
                    }),
                )
            verifiedPublishing = {
                channelId: native.channelId,
                messageId: native.id,
                botId: native.author.id,
                content,
            }
        }
        for (const roleId of target.roleIds ?? [])
            references.push({
                id: roleId,
                type: "role",
                serverId,
                exists: authority.roles.some((role) => role.id === roleId && role.guildId === serverId),
            })
        const observedAt = yield* Clock.currentTimeMillis
        const calendar = yield* calendarFailure(() => resolveCalendar(job, observedAt)).pipe(
            Effect.mapError(({ message }) => new DashboardActionProblemError({ problem: message })),
        )
        let eventDate: EventsResolvedDate | undefined
        if (job.family === "events" && job.operation.type === "move" && target.eventMove) {
            const resolved = createEventCalendar(
                job.operation.localMinute,
                target.eventMove.zone,
                target.eventMove.durationMinutes,
                job.operation.fold,
                { type: "none" },
            ).dates[0]!
            if (resolved.startsAt <= observedAt)
                return yield* Effect.fail(
                    new DashboardActionProblemError({ problem: "The new event date must be in the future" }),
                )
            eventDate = resolved
        }
        const request: D.DashboardConfigurationExecuteRequest = {
            serverId,
            originServerId: authority.guild.id,
            jobId: job.id,
            actorId: job.actorId,
            managerAuthorized,
            observedAt,
            actor: moderationActor(authority),
            ...(context ? { context } : {}),
            ...(roles ? { roles } : {}),
            ...(calendar ? { calendar } : {}),
            ...(eventDate ? { eventDate } : {}),
            ...(temporaryMember ? { temporaryMember } : {}),
            ...(verifiedPublishing ? { verifiedPublishing } : {}),
            ...(references.length ? { references } : {}),
            // Role picker saves store the menu roles' current names with the menus
            ...(job.family === "rolepicker" ? { display: rolePickerDisplay(serverId, authority.roles) } : {}),
        }
        return request
    }).pipe(Effect.timeout("55 seconds"))
}

/** Requests whose native work comes before the backend records them */
const nativeFirst = (job: D.DashboardConfigurationReadyJob) =>
    job.family === "voice" ||
    job.family === "sidebar" ||
    job.family === "memberlist" ||
    (job.family === "tickets" && job.operation.type === "panel-post") ||
    (job.family === "alerts" && job.operation.type === "invite-revoke") ||
    (job.family === "antinuke" && job.operation.type === "restore") ||
    (job.family === "jail" && job.operation.type === "setup")

/** The fix a failed job reports when the bot knows it */
const tagFix = (cause: Cause.Cause<unknown>, family: D.DashboardConfigurationFamily) =>
    causeFix(cause, undefined, (error) =>
        error instanceof DashboardConfigurationError && error.stage === "owner-admin"
            ? "Only the server owner or an Administrator can make this change"
            : error instanceof DashboardActionProblemError ||
                error instanceof JailDashboardError ||
                error instanceof AntiNukeHandlingError ||
                error instanceof LockdownHandlingError ||
                error instanceof VoiceDashboardError
              ? error.problem
              : error instanceof SuggestionTagError
                ? error.fix.replace(/<#\d+>/g, "the forum")
                : error instanceof RolePermissionError
                  ? rolePermissionFix(error)
                  : error instanceof MemberListError
                    ? error.reason
                    : error instanceof TicketPermissionError && error.missing?.length
                      ? fixSentence({ permissions: error.missing, channelId: error.channelId })
                      : error instanceof SafetyPermissionError && error.operation === "target" && error.memberAbsent
                        ? "That member is not in this server. Check the member ID"
                        : ((family === "sidebar" ? sidebarJobFix(error) : undefined) ??
                          (error instanceof BackendRequestError ? backendFix(error, family) : undefined)),
    )
/** A refusal of the backend carries its own sentence, or a code or status that stands for one */
const backendFix = (error: BackendRequestError, family: D.DashboardConfigurationFamily) =>
    refusedReason(error) ??
    (error.code === "ROLE_NOT_ELIGIBLE"
        ? "Choose a role below the NeonFlux role and your own highest role, with only ordinary member permissions and not a staff role"
        : family === "lockdown" && error.status === 403
          ? lockdownStaffOnly
          : undefined)

const POSTING = Permissions.ViewChannel | Permissions.SendMessages
/** What a family needs in the channel its form names. The others only have to see their channels */
function channelNeeds(job: D.DashboardConfigurationReadyJob): ChannelNeeds | undefined {
    const embed = job.native.hasEmbed ? Permissions.EmbedLinks : 0n,
        named = job.native.ownerId ? ({ member: "admin" } as const) : {}
    switch (job.family) {
        case "greetings":
            return { permissions: POSTING | embed }
        case "publishing":
            return { permissions: POSTING | embed, member: "actor" }
        case "cleanup":
            return {
                permissions: Permissions.ViewChannel | Permissions.ReadMessageHistory | Permissions.ManageMessages,
                ...named,
            }
        case "events":
        case "suggestions":
            return { permissions: POSTING | Permissions.ReadMessageHistory | embed, forum: true, ...named }
        case "schedules":
        case "milestones":
            return { permissions: POSTING | Permissions.ReadMessageHistory | embed, ...named }
        default:
            return undefined
    }
}
/** The reason a failed job reports: What the failure itself says, or otherwise what is wrong with the channels the form names */
function jobFix(client: Client, serverId: string, job: D.DashboardConfigurationReadyJob, cause: Cause.Cause<unknown>) {
    return Effect.gen(function* () {
        const known = tagFix(cause, job.family)
        if (known.reason) return known
        const { channelId, channelIds = [] } = job.native
        if (channelId) {
            const userId = job.native.ownerId ?? job.actorId
            const reason = yield* channelFix(client, serverId, userId, channelId, channelNeeds(job))
            if (reason) return { reason }
        }
        for (const id of channelIds.slice(0, 5)) {
            const reason = yield* channelFix(client, serverId, job.actorId, id)
            if (reason) return { reason }
        }
        return {}
    })
}
export function processDashboardConfigurationPass(config: BotConfig, client: Client, publishing?: PublishingStore) {
    return Effect.gen(function* () {
        const backend = config.backend
        if (!backend) return
        const request = createBackendRequest(backend),
            serverId = config.serverId
        const ready = yield* request("/dashboard-configuration/ready", { serverId }).pipe(
            Effect.flatMap(
                Schema.decodeUnknownEffect(DashboardConfigurationReadyResult, { onExcessProperty: "error" }),
            ),
        )
        for (const job of ready.jobs) {
            let pendingUndo: Effect.Effect<void> | undefined
            yield* Effect.gen(function* () {
                if (job.state !== "queued" || (yield* Clock.currentTimeMillis) >= job.expiresAt) return
                const input = yield* nativeProof(config, client, job).pipe(shareServerReads)
                // A forum destination for suggestions needs its status tags before the first post
                const forum =
                    job.family === "suggestions" &&
                    job.operation.type === "configure" &&
                    job.operation.channelId !== null
                        ? yield* readSuggestionForum(client, job.operation.channelId)
                        : undefined
                if (forum) yield* ensureSuggestionTags(client, forum)
                // Native work that cannot be undone waits until the backend confirms the request is still current
                const claim = nativeFirst(job)
                    ? yield* request("/dashboard-configuration/claim", { serverId, jobId: job.id }).pipe(
                          Effect.flatMap(
                              Schema.decodeUnknownEffect(DashboardConfigurationClaim, { onExcessProperty: "error" }),
                          ),
                      )
                    : undefined
                if (claim && (claim.job.state !== "queued" || !claim.claimToken)) return
                const voice = yield* prepareVoiceDashboardJob(client, serverId, job)
                const sidebar = yield* prepareSidebarDashboardJob(client, config, job, claim?.channelId)
                // The member-list order lives only in Fluxer, so it is applied before the backend records the change
                yield* prepareMemberListDashboardJob(client, serverId, job)
                const alerts = yield* prepareAlertsDashboardJob(client, serverId, job)
                const lockdown = yield* prepareLockdownDashboardJob(client, serverId, job)
                const antiNuke = yield* prepareAntiNukeDashboardJob(
                    client,
                    serverId,
                    job,
                    createAntiNukeStore(backend),
                    input.actor,
                )
                const jail = yield* prepareJailDashboardJob(client, serverId, job)
                const ticketPanelOp =
                    job.family === "tickets" && job.operation.type === "panel-post" ? job.operation : undefined
                const ticketPanel = ticketPanelOp
                    ? yield* Effect.gen(function* () {
                          const categoryName = ticketPanelOp.categoryName
                          const channelId = ticketPanelOp.channelId
                          const posted = yield* postTicketPanel(
                              client,
                              serverId,
                              channelId,
                              categoryName,
                              claim?.categoryDescription ?? "",
                          )
                          return {
                              ticketPanelPost: { channelId, messageId: posted.messageId },
                              undo: posted.takeBack,
                          }
                      })
                    : undefined
                const native = voice ?? sidebar ?? alerts ?? lockdown ?? antiNuke ?? jail
                if (native?.undo || ticketPanel?.undo)
                    pendingUndo = (native?.undo ?? Effect.void).pipe(Effect.andThen(ticketPanel?.undo ?? Effect.void))
                const executePayload = {
                    ...input,
                    ...(claim?.claimToken ? { claimToken: claim.claimToken } : {}),
                    ...(native?.context ? { context: native.context } : {}),
                    ...(ticketPanel ? { ticketPanelPost: ticketPanel.ticketPanelPost } : {}),
                }
                const result = yield* request("/dashboard-configuration/execute", executePayload).pipe(
                    Effect.flatMap(
                        Schema.decodeUnknownEffect(DashboardConfigurationExecuteResult, { onExcessProperty: "error" }),
                    ),
                    Effect.tapError((error) => {
                        if (
                            pendingUndo &&
                            error instanceof BackendRequestError &&
                            error.status !== null &&
                            error.status >= 400 &&
                            error.status < 500
                        ) {
                            const undo = pendingUndo
                            pendingUndo = undefined
                            return undo
                        }
                        return Effect.void
                    }),
                )
                pendingUndo = undefined
                if (voice) yield* finishVoiceDashboardJob(serverId, result.job.state, voice)
                else if (native && result.job.state !== "applied") yield* native.undo
                if (ticketPanel && result.job.state !== "applied") yield* ticketPanel.undo
                // Features that keep settings in memory pick up an applied change at once. Alerts reload only for the changes
                // they read, not for an invite revocation
                if (
                    result.job.state === "applied" &&
                    (job.family !== "alerts" ||
                        job.operation.type === "set" ||
                        job.operation.type === "expect" ||
                        job.operation.type === "expected-set" ||
                        job.operation.type === "action")
                )
                    yield* reloadServerRuntime(client, serverId, job.family)
                if (job.family === "events" && result.job.state === "applied" && !result.grant)
                    forgetEventCards(client, serverId)
                if (
                    job.family === "lfg" &&
                    result.job.state === "applied" &&
                    job.operation.type === "settings" &&
                    job.operation.patch.channelId !== undefined
                )
                    rememberLfgChannel(client, serverId, job.operation.patch.channelId)
                // A posted panel shows its category's description, so a new one is written into it
                if (
                    job.family === "tickets" &&
                    result.job.state === "applied" &&
                    job.operation.type === "category-update" &&
                    job.operation.patch.description !== undefined
                )
                    yield* describeTicketPanel(
                        client,
                        serverId,
                        ticketPanelIndexes.get(serverId),
                        job.operation.name.trim().toLowerCase(),
                        job.operation.patch.description,
                    )
                // Ticket panels update their index and clean up old or removed panel messages once applied
                if (job.family === "tickets" && result.job.state === "applied" && result.ticketPanel) {
                    const panel = result.ticketPanel
                    if (job.operation.type === "panel-post") {
                        if (result.replacedTicketPanel) {
                            yield* client.messages
                                .delete(
                                    {
                                        id: result.replacedTicketPanel.messageId,
                                        channelId: result.replacedTicketPanel.channelId,
                                    },
                                    { timeoutMs: 5000 },
                                )
                                .pipe(Effect.ignore)
                        }
                        yield* ticketPanelIndexes.get(serverId)?.saved(panel, result.replacedTicketPanel) ?? Effect.void
                    } else {
                        yield* client.messages
                            .delete({ id: panel.messageId, channelId: panel.channelId }, { timeoutMs: 5000 })
                            .pipe(Effect.ignore)
                        yield* ticketPanelIndexes.get(serverId)?.removed(panel) ?? Effect.void
                    }
                }
                if (
                    result.job.id !== job.id ||
                    result.job.actorId !== job.actorId ||
                    result.job.family !== job.family ||
                    result.job.expectedConfigRevision !== job.expectedConfigRevision ||
                    !isDeepStrictEqual(result.job.operation, job.operation) ||
                    result.job.state === "queued"
                )
                    return yield* Effect.fail(new DashboardConfigurationError({ stage: "result" }))
                // Temporary role member grants settle immediately once the backend records them
                if (job.family === "temproles" && result.job.state === "applied" && result.temporaryGrant) {
                    yield* settleTemporaryRole(
                        createTemporaryRoleStore(backend),
                        createRolesStore(backend),
                        serverId,
                        client,
                        result.temporaryGrant,
                        job.actorId,
                    ).pipe(
                        Effect.catchCause((cause) =>
                            Cause.hasInterrupts(cause)
                                ? Effect.failCause(cause)
                                : warnFailure("Temporary role grant did not settle immediately", cause),
                        ),
                    )
                }
                // The backend recorded the desired nickname, so the bot applies it as itself and reports what Fluxer kept
                if (job.family === "nickname" && result.job.state === "applied") {
                    const nickname = job.operation.type === "set" ? job.operation.nickname : null
                    yield* recordNicknameOutcome(
                        createGeneralSettingsStore(config.backend!, serverId),
                        job.expectedConfigRevision + 1,
                        nickname,
                        yield* applyNativeNickname(client, serverId, nickname),
                    )
                }
                if (result.publishingGrant) {
                    if (
                        !publishing ||
                        result.job.state !== "applied" ||
                        job.family !== "publishing" ||
                        job.operation.type !== "edit" ||
                        result.publishingGrant.action !== "edit" ||
                        result.publishingGrant.postNo !== job.operation.postNo ||
                        result.publishingGrant.actorId !== job.actorId ||
                        result.publishingGrant.channelId !== job.native.channelId ||
                        result.publishingGrant.botId !== input.context?.botId ||
                        result.publishingGrant.source?.type !== "dashboard-configuration" ||
                        result.publishingGrant.source.family !== "publishing" ||
                        result.publishingGrant.source.jobId !== job.id ||
                        result.publishingGrant.source.createdAt !== job.createdAt
                    )
                        return yield* Effect.fail(new DashboardConfigurationError({ stage: "binding" }))
                    const grant = result.publishingGrant
                    yield* performPublishingGrant(
                        publishing,
                        serverId,
                        grant.actorId,
                        client,
                        grant,
                        undefined,
                        undefined,
                        () =>
                            nativeProof(config, client, job).pipe(
                                Effect.map((proof) => ({
                                    originServerId: proof.originServerId!,
                                    jobId: job.id,
                                    actorId: job.actorId,
                                    managerAuthorized: proof.managerAuthorized,
                                    observedAt: proof.observedAt,
                                    botId: grant.botId,
                                    channelId: grant.channelId,
                                })),
                            ),
                    )
                }
                if (result.grant) {
                    if (
                        !publishing ||
                        result.job.state !== "applied" ||
                        job.family !== "events" ||
                        !("eventNo" in job.operation) ||
                        !["publish", "calendar", "content", "capacity", "reminders", "template", "move"].includes(
                            job.operation.type,
                        ) ||
                        result.grant.consumer?.type !== "event" ||
                        result.grant.consumer.purpose !== "card" ||
                        result.grant.consumer.revision !==
                            job.operation.expectedRevision + (job.operation.type === "publish" ? 0 : 1) ||
                        result.grant.consumer.eventNo !== job.operation.eventNo ||
                        result.grant.actorId !== input.context?.actor.userId ||
                        (result.grant.channelId !== job.native.channelId &&
                            (yield* readChannelParent(client, result.grant.channelId)) !== job.native.channelId) ||
                        result.grant.botId !== input.context?.botId ||
                        result.grant.source?.type !== "dashboard-configuration" ||
                        result.grant.source.jobId !== job.id ||
                        result.grant.source.createdAt !== job.createdAt
                    )
                        return yield* Effect.fail(new DashboardConfigurationError({ stage: "binding" }))
                    const grant = result.grant
                    const delivered = yield* performPublishingGrant(
                        publishing,
                        serverId,
                        grant.actorId,
                        client,
                        grant,
                        () =>
                            readEventsContext(client, serverId, grant.actorId, grant.channelId, {
                                staff: true,
                                write: true,
                                hasEmbed: !!grant.content.embed,
                                forum: "post",
                            }),
                        undefined,
                        () =>
                            nativeProof(config, client, job).pipe(
                                Effect.map((proof) => ({
                                    originServerId: proof.originServerId!,
                                    jobId: job.id,
                                    actorId: job.actorId,
                                    managerAuthorized: proof.managerAuthorized,
                                    observedAt: proof.observedAt,
                                    botId: grant.botId,
                                    channelId: grant.channelId,
                                })),
                            ),
                    )
                    if (grant.action === "send" && delivered.outcome === "sent" && delivered.messageId) {
                        const cardChannelId = delivered.threadId ?? grant.channelId
                        yield* seedEventReactions(client, { id: delivered.messageId, channelId: cardChannelId })
                        rememberEventCard(client, serverId, {
                            eventNo: grant.consumer.eventNo,
                            channelId: job.native.channelId ?? grant.channelId,
                            cardChannelId,
                            messageId: delivered.messageId,
                        })
                    }
                }
            }).pipe(
                Effect.catchCause((cause) => {
                    if (Cause.hasInterrupts(cause)) return Effect.failCause(cause)
                    const undo = pendingUndo
                    pendingUndo = undefined
                    const failJob = jobFix(client, serverId, job, cause).pipe(
                        Effect.flatMap((fix) =>
                            request("/dashboard-configuration/fail", { serverId, jobId: job.id, ...fix }),
                        ),
                        Effect.ignore,
                    )
                    if (!undo) return failJob
                    return failJob.pipe(
                        Effect.andThen(request("/dashboard-configuration/claim", { serverId, jobId: job.id })),
                        Effect.flatMap(
                            Schema.decodeUnknownEffect(DashboardConfigurationClaim, { onExcessProperty: "error" }),
                        ),
                        Effect.flatMap((checked) =>
                            checked.job.state === "failed" || checked.job.state === "conflict" ? undo : Effect.void,
                        ),
                        Effect.catch(() => Effect.void),
                    )
                }),
            )
        }
        return dashboardPage(ready.jobs)
    })
}
