import { dashboardPage } from "./signalled-worker.ts"
import {
    DashboardMetadataExecuteResult,
    DashboardMetadataReadyResult,
    type DashboardMetadataExecuteRequest,
} from "@neonflux/contracts/dashboard"
import type { MetadataLogsContext } from "@neonflux/contracts/metadata-logs"
import { Permissions, type Client } from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Data, Effect, Schema } from "effect"
import { isDeepStrictEqual } from "node:util"
import type { BotConfig } from "./config.ts"
import { createBackendRequest, refusedReason } from "./backend-http.ts"
import { readMetadataLogContext } from "./metadata-log-permissions.ts"
import { nativeHumanAccount, readNativeAccount, readSafetyAuthority, shareServerReads } from "./safety-permissions.ts"
import { metadataRechecks } from "./metadata-log-events.ts"
import { causeFix } from "./permission-fix.ts"
import { channelFix } from "./dashboard-fix.ts"

export class DashboardMetadataError extends Data.TaggedError("DashboardMetadataError")<{
    readonly stage: "identity" | "result"
}> {}

/** What NeonFlux needs in a log channel */
const LOG_PERMISSIONS =
    Permissions.ViewChannel | Permissions.SendMessages | Permissions.EmbedLinks | Permissions.ReadMessageHistory

export function processDashboardMetadataPass(config: BotConfig, client: Client) {
    return Effect.gen(function* () {
        if (!config.backend) return
        const request = createBackendRequest(config.backend),
            serverId = config.serverId
        const ready = yield* request("/dashboard-metadata/ready", { serverId }).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(DashboardMetadataReadyResult, { onExcessProperty: "error" })),
        )
        for (const job of ready.jobs) {
            yield* Effect.gen(function* () {
                if (job.state !== "queued" || (yield* Clock.currentTimeMillis) >= job.expiresAt) return
                const [authority, actor] = yield* Effect.all(
                    [
                        readSafetyAuthority(client, serverId, job.actorId).pipe(shareServerReads),
                        readNativeAccount(client, job.actorId),
                    ],
                    { concurrency: 2 },
                )
                if (actor?.id !== job.actorId || !nativeHumanAccount(actor))
                    return yield* Effect.fail(new DashboardMetadataError({ stage: "identity" }))
                const bits = client.permissions.calculate({
                    guild: authority.guild,
                    member: authority.actor,
                    roles: authority.roles,
                })
                const managerAuthorized =
                    authority.isOwner || (bits & (Permissions.Administrator | Permissions.ManageGuild)) !== 0n
                const op = job.operation
                const defaultOwnerId = authority.guild.ownerId ?? job.actorId
                let recipientOwner: MetadataLogsContext | undefined
                let recipientOwners: Record<string, MetadataLogsContext> | undefined
                let resolvedOwnerId: string | undefined
                if (op.type === "route" || (op.type === "event-route" && op.enabled)) {
                    const ownerId = op.ownerId ?? defaultOwnerId
                    if (!op.ownerId) resolvedOwnerId = ownerId
                    recipientOwner = (yield* readMetadataLogContext(client, serverId, ownerId, op.channelId!)).context
                } else if (op.type === "routes-batch") {
                    const checked = new Map<string, MetadataLogsContext>()
                    for (const route of op.routes) {
                        if (!route.enabled || !route.channelId) continue
                        const ownerId = route.ownerId ?? defaultOwnerId
                        if (!route.ownerId) resolvedOwnerId = defaultOwnerId
                        if (checked.has(route.channelId)) continue
                        const evidence = yield* readMetadataLogContext(client, serverId, ownerId, route.channelId)
                        checked.set(route.channelId, evidence.context)
                    }
                    if (checked.size > 0) recipientOwners = Object.fromEntries(checked)
                }
                const input: DashboardMetadataExecuteRequest = {
                    serverId,
                    originServerId: authority.guild.id,
                    jobId: job.id,
                    actorId: job.actorId,
                    managerAuthorized,
                    observedAt: yield* Clock.currentTimeMillis,
                    ...(recipientOwner ? { recipientOwner } : {}),
                    ...(recipientOwners ? { recipientOwners } : {}),
                    ...(resolvedOwnerId ? { resolvedOwnerId } : {}),
                }
                const result = yield* request("/dashboard-metadata/execute", input).pipe(
                    Effect.flatMap(
                        Schema.decodeUnknownEffect(DashboardMetadataExecuteResult, { onExcessProperty: "error" }),
                    ),
                )
                if (
                    result.job.id !== job.id ||
                    result.job.actorId !== job.actorId ||
                    result.job.expectedConfigRevision !== job.expectedConfigRevision ||
                    !isDeepStrictEqual(result.job.operation, job.operation) ||
                    result.job.state === "queued" ||
                    (result.job.state === "applied" &&
                        (!result.settings || result.settings.configRevision <= job.expectedConfigRevision))
                )
                    return yield* Effect.fail(new DashboardMetadataError({ stage: "result" }))
                // Gateway admission caches the active routing manifest, so an applied change refreshes it immediately
                if (result.job.state === "applied") yield* metadataRechecks.get(serverId)?.() ?? Effect.void
            }).pipe(
                Effect.catchCause((cause) =>
                    Cause.hasInterrupts(cause)
                        ? Effect.failCause(cause)
                        : Effect.gen(function* () {
                              const op = job.operation
                              let { reason }: { reason?: string | undefined } = causeFix(
                                  cause,
                                  "channelId" in op ? op.channelId : undefined,
                                  (error) => refusedReason(error as { code?: string; reason?: string }),
                              )
                              const routes = op.type === "routes-batch" ? op.routes.filter((r) => r.enabled) : [op],
                                  seen = new Set<string>()
                              for (const route of routes) {
                                  if (reason || !("channelId" in route) || !route.channelId) continue
                                  if (seen.has(route.channelId)) continue
                                  seen.add(route.channelId)
                                  const ownerId = "ownerId" in route ? route.ownerId : undefined
                                  reason = yield* channelFix(
                                      client,
                                      serverId,
                                      ownerId ?? job.actorId,
                                      route.channelId,
                                      { permissions: LOG_PERMISSIONS, ...(ownerId ? { member: "admin" } : {}) },
                                  )
                              }
                              yield* request("/dashboard-metadata/fail", {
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
