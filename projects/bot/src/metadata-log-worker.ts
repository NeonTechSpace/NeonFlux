import {
    METADATA_WORK_PAGE,
    type MetadataLogsEventType,
    type MetadataLogsRecord,
} from "@neonflux/contracts/metadata-logs"
import type { Client } from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Effect, Fiber, type Scope } from "effect"
import type { MetadataLogsStore } from "./metadata-log-store.ts"
import { metadataLogBinding } from "./metadata-log-store.ts"
import {
    executeMetadataLogBatch,
    executeMetadataLogRecord,
    metadataChannelWait,
    MetadataLogHandlingError,
    packMetadataLogBatches,
} from "./metadata-logs.ts"
import { createMetadataObservationSession } from "./metadata-log-projector.ts"
import { startSignalledWorker } from "./signalled-worker.ts"

/** How long a pass waits before it looks for posts, so the events of one moment go out in one message and need one search */
export const METADATA_BATCH_WINDOW_MS = 1500

/**
 * Reports each kind of failure at most once a minute. Failures within that minute go out together when it ends, in the given
 * scope, so the last ones of a series are not left out
 */
export function createMetadataOperationReporter(store: MetadataLogsStore, serverId: string, scope?: Scope.Scope) {
    type Kind = Extract<MetadataLogsEventType, "backend-failure" | "delivery-failure" | "gateway-discontinuity">
    const observation = createMetadataObservationSession(),
        pending = new Map<Kind, { at: number; count: number; later: boolean }>()
    const report = (type: Kind, count = 1): Effect.Effect<void> =>
        Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis,
                previous = pending.get(type) ?? { at: -Infinity, count: 0, later: false }
            previous.count = Math.min(10000, previous.count + count)
            pending.set(type, previous)
            const sendLater = Effect.suspend(() => {
                if (previous.later || !scope || !previous.count) return Effect.void
                previous.later = true
                return Effect.sleep("60 seconds").pipe(
                    Effect.andThen(
                        Effect.suspend(() => {
                            previous.later = false
                            return previous.count ? report(type, 0) : Effect.void
                        }),
                    ),
                    Effect.forkIn(scope),
                    Effect.asVoid,
                )
            })
            if (now - previous.at < 60000) return yield* sendLater
            const observed = observation(serverId, now),
                total = previous.count
            previous.at = now
            previous.count = 0
            const result = yield* store
                .admit({
                    serverId,
                    event: {
                        originServerId: serverId,
                        category: "operations",
                        type,
                        source: { kind: "observation", sessionId: observed.sessionId, sequence: observed.sequence },
                        observedAt: now,
                        actor: { kind: "unknown" },
                        resourceIds: [],
                        changedFields: [],
                        count: total,
                        outcome: type === "gateway-discontinuity" ? "observed" : "failed",
                    },
                })
                .pipe(Effect.catch(() => Effect.succeed(undefined)))
            // The backend takes one failure of any kind a minute, and one that could not be stored counts with the next
            if (!result || (!result.admitted && result.reason === "rate-limited")) previous.count += total
            if (result) yield* sendLater
        })
    return report
}

export function processMetadataLogsPass(
    store: MetadataLogsStore,
    serverId: string,
    client: Client,
    cursor?: string,
    report?: ReturnType<typeof createMetadataOperationReporter>,
    options?: { readonly batchWindowMs?: number },
) {
    return Effect.gen(function* () {
        // Later pages of a walk hold posts that are waiting already
        const batchWindowMs = options?.batchWindowMs ?? 0
        if (batchWindowMs > 0 && !cursor) yield* Effect.sleep(`${batchWindowMs} millis`)
        const page = yield* store.work({ serverId, operation: { type: "discover", ...(cursor ? { cursor } : {}) } })
        if (page.type !== "work" || page.records.length > METADATA_WORK_PAGE)
            return yield* Effect.fail(new MetadataLogHandlingError({ stage: "response" }))
        let attempted = 0,
            sent = 0
        // Channels where this pass could not post. One check is enough, and the backend lets every post of the channel wait
        const waiting = new Set<string>()
        const postpone = (cause: Cause.Cause<unknown>, records: readonly MetadataLogsRecord[]) =>
            Effect.gen(function* () {
                const reason = metadataChannelWait(cause),
                    first = records.find((record) => record.delivery)
                if (reason && first?.delivery) {
                    waiting.add(first.delivery.channelId)
                    const result = yield* store
                        .work({
                            serverId,
                            operation: {
                                type: "channel-wait",
                                channelId: first.delivery.channelId,
                                recordNo: first.recordNo,
                                reason,
                            },
                        })
                        .pipe(Effect.catch(() => Effect.succeed(undefined)))
                    // A failure record waits for its own post too, so a channel that stays closed is reported once
                    if (report && result?.type === "channel-wait" && result.first) yield* report("delivery-failure")
                    return
                }
                if (report) yield* report("delivery-failure")
                for (const record of records)
                    if (record.delivery)
                        yield* store
                            .work({
                                serverId,
                                operation: { type: "defer", binding: metadataLogBinding(record.delivery) },
                            })
                            .pipe(Effect.catch(() => Effect.void))
            })
        const runSingle = (record: MetadataLogsRecord) =>
            executeMetadataLogRecord(store, serverId, client, record).pipe(
                Effect.tap((result) =>
                    Effect.sync(() => {
                        if (result.attempted) attempted++
                        if (result.sent) sent++
                    }),
                ),
                Effect.catchCause((cause) =>
                    Cause.hasInterrupts(cause) ? Effect.failCause(cause) : postpone(cause, [record]),
                ),
            )
        for (const group of packMetadataLogBatches(page.records)) {
            const channelId = group.kind === "single" ? group.record.delivery?.channelId : group.channelId
            if (channelId !== undefined && waiting.has(channelId)) continue
            if (group.kind === "single") {
                yield* runSingle(group.record)
                continue
            }
            const batchResult = yield* executeMetadataLogBatch(
                store,
                serverId,
                client,
                group.channelId,
                group.records,
            ).pipe(
                Effect.catchCause((cause) =>
                    Cause.hasInterrupts(cause)
                        ? Effect.failCause(cause)
                        : Effect.as(postpone(cause, group.records), {
                              attempted: 0,
                              sent: 0,
                              fallback: [] as MetadataLogsRecord[],
                          }),
                ),
            )
            attempted += batchResult.attempted
            sent += batchResult.sent
            for (const record of batchResult.fallback) yield* runSingle(record)
        }
        return { considered: page.records.length, attempted, sent, nextCursor: page.nextCursor }
    })
}
export function startMetadataLogsWorker(
    store: MetadataLogsStore,
    serverId: string,
    client: Client,
    batchWindowMs = METADATA_BATCH_WINDOW_MS,
) {
    return Effect.gen(function* () {
        let cursor: string | undefined
        const report = createMetadataOperationReporter(store, serverId, yield* Effect.scope)
        const { wake } = yield* startSignalledWorker(
            Effect.suspend(() => processMetadataLogsPass(store, serverId, client, cursor, report, { batchWindowMs })),
            // A refused cursor would fail every later pass the same way, so the next pass starts a new walk
            Effect.suspend(() => {
                cursor = undefined
                return Effect.andThen(
                    Effect.logWarning("Metadata log posts could not be checked. The next check starts again"),
                    report("backend-failure"),
                )
            }),
            (result, wakeNext) =>
                Effect.gen(function* () {
                    cursor = result.nextCursor
                    if (result.nextCursor && result.considered > 0) yield* wakeNext
                }),
        )
        const discontinuities = () => {
            const c = client.diagnostics().counters
            return c.reconnects + c.eventsDropped.overflow + c.eventsDropped.malformed + c.eventsDropped.collector
        }
        yield* registerDiscontinuityWatcher(client, discontinuities, report)
        return { notify: () => wake }
    })
}

interface DiscontinuityWatcher {
    observed: number
    listeners: Set<(delta: number) => Effect.Effect<void>>
    fiber: Fiber.Fiber<void, never> | undefined
}

const discontinuityWatchers = new WeakMap<Client, DiscontinuityWatcher>()

// One 60-second watcher per Fluxerly client notifies every registered server only when client-wide gateway gaps increase,
// avoiding N per-server polling fibers in multi-server deployments
function registerDiscontinuityWatcher(
    client: Client,
    read: () => number,
    report: (kind: "gateway-discontinuity", count?: number) => Effect.Effect<void>,
) {
    return Effect.gen(function* () {
        let watcher = discontinuityWatchers.get(client)
        if (!watcher) {
            watcher = { observed: read(), listeners: new Set(), fiber: undefined }
            discontinuityWatchers.set(client, watcher)
        }
        const listener = (delta: number) => report("gateway-discontinuity", delta)
        watcher.listeners.add(listener)
        if (!watcher.fiber) {
            const currentWatcher = watcher
            const loop: Effect.Effect<void> = Effect.gen(function* () {
                while (currentWatcher.listeners.size > 0) {
                    yield* Effect.sleep("60 seconds")
                    if (currentWatcher.listeners.size === 0) break
                    const current = read()
                    if (current > currentWatcher.observed) {
                        const delta = Math.min(10000, current - currentWatcher.observed)
                        currentWatcher.observed = current
                        for (const notify of [...currentWatcher.listeners]) yield* notify(delta)
                    } else {
                        currentWatcher.observed = current
                    }
                }
            }).pipe(
                Effect.ensuring(
                    Effect.sync(() => {
                        currentWatcher.fiber = undefined
                    }),
                ),
            )
            watcher.fiber = yield* Effect.forkDetach(loop, { startImmediately: true })
        }
        yield* Effect.addFinalizer(() =>
            Effect.suspend(() => {
                watcher.listeners.delete(listener)
                if (watcher.listeners.size === 0 && watcher.fiber) {
                    const running = watcher.fiber
                    watcher.fiber = undefined
                    discontinuityWatchers.delete(client)
                    return Fiber.interrupt(running)
                }
                return Effect.void
            }),
        )
    })
}
