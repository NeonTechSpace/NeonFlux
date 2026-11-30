import type { EventsCalendar } from "@neonflux/contracts/events"
import type { SchedulesCalendar } from "@neonflux/contracts/schedules"
import type { RolesRoleSnapshot } from "@neonflux/contracts/shared"
import {
    DashboardConfigurationClaim,
    DashboardConfigurationExecuteResult,
    DashboardConfigurationReadyResult,
} from "@neonflux/contracts/dashboard"
import type * as D from "@neonflux/contracts/dashboard"
import { Permissions, type Client } from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Data, Effect, Schema } from "effect"
import { isDeepStrictEqual } from "node:util"
import type { BotConfig } from "./config.ts"
import { createBackendRequest, refusedReason } from "./backend-http.ts"
import {
    readChannels,
    readSafetyAuthority,
    readNativeAccount,
    nativeBotAccount,
    nativeHumanAccount,
} from "./safety-permissions.ts"
import { readCleanupContext } from "./cleanup-permissions.ts"
import { readRoleAuthority } from "./role-permissions.ts"
import { readTicketAuthority } from "./ticket-permissions.ts"
import { postChannel, readEventsContext } from "./publishing-permissions.ts"
import { readSchedulesContext } from "./schedule-permissions.ts"
import { readWelcomeDestination } from "./welcome-permissions.ts"
import { roleSnapshots } from "./roles.ts"
import { moderationActor } from "./moderation.ts"
import { createEventCalendar } from "./event-calendar.ts"
import { createScheduleCalendar } from "./schedule-calendar.ts"
import type { PublishingStore } from "./publishing-store.ts"
import { performPublishingGrant } from "./publishing.ts"
import { applyNativeNickname, createGeneralSettingsStore } from "./general-settings.ts"
import { finishVoiceDashboardJob, prepareVoiceDashboardJob, VoiceDashboardError } from "./voice-management.ts"
import { rolePickerDisplay } from "./rolepicker-store.ts"
import { prepareSidebarDashboardJob, sidebarJobFix } from "./sidebar-management.ts"
import { prepareMemberListDashboardJob } from "./memberlist-management.ts"
import { prepareAlertsDashboardJob } from "./alerts-management.ts"
import { AntiNukeHandlingError, prepareAntiNukeDashboardJob } from "./antinuke-management.ts"
import { createAntiNukeStore } from "./antinuke-store.ts"
import { LockdownHandlingError, prepareLockdownDashboardJob } from "./lockdown-management.ts"
import { JailDashboardError, prepareJailDashboardJob } from "./jail-management.ts"
import { ticketPanelIndexes } from "./ticket-panels.ts"
import { causeFix } from "./permission-fix.ts"
import { readChannelParent } from "./channel-parents.ts"
import { ensureSuggestionTags, readSuggestionForum, SuggestionTagError } from "./suggestion-forum.ts"
import { forgetEventCards, rememberEventCard, seedEventReactions } from "./event-reactions.ts"
import { rememberLfgChannel } from "./lfg-worker.ts"
import { reloadServerRuntime } from "./runtime-reload.ts"

export class DashboardConfigurationError extends Data.TaggedError("DashboardConfigurationError")<{
    readonly stage: "identity" | "reference" | "bot" | "authority" | "owner-admin" | "result" | "binding"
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
            throw new Error("Dashboard calendar must start in the future")
    }
    return calendar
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
        }
        if (job.family === "tickets") {
            const proof = yield* readTicketAuthority(client, serverId, job.actorId, {
                ...(target.parentId ? { parentId: target.parentId } : {}),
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
        const channelIds = [
            ...new Set([
                ...(target.channelIds ?? []),
                ...(target.channelId ? [target.channelId] : []),
                ...(target.parentId ? [target.parentId] : []),
            ]),
        ]
        const channels = yield* readChannels(client, serverId, channelIds)
        for (const [index, channelId] of channelIds.entries()) {
            const channel = channels[index]!
            if (
                channel.id !== channelId ||
                channel.guildId !== serverId ||
                (channelId === levelUpId && !postChannel(channel, false))
            )
                return yield* Effect.fail(new DashboardConfigurationError({ stage: "reference" }))
            references.push({ id: channelId, type: "channel", serverId, exists: true })
        }
        // A lockdown needs what !lockdown needs of the same member, so the website promises no more than chat allows
        const lockdownFamily = job.family === "lockdown"
        const authority = yield* readSafetyAuthority(
            client,
            serverId,
            job.actorId,
            lockdownFamily ? { permission: Permissions.ManageRoles } : {},
        )
        if (lockdownFamily && !authority.nativePermissionAuthorized)
            return yield* Effect.fail(new LockdownHandlingError({ problem: "A lockdown needs Manage roles" }))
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
        for (const roleId of target.roleIds ?? [])
            references.push({
                id: roleId,
                type: "role",
                serverId,
                exists: authority.roles.some((role) => role.id === roleId && role.guildId === serverId),
            })
        const observedAt = yield* Clock.currentTimeMillis
        const calendar = resolveCalendar(job, observedAt)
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
    (job.family === "alerts" && job.operation.type === "invite-revoke") ||
    (job.family === "antinuke" && job.operation.type === "restore") ||
    (job.family === "jail" && job.operation.type === "setup")

/** The fix a failed job reports when the bot knows it */
const tagFix = (cause: Cause.Cause<unknown>) =>
    causeFix(cause, undefined, (error) =>
        error instanceof DashboardConfigurationError && error.stage === "owner-admin"
            ? "Only the server owner or an Administrator can make this change"
            : error instanceof JailDashboardError ||
                error instanceof AntiNukeHandlingError ||
                error instanceof LockdownHandlingError ||
                error instanceof VoiceDashboardError
              ? error.problem
              : error instanceof SuggestionTagError
                ? error.fix.replace(/<#\d+>/g, "the forum")
                : (sidebarJobFix(error) ?? refusedReason(error as { code?: string; reason?: string })),
    )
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
        for (const job of ready.jobs)
            yield* Effect.gen(function* () {
                if (job.state !== "queued" || (yield* Clock.currentTimeMillis) >= job.expiresAt) return
                const input = yield* nativeProof(config, client, job)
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
                const native = voice ?? sidebar ?? alerts ?? lockdown ?? antiNuke ?? jail
                const executePayload = {
                    ...input,
                    ...(claim?.claimToken ? { claimToken: claim.claimToken } : {}),
                    ...(native?.context ? { context: native.context } : {}),
                }
                const result = yield* request("/dashboard-configuration/execute", executePayload).pipe(
                    Effect.flatMap(
                        Schema.decodeUnknownEffect(DashboardConfigurationExecuteResult, { onExcessProperty: "error" }),
                    ),
                    Effect.tapError(() => native?.undo ?? Effect.void),
                )
                if (voice) yield* finishVoiceDashboardJob(serverId, result.job.state, voice)
                else if (native && result.job.state !== "applied") yield* native.undo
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
                // A deleted ticket category's panel goes with it, as in chat: its message once and its entry in the panel index
                if (job.family === "tickets" && result.job.state === "applied" && result.ticketPanel) {
                    const panel = result.ticketPanel
                    yield* client.messages
                        .delete({ id: panel.messageId, channelId: panel.channelId }, { timeoutMs: 5000 })
                        .pipe(Effect.ignore)
                    yield* ticketPanelIndexes.get(serverId)?.removed(panel) ?? Effect.void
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
                // The backend recorded the desired nickname, so the bot applies it as itself and reports what Fluxer kept
                if (job.family === "nickname" && result.job.state === "applied") {
                    const nickname = job.operation.type === "set" ? job.operation.nickname : null
                    yield* createGeneralSettingsStore(config.backend!, serverId).recordNickname(
                        job.expectedConfigRevision + 1,
                        nickname,
                        yield* applyNativeNickname(client, serverId, nickname),
                    )
                }
                if (result.grant) {
                    if (
                        !publishing ||
                        result.job.state !== "applied" ||
                        job.family !== "events" ||
                        !("eventNo" in job.operation) ||
                        !["publish", "calendar", "content", "capacity", "reminders", "template"].includes(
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
                Effect.catchCause((cause) =>
                    Cause.hasInterrupts(cause)
                        ? Effect.failCause(cause)
                        : request("/dashboard-configuration/fail", { serverId, jobId: job.id, ...tagFix(cause) }).pipe(
                              Effect.catch(() => Effect.void),
                          ),
                ),
            )
    })
}
