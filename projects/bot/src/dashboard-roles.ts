import {
    DashboardPublishingReserveResult,
    DashboardRoleCompleteResult,
    DashboardRoleExecuteResult,
    DashboardRoleReadyResult,
    type DashboardRoleJob,
} from "@neonflux/contracts/dashboard"
import type { ServiceDashboardWork } from "@neonflux/contracts/service"
import { Permissions, type Client } from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Data, Effect, Schema, Struct } from "effect"
import type { BotConfig } from "./config.ts"
import { createBackendRequest, refusedReason } from "./backend-http.ts"
import { readRoleAuthority, RolePermissionError, rolePermissionFix } from "./role-permissions.ts"
import { causeFix } from "./permission-fix.ts"
import { channelFix } from "./dashboard-fix.ts"
import { backgroundRoleWork, roleSnapshots, syncPanelReactions } from "./roles.ts"
import { createRolesStore, rolesErrorMessage, RolesStoreError } from "./roles-store.ts"
import {
    deletePanelMessage,
    furtherSource,
    withdrawalGoesOn,
    withdrawAutoroleRevisions,
    withdrawPanelRevisions,
} from "./role-management.ts"
import { moderationActor } from "./moderation.ts"
import { readSafetyAuthority, shareServerReads } from "./safety-permissions.ts"
import type { RolesPanel } from "@neonflux/contracts/roles"
import { readPublishingAuthority } from "./publishing-permissions.ts"
import { performPublishingGrant } from "./publishing.ts"
import type { PublishingStore } from "./publishing-store.ts"
import { isDeepStrictEqual } from "node:util"
import { processDashboardMessagesPass } from "./dashboard-messages.ts"
import { startSignalledWorker } from "./signalled-worker.ts"
import { processDashboardMetadataPass } from "./dashboard-metadata.ts"
import { processDashboardConfigurationPass, readDashboardHumanIdentity } from "./dashboard-configuration.ts"
import { dashboardPage } from "./signalled-worker.ts"
import { workMinGapMs } from "./work-dispatcher.ts"
import { contained, warnFailure } from "./contained.ts"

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

/**
 * Takes back the roles of a panel or of autorole for the website. A long removal goes on in further runs behind the server's other role work,
 * and each tells the backend that it still works, with how many roles are done
 */
function runDashboardWithdrawal(
    config: BotConfig,
    client: Client,
    job: DashboardRoleJob,
    settled = 0,
): Effect.Effect<void> {
    return Effect.gen(function* () {
        if (!config.backend || (!settled && activeWithdrawals.has(job.id))) return
        const backend = config.backend,
            request = createBackendRequest(backend),
            serverId = config.serverId
        let goesOn = false
        const progress = (done: number) =>
            request("/dashboard-roles/progress", { serverId, jobId: job.id, done }).pipe(
                Effect.catch((error) => warnFailure("The website could not be told how far a role removal is", error)),
            )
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
                source = yield* furtherSource
            let withdrawn, panel: RolesPanel | undefined
            if (job.operation.type === "panel-retire" || job.operation.type === "panel-delete") {
                const found = yield* rolesStore.query({
                    serverId,
                    actor,
                    operation: { type: "panel-show", name: job.operation.name },
                })
                if (found.type !== "panel") return yield* Effect.fail(new DashboardRoleError({ stage: "result" }))
                panel = found.panel
                withdrawn = yield* withdrawPanelRevisions(
                    rolesStore,
                    serverId,
                    client,
                    actor,
                    source,
                    panel,
                    job.operation.type === "panel-delete" ? true : undefined,
                    "dashboard",
                )
            } else {
                withdrawn = yield* withdrawAutoroleRevisions(rolesStore, serverId, client, actor, source, "dashboard")
            }
            if (withdrawn && withdrawalGoesOn(withdrawn)) {
                const done = settled + withdrawn.settledTargets
                yield* progress(done)
                goesOn = true
                return yield* runDashboardWithdrawal(config, client, job, done)
            }
            if (withdrawn?.withdrawal.status === "complete") {
                if (panel && withdrawn.withdrawal.deletePanel) yield* deletePanelMessage(client, panel)
                yield* request("/dashboard-roles/complete", { serverId, jobId: job.id }).pipe(
                    Effect.flatMap(Schema.decodeUnknownEffect(DashboardRoleCompleteResult)),
                )
                return
            }
            const reason = !withdrawn
                ? "Role removal could not start. Try again"
                : withdrawn.withdrawal.status === "blocked"
                  ? "Some roles could not be taken back, because NeonFlux lacks a permission or an earlier change is not confirmed. !recovery names what to check. Then select Continue"
                  : `At least ${withdrawn.withdrawal.remainingAtLeast} roles are left. Select Continue to go on`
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
                    if (!goesOn) activeWithdrawals.delete(job.id)
                }),
            ),
        )
        // Other role work may go first, so the page hears at once that the removal is on its way
        if (!settled) yield* progress(0)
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
/** Beside the dashboard worker, since a panel with many emojis takes seconds and other changes of the server would wait for them */
const syncSaved = (client: Client, sync: DashboardPanelSync, panel: RolesPanel) =>
    client.schedule(contained(sync(panel), `Reactions of role panel ${panel.name} are not updated yet`))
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
                const [authority] = yield* Effect.all(
                    [
                        readRoleAuthority(client, serverId, job.actorId, {
                            configuration: true,
                            roleIds,
                            // The page sends whole lists. A role deleted since is let through, and the backend refuses it where it is new
                            listed: roleIds,
                            readOnly: !roleIds.length,
                        }).pipe(shareServerReads),
                        readDashboardHumanIdentity(client, job.actorId),
                    ],
                    { concurrency: 2 },
                )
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
                    yield* syncSaved(client, sync, executed.result.panel)
                if (current.state === "configured") {
                    if (isWithdrawalJob(current)) yield* runDashboardWithdrawal(config, client, current)
                    else if (publish) yield* publish(current)
                }
            }).pipe(
                Effect.catchCause((cause) =>
                    Cause.hasInterrupts(cause)
                        ? Effect.failCause(cause)
                        : Effect.gen(function* () {
                              const { channelId, content } = job.publication ?? {}
                              const known = causeFix(cause, channelId, (error) =>
                                  error instanceof DashboardRoleError && error.stage === "owner-admin"
                                      ? "Only the server owner or an Administrator can retire or delete role panels and autorole"
                                      : error instanceof RolePermissionError
                                        ? rolePermissionFix(error)
                                        : refusedReason(error as { code?: string; reason?: string }),
                              )
                              // What a posted panel needs, the same as the publisher asks for
                              const reason =
                                  known.reason ??
                                  (channelId
                                      ? yield* channelFix(client, serverId, job.actorId, channelId, {
                                            permissions:
                                                Permissions.ViewChannel |
                                                Permissions.SendMessages |
                                                Permissions.AddReactions |
                                                Permissions.ReadMessageHistory |
                                                (content?.embed ? Permissions.EmbedLinks : 0n),
                                        })
                                      : undefined)
                              // Nobody could find out later why a change without a reason did not work
                              if (!reason) yield* warnFailure("A role change of the website did not work", cause)
                              yield* request("/dashboard-roles/fail", {
                                  serverId,
                                  jobId: job.id,
                                  ...(reason ? { reason } : {}),
                              })
                          }).pipe(Effect.catch(() => Effect.void)),
                ),
            )
        }
        return dashboardPage(ready.jobs)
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
                yield* syncSaved(client, sync, completion.result.panel)
            }
        })
}
type DashboardPass = Effect.Effect<string | void, unknown>
const dashboardRounds = 4

/** memberRequests runs the role picker's member requests, which share the dashboard job tables and so the dashboard wake */
export function startDashboardRolesWorker(
    config: BotConfig,
    client: Client,
    publish?: DashboardPanelPublisher,
    publishing?: PublishingStore,
    memberRequests?: DashboardPass,
    setupChecks?: DashboardPass,
    privateChecks?: DashboardPass,
    backupJobs?: DashboardPass,
    showcaseRequests?: DashboardPass,
    profileRequests?: DashboardPass,
    structureJobs?: DashboardPass,
    syncPanel?: DashboardPanelSync,
    runtimeReloads?: DashboardPass,
    voiceRequests?: DashboardPass,
    mcpReads?: DashboardPass,
    catalogReads?: DashboardPass,
    memberSearches?: DashboardPass,
    verificationDesk?: DashboardPass,
) {
    return Effect.gen(function* () {
        // The passes the wakes since the last run asked for. A wake that names none runs every pass
        let pending: Set<ServiceDashboardWork> | "all" = new Set()
        const passes: ReadonlyArray<readonly [ServiceDashboardWork, DashboardPass | undefined, string]> = [
            ["roles", processDashboardRolesPass(config, client, publish, syncPanel), "Dashboard roles paused"],
            ["metadata", processDashboardMetadataPass(config, client), "Dashboard logging settings paused"],
            [
                "configuration",
                processDashboardConfigurationPass(config, client, publishing),
                "Dashboard configuration paused",
            ],
            [
                "messages",
                publishing && processDashboardMessagesPass(config, client, publishing),
                "Dashboard messages paused",
            ],
            ["rolepicker", memberRequests, "Role picker requests paused"],
            ["setup", setupChecks, "Dashboard permission check paused"],
            ["private", privateChecks, "Private case access checks paused"],
            ["preview", backupJobs, "Backup refresh and restore paused"],
            ["showcase", showcaseRequests, "Showcase requests paused"],
            ["profile", profileRequests, "Profile requests paused"],
            ["voice", voiceRequests, "Voice room requests paused"],
            ["structure", structureJobs, "Server structure requests paused"],
            ["reload", runtimeReloads, "Runtime cache reload paused"],
            ["mcp", mcpReads, "MCP channel reads paused"],
            ["catalog", catalogReads, "Dashboard catalog reads paused"],
            [
                "members",
                memberSearches &&
                    Effect.gen(function* () {
                        const pages = [yield* memberSearches, verificationDesk && (yield* verificationDesk)].filter(
                            Boolean,
                        )
                        return pages.length ? pages.join() : undefined
                    }),
                "Member searches and the verification page of the website paused",
            ],
        ]
        const pages = new Map<ServiceDashboardWork, { last: string; rounds: number }>()
        const worker: { readonly wake: Effect.Effect<void> } = yield* startSignalledWorker(
            Effect.gen(function* () {
                const run = pending
                pending = new Set()
                // Give each requested pass one page before continuing any of them. Wakes during a round merge with its continuations
                const more: ServiceDashboardWork[] = []
                for (const [name, pass, warning] of passes) {
                    if (!pass || (run !== "all" && !run.has(name))) continue
                    const page = yield* pass.pipe(
                        Effect.catchCause((cause) =>
                            Cause.hasInterrupts(cause) ? Effect.failCause(cause) : warnFailure(warning, cause),
                        ),
                    )
                    const previous = pages.get(name)
                    pages.delete(name)
                    if (!page) continue
                    const rounds = (previous?.rounds ?? 0) + 1
                    if (previous?.last === page || rounds >= dashboardRounds) {
                        // Hand remaining work back to the paced dispatcher instead of looping on a stalled or busy queue
                        config.backend?.onWorkDue?.((yield* Clock.currentTimeMillis) + workMinGapMs)
                    } else {
                        pages.set(name, { last: page, rounds })
                        more.push(name)
                    }
                }
                if (more.length) yield* notify(more)
            }),
            Effect.void,
        )
        const notify = (passes?: readonly ServiceDashboardWork[]): Effect.Effect<void> =>
            Effect.sync(() => {
                pending = !passes || pending === "all" ? "all" : new Set([...pending, ...passes])
            }).pipe(Effect.andThen(worker.wake))
        // The work dispatcher wakes this worker when the backend holds dashboard jobs for this server, naming the passes with work
        return { notify }
    })
}
