import type { RolesReactionJob, RolesReactionJobsResult } from "@neonflux/contracts/roles"
import type { Client } from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Effect, Exit } from "effect"
import { randomUUID } from "node:crypto"
import { handleRoleReaction, RoleHandlingError } from "./roles.ts"
import { RolesStoreError, type RolesStore } from "./roles-store.ts"
import { warnFailure } from "./contained.ts"
import { startKeyedWorker } from "./signalled-worker.ts"

export function processRoleReactionJob(store: RolesStore, serverId: string, client: Client, jobId: string) {
    return Effect.gen(function* () {
        for (let pages = 0; pages < 20; pages++) {
            const claimToken = randomUUID().replaceAll("-", "")
            const page = yield* store.reactionJobs({ serverId, operation: { type: "claim", jobId, claimToken } })
            if (page.type === "job" && page.job.status === "cancelled") return page.job
            if (page.type !== "page") return yield* Effect.fail(new RoleHandlingError({ stage: "claim" }))
            if (!page.claimed) return page.job
            const { job } = page
            let blocked = false
            for (let index = 0; index < page.targets.length; index++) {
                if ((yield* Clock.currentTimeMillis) >= (job.leaseExpiresAt ?? 0))
                    return yield* Effect.fail(new RoleHandlingError({ stage: "claim" }))
                const target = page.targets[index]!
                const binding = { jobId, generation: job.generation, claimToken, pageStep: job.pageStep, index }
                const applied = yield* Effect.exit(
                    handleRoleReaction(
                        store,
                        serverId,
                        client,
                        { id: job.messageId, channelId: job.channelId, guildId: serverId },
                        target.userId,
                        target.joinedAt,
                        {
                            source: { sourceId: target.sourceId, createdAt: yield* Clock.currentTimeMillis },
                            binding,
                            keepsRoles: job.keepsRoles === true,
                        },
                    ),
                )
                if (Exit.isFailure(applied) && Cause.hasInterrupts(applied.cause))
                    return yield* Effect.failCause(applied.cause)
                if (Exit.isFailure(applied) || !applied.value) {
                    yield* store.reactionJobs({ serverId, operation: { type: "block", binding } })
                    blocked = true
                }
            }
            const saved = yield* store.reactionJobs({
                serverId,
                operation: {
                    type: "checkpoint",
                    jobId,
                    generation: job.generation,
                    claimToken,
                    pageStep: job.pageStep,
                    blocked,
                },
            })
            if (saved.type !== "job") return yield* Effect.fail(new RoleHandlingError({ stage: "claim" }))
            if (saved.job.status !== "queued") return saved.job
            if (pages === 19) return saved.job
        }
        return yield* Effect.fail(new RoleHandlingError({ stage: "claim" }))
    })
}

export function startRoleReactionWorker(store: RolesStore, serverId: string, client: Client) {
    return Effect.gen(function* () {
        const scope = yield* Effect.scope
        const leaseWakes = new Map<string, string>()
        const worker: {
            readonly offer: (key: string) => Effect.Effect<boolean>
            readonly has: (key: string) => boolean
        } = yield* startKeyedWorker(51, (jobId: string) =>
            Effect.gen(function* () {
                const stopped = yield* processRoleReactionJob(store, serverId, client, jobId).pipe(
                    Effect.catchCause((cause) =>
                        Cause.hasInterrupts(cause)
                            ? Effect.failCause(cause)
                            : warnFailure(
                                  "Role reaction reconciliation paused. Inspect the durable job before resuming",
                                  cause,
                              ),
                    ),
                )
                if (stopped?.status === "queued") yield* notify(stopped)
                const lease =
                    stopped && stopped.leaseExpiresAt !== undefined
                        ? `${stopped.generation}:${stopped.leaseExpiresAt}`
                        : undefined
                if (
                    stopped &&
                    stopped.status === "running" &&
                    stopped.leaseExpiresAt !== undefined &&
                    leaseWakes.get(jobId) !== lease
                ) {
                    const wait = Math.max(0, stopped.leaseExpiresAt - (yield* Clock.currentTimeMillis))
                    leaseWakes.set(jobId, lease!)
                    yield* Effect.sleep(`${wait} millis`).pipe(
                        Effect.andThen(notify(stopped)),
                        Effect.forkIn(scope, { startImmediately: true }),
                    )
                } else if (!stopped || ["complete", "cancelled", "blocked"].includes(stopped.status))
                    leaseWakes.delete(jobId)
            }),
        )
        const notify = (job: RolesReactionJob): Effect.Effect<void> =>
            Effect.suspend(() => {
                if (!["queued", "running", "blocked"].includes(job.status)) return Effect.void
                return worker.offer(job.jobId).pipe(Effect.asVoid)
            })
        // Jobs left from before a restart resume once this read succeeds. A failed read leaves the worker ready for new jobs
        const resume = store.reactionJobs({ serverId, operation: { type: "list" } }).pipe(
            Effect.flatMap((initial) =>
                initial.type === "jobs"
                    ? Effect.forEach(initial.jobs, notify, { discard: true })
                    : Effect.fail(new RoleHandlingError({ stage: "claim" })),
            ),
            Effect.catchCause((cause) =>
                Cause.hasInterrupts(cause)
                    ? Effect.failCause(cause)
                    : warnFailure(
                          "Role reaction jobs could not be read at startup. They resume after a restart",
                          cause,
                      ),
            ),
        )
        yield* resume.pipe(Effect.forkIn(scope, { startImmediately: true }))
        return {
            notify,
            /**
             * Queues a reaction check of a posted panel, reporting the emojis whose reactions the bot just cleared and the panel's
             * clear generation the clear read. One that keeps roles takes back only what the panel no longer gives
             */
            enqueue: (
                messageId: string,
                clearedEmojis?: readonly string[],
                clearGeneration?: number,
                keepsRoles = false,
            ) =>
                store
                    .reactionJobs({
                        serverId,
                        operation: {
                            type: "enqueue",
                            messageId,
                            ...(clearedEmojis?.length ? { clearedEmojis: [...clearedEmojis] } : {}),
                            ...(clearedEmojis?.length && clearGeneration !== undefined ? { clearGeneration } : {}),
                            ...(keepsRoles ? { keepsRoles: true as const } : {}),
                        },
                    })
                    .pipe(
                        Effect.flatMap((result: RolesReactionJobsResult) =>
                            result.type === "job"
                                ? notify(result.job)
                                : result.type === "jobs" || result.type === "unhandled"
                                  ? Effect.void
                                  : Effect.fail(new RoleHandlingError({ stage: "claim" })),
                        ),
                        Effect.catch((error) =>
                            error instanceof RolesStoreError && (error.status === 404 || error.status === 403)
                                ? Effect.void
                                : Effect.fail(error),
                        ),
                    ),
        }
    })
}
