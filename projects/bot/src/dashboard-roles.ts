import {
    DashboardPublishingReserveResult,
    DashboardRoleCompleteResult,
    DashboardRoleExecuteResult,
    DashboardRoleReadyResult,
    type DashboardRoleJob,
} from "@neonflux/contracts/dashboard"
import type { ServiceDashboardWork } from "@neonflux/contracts/service"
import { Permissions, type Client } from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Data, Effect, Queue, Schema, Struct } from "effect"
import type { BotConfig } from "./config.ts"
import { createBackendRequest, refusedReason } from "./backend-http.ts"
import { readRoleAuthority, RolePermissionError, rolePermissionFix } from "./role-permissions.ts"
import { causeFix } from "./permission-fix.ts"
import { backgroundRoleWork, roleSnapshots, syncPanelReactions } from "./roles.ts"
import { createRolesStore, rolesErrorMessage, RolesStoreError } from "./roles-store.ts"
import { withdrawAutoroleRevisions, withdrawPanelRevisions } from "./role-management.ts"
import { moderationActor } from "./moderation.ts"
import { readSafetyAuthority } from "./safety-permissions.ts"
import type { RolesPanel } from "@neonflux/contracts/roles"
import { readPublishingAuthority } from "./publishing-permissions.ts"
import { performPublishingGrant } from "./publishing.ts"
import type { PublishingStore } from "./publishing-store.ts"
import { isDeepStrictEqual } from "node:util"
import { processDashboardMessagesPass } from "./dashboard-messages.ts"
import { processDashboardMetadataPass } from "./dashboard-metadata.ts"
import { processDashboardConfigurationPass, readDashboardHumanIdentity } from "./dashboard-configuration.ts"
import { warnFailure } from "./contained.ts"

// The bot reads only the grant. A reserved attempt is never sent again
const reserveResult = DashboardPublishingReserveResult.mapFields(Struct.pick(["grant"]))
export class DashboardRoleError extends Data.TaggedError("DashboardRoleError")<{
    readonly stage: "authority" | "owner-admin" | "destination" | "result"
}> {}
const isWithdrawalJob = (job: DashboardRoleJob) =>
    job.operation.type === "panel-retire" ||
    job.operation.type === "panel-delete" ||
    job.operation.type === "autorole-retire"
const activeWithdrawals = new Set<string>()

function runDashboardWithdrawal(config: BotConfig, client: Client, job: DashboardRoleJob) {
    return Effect.gen(function* () {
        if (!config.backend || activeWithdrawals.has(job.id)) return
        const backend = config.backend,
            request = createBackendRequest(backend),
            serverId = config.serverId
        activeWithdrawals.add(job.id)
        const work = Effect.gen(function* () {
            const authority = yield* readSafetyAuthority(client, serverId, job.actorId)
            if (!authority.isOwner && !authority.isAdmin) {
                yield* request("/dashboard-roles/fail", {
                    serverId,
                    jobId: job.id,
                    reason: "Only the server owner or an Administrator can retire or delete role panels and autorole",
                }).pipe(Effect.catch(() => Effect.void))
                return
            }
            const actor = moderationActor(authority),
                rolesStore = createRolesStore(backend),
                now = yield* Clock.currentTimeMillis,
                sourceId = String(BigInt(now) * 1000n + BigInt(Math.floor(Math.random() * 1000))),
                source = { sourceId, createdAt: now }
            let withdrawn
            if (job.operation.type === "panel-retire" || job.operation.type === "panel-delete") {
                const found = yield* rolesStore.query({
                    serverId,
                    actor,
                    operation: { type: "panel-show", name: job.operation.name },
                })
                if (found.type !== "panel") return yield* Effect.fail(new DashboardRoleError({ stage: "result" }))
                withdrawn = yield* withdrawPanelRevisions(
                    rolesStore,
                    serverId,
                    client,
                    actor,
                    source,
                    found.panel,
                    job.operation.type === "panel-delete" ? true : undefined,
                    "dashboard",
                )
            } else {
                withdrawn = yield* withdrawAutoroleRevisions(rolesStore, serverId, client, actor, source, "dashboard")
            }
            if (withdrawn?.withdrawal.status === "complete") {
                yield* request("/dashboard-roles/complete", { serverId, jobId: job.id }).pipe(
                    Effect.flatMap(Schema.decodeUnknownEffect(DashboardRoleCompleteResult)),
                )
                return
            }
            const reason = !withdrawn
                ? "Role removal could not start. Try again"
                : withdrawn.withdrawal.status === "blocked"
                  ? "Some role removals were blocked by permissions or unconfirmed changes. Click Continue removal to resume"
                  : `Role removal did not finish (${withdrawn.withdrawal.remainingAtLeast}${withdrawn.withdrawal.hasMore ? "+" : ""} remaining). Click Continue removal to resume`
            yield* request("/dashboard-roles/fail", { serverId, jobId: job.id, reason }).pipe(
                Effect.catch(() => Effect.void),
            )
        }).pipe(
            Effect.catchCause((cause) =>
                Cause.hasInterrupts(cause)
                    ? Effect.failCause(cause)
                    : request("/dashboard-roles/fail", {
                          serverId,
                          jobId: job.id,
                          ...causeFix(cause, undefined, (error) =>
                              error instanceof RolesStoreError
                                  ? rolesErrorMessage(error)
                                  : error instanceof RolePermissionError
                                    ? rolePermissionFix(error)
                                    : refusedReason(error as { code?: string; reason?: string }),
                          ),
                      }).pipe(Effect.catch(() => Effect.void)),
            ),
            Effect.ensuring(
                Effect.sync(() => {
                    activeWithdrawals.delete(job.id)
                }),
            ),
        )
        yield* backgroundRoleWork(client, serverId, work)
    })
}
export type DashboardPanelPublisher = (job: DashboardRoleJob) => Effect.Effect<unknown, unknown>
/** Updates the reactions of a panel the website changed. The bot passes one that also reports the cleared emojis with a reaction check */
export type DashboardPanelSync = (panel: RolesPanel) => Effect.Effect<unknown, unknown>
const ownReactions =
    (client: Client): DashboardPanelSync =>
    (panel) =>
        syncPanelReactions(client, panel)
// The change is saved, so a failed reaction update leaves the panel's reactions to update, which the next reaction on the
// panel or !roles reactions finishes
const syncSaved = (sync: DashboardPanelSync, panel: RolesPanel) =>
    sync(panel).pipe(
        Effect.catchCause((cause) =>
            Cause.hasInterrupts(cause)
                ? Effect.failCause(cause)
                : warnFailure(`Reactions of role panel ${panel.name} are not updated yet`, cause),
        ),
    )
function processDashboardRolesPass(
    config: BotConfig,
    client: Client,
    publish?: DashboardPanelPublisher,
    sync: DashboardPanelSync = ownReactions(client),
) {
    return Effect.gen(function* () {
        if (!config.backend) return
        const request = createBackendRequest(config.backend),
            serverId = config.serverId
        const ready = yield* request("/dashboard-roles/ready", { serverId }).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(DashboardRoleReadyResult, { onExcessProperty: "error" })),
        )
        for (const job of ready.jobs) {
            yield* Effect.gen(function* () {
                if ((yield* Clock.currentTimeMillis) >= job.expiresAt) return
                if (job.state === "configured") {
                    if (isWithdrawalJob(job)) yield* runDashboardWithdrawal(config, client, job)
                    else if (publish) yield* publish(job)
                    return
                }
                if (job.state !== "queued") return
                const op = job.operation
                const roleIds =
                    op.type === "settings"
                        ? [
                              ...new Set([
                                  ...(op.patch.autoroleIds ?? []),
                                  ...(op.patch.reservations ?? []).flatMap((row) => row.roleIds),
                              ]),
                          ]
                        : op.type === "panel-create"
                          ? op.mappings.map((mapping) => mapping.roleId)
                          : op.type === "panel-update"
                            ? (op.patch.mappings?.map((mapping) => mapping.roleId) ?? [])
                            : []
                const authority = yield* readRoleAuthority(client, serverId, job.actorId, {
                    configuration: true,
                    roleIds,
                    readOnly: !roleIds.length,
                })
                yield* readDashboardHumanIdentity(client, job.actorId)
                const bits = client.permissions.calculate({
                    guild: authority.guild,
                    member: authority.actor,
                    roles: authority.roles,
                })
                const adminAuthorized = authority.isOwner || (bits & Permissions.Administrator) !== 0n
                const managerAuthorized = adminAuthorized || (bits & Permissions.ManageGuild) !== 0n
                if (!managerAuthorized) return yield* Effect.fail(new DashboardRoleError({ stage: "authority" }))
                if (isWithdrawalJob(job) && !adminAuthorized)
                    return yield* Effect.fail(new DashboardRoleError({ stage: "owner-admin" }))
                const roles = roleSnapshots(authority)
                if (job.publication) {
                    const channel = yield* client.channels.fetch(job.publication.channelId, { timeoutMs: 5000 })
                    if (channel.guildId !== serverId)
                        return yield* Effect.fail(new DashboardRoleError({ stage: "destination" }))
                }
                const executed = yield* request("/dashboard-roles/execute", {
                    serverId,
                    originServerId: serverId,
                    jobId: job.id,
                    actorId: job.actorId,
                    managerAuthorized,
                    adminAuthorized,
                    observedAt: yield* Clock.currentTimeMillis,
                    roles,
                }).pipe(
                    Effect.flatMap(
                        Schema.decodeUnknownEffect(DashboardRoleExecuteResult, { onExcessProperty: "error" }),
                    ),
                )
                const current = executed.job
                if (
                    current.id !== job.id ||
                    current.actorId !== job.actorId ||
                    !isDeepStrictEqual(current.operation, job.operation)
                )
                    return yield* Effect.fail(new DashboardRoleError({ stage: "result" }))
                // A panel that changed under its posted message clears the reactions whose meaning changed right away
                if (
                    op.type === "panel-update" &&
                    op.inPlace &&
                    executed.result &&
                    !executed.result.duplicate &&
                    executed.result.type === "panel"
                )
                    yield* syncSaved(sync, executed.result.panel)
                if (current.state === "configured") {
                    if (isWithdrawalJob(current)) yield* runDashboardWithdrawal(config, client, current)
                    else if (publish) yield* publish(current)
                }
            }).pipe(
                Effect.catchCause((cause) =>
                    Cause.hasInterrupts(cause)
                        ? Effect.failCause(cause)
                        : request("/dashboard-roles/fail", {
                              serverId,
                              jobId: job.id,
                              ...causeFix(cause, job.publication?.channelId, (error) =>
                                  error instanceof DashboardRoleError && error.stage === "owner-admin"
                                      ? "Only the server owner or an Administrator can retire or delete role panels and autorole"
                                      : error instanceof RolePermissionError
                                        ? rolePermissionFix(error)
                                        : refusedReason(error as { code?: string; reason?: string }),
                              ),
                          }).pipe(Effect.catch(() => Effect.void)),
                ),
            )
        }
    })
}
export function createDashboardPanelPublisher(
    config: BotConfig,
    client: Client,
    publishing: PublishingStore,
    sync: DashboardPanelSync = ownReactions(client),
): DashboardPanelPublisher {
    return (job) =>
        Effect.gen(function* () {
            if (!config.backend || !job.publication) return
            const request = createBackendRequest(config.backend),
                serverId = config.serverId
            const fresh = () =>
                Effect.gen(function* () {
                    const authority = yield* readPublishingAuthority(
                        client,
                        serverId,
                        job.actorId,
                        job.publication!.channelId,
                        !!job.publication!.content.embed,
                        false,
                        true,
                    )
                    const bits = client.permissions.calculate({
                        guild: authority.guild,
                        member: authority.actor,
                        roles: authority.roles,
                    })
                    return {
                        authority,
                        dashboardContext: {
                            originServerId: serverId,
                            jobId: job.id,
                            actorId: job.actorId,
                            managerAuthorized:
                                authority.isOwner ||
                                (bits & (Permissions.Administrator | Permissions.ManageGuild)) !== 0n,
                            observedAt: yield* Clock.currentTimeMillis,
                            botId: authority.botId,
                            channelId: job.publication!.channelId,
                        },
                    }
                })
            const initial = yield* fresh()
            const reserved = yield* request("/dashboard-roles/reserve", { serverId, ...initial.dashboardContext }).pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(reserveResult)),
            )
            if (reserved.grant) {
                yield* performPublishingGrant(
                    publishing,
                    serverId,
                    job.actorId,
                    client,
                    reserved.grant,
                    undefined,
                    fresh,
                )
            }
            const completion = yield* request("/dashboard-roles/complete", { serverId, jobId: job.id }).pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(DashboardRoleCompleteResult)),
            )
            if (
                completion.job.state === "applied" &&
                completion.result &&
                !completion.result.duplicate &&
                completion.result.type === "panel"
            ) {
                // The bot's own reactions are a convenience, never a role grant or binding proof
                yield* syncSaved(sync, completion.result.panel)
            }
        })
}
/** memberRequests runs the role picker's member requests, which share the dashboard job tables and so the dashboard wake */
export function startDashboardRolesWorker(
    config: BotConfig,
    client: Client,
    publish?: DashboardPanelPublisher,
    publishing?: PublishingStore,
    memberRequests?: Effect.Effect<void, unknown>,
    setupChecks?: Effect.Effect<void, unknown>,
    privateChecks?: Effect.Effect<void, unknown>,
    backupJobs?: Effect.Effect<void, unknown>,
    showcaseRequests?: Effect.Effect<void, unknown>,
    profileRequests?: Effect.Effect<void, unknown>,
    structureJobs?: Effect.Effect<void, unknown>,
    syncPanel?: DashboardPanelSync,
    runtimeReloads?: Effect.Effect<void, unknown>,
    voiceRequests?: Effect.Effect<void, unknown>,
    mcpReads?: Effect.Effect<void, unknown>,
    catalogReads?: Effect.Effect<void, unknown>,
) {
    return Effect.gen(function* () {
        // The passes the wakes since the last run asked for. A wake that names none runs every pass
        let pending: Set<ServiceDashboardWork> | "all" = new Set()
        const queue = yield* Queue.make<void>({ capacity: 1, strategy: "dropping" })
        const notify = (passes?: readonly ServiceDashboardWork[]) =>
            Effect.sync(() => {
                pending = !passes || pending === "all" ? "all" : new Set([...pending, ...passes])
            }).pipe(Effect.andThen(Queue.offer(queue, undefined)), Effect.asVoid)
        yield* Effect.gen(function* () {
            for (;;) {
                yield* Queue.take(queue)
                const run = pending,
                    has = (pass: ServiceDashboardWork) => run === "all" || run.has(pass)
                pending = new Set()
                yield* Effect.gen(function* () {
                    if (has("roles")) yield* processDashboardRolesPass(config, client, publish, syncPanel)
                    if (has("metadata")) yield* processDashboardMetadataPass(config, client)
                    if (has("configuration")) yield* processDashboardConfigurationPass(config, client, publishing)
                    if (publishing && has("messages")) yield* processDashboardMessagesPass(config, client, publishing)
                }).pipe(
                    Effect.catchCause((cause) =>
                        Cause.hasInterrupts(cause)
                            ? Effect.failCause(cause)
                            : warnFailure("Dashboard configuration paused", cause),
                    ),
                )
                // A failing manager pass never holds back member requests
                if (memberRequests && has("rolepicker"))
                    yield* memberRequests.pipe(
                        Effect.catchCause((cause) =>
                            Cause.hasInterrupts(cause)
                                ? Effect.failCause(cause)
                                : warnFailure("Role picker requests paused", cause),
                        ),
                    )
                if (setupChecks && has("setup"))
                    yield* setupChecks.pipe(
                        Effect.catchCause((cause) =>
                            Cause.hasInterrupts(cause)
                                ? Effect.failCause(cause)
                                : warnFailure("Dashboard permission check paused", cause),
                        ),
                    )
                if (privateChecks && has("private"))
                    yield* privateChecks.pipe(
                        Effect.catchCause((cause) =>
                            Cause.hasInterrupts(cause)
                                ? Effect.failCause(cause)
                                : warnFailure("Private case access checks paused", cause),
                        ),
                    )
                if (backupJobs && has("preview"))
                    yield* backupJobs.pipe(
                        Effect.catchCause((cause) =>
                            Cause.hasInterrupts(cause)
                                ? Effect.failCause(cause)
                                : warnFailure("Backup refresh and restore paused", cause),
                        ),
                    )
                if (showcaseRequests && has("showcase"))
                    yield* showcaseRequests.pipe(
                        Effect.catchCause((cause) =>
                            Cause.hasInterrupts(cause)
                                ? Effect.failCause(cause)
                                : warnFailure("Showcase requests paused", cause),
                        ),
                    )
                if (profileRequests && has("profile"))
                    yield* profileRequests.pipe(
                        Effect.catchCause((cause) =>
                            Cause.hasInterrupts(cause)
                                ? Effect.failCause(cause)
                                : warnFailure("Profile requests paused", cause),
                        ),
                    )
                if (voiceRequests && has("voice"))
                    yield* voiceRequests.pipe(
                        Effect.catchCause((cause) =>
                            Cause.hasInterrupts(cause)
                                ? Effect.failCause(cause)
                                : warnFailure("Voice room requests paused", cause),
                        ),
                    )
                if (structureJobs && has("structure"))
                    yield* structureJobs.pipe(
                        Effect.catchCause((cause) =>
                            Cause.hasInterrupts(cause)
                                ? Effect.failCause(cause)
                                : warnFailure("Server structure requests paused", cause),
                        ),
                    )
                if (runtimeReloads && has("reload"))
                    yield* runtimeReloads.pipe(
                        Effect.catchCause((cause) =>
                            Cause.hasInterrupts(cause)
                                ? Effect.failCause(cause)
                                : warnFailure("Runtime cache reload paused", cause),
                        ),
                    )
                if (mcpReads && has("mcp"))
                    yield* mcpReads.pipe(
                        Effect.catchCause((cause) =>
                            Cause.hasInterrupts(cause)
                                ? Effect.failCause(cause)
                                : warnFailure("MCP channel reads paused", cause),
                        ),
                    )
                if (catalogReads && has("catalog"))
                    yield* catalogReads.pipe(
                        Effect.catchCause((cause) =>
                            Cause.hasInterrupts(cause)
                                ? Effect.failCause(cause)
                                : warnFailure("Dashboard catalog reads paused", cause),
                        ),
                    )
            }
        }).pipe(Effect.forkScoped({ startImmediately: true }))
        // The work dispatcher wakes this worker when the backend holds dashboard jobs for this server, naming the passes with work
        return { notify }
    })
}
