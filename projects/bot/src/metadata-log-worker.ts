import {
    METADATA_WORK_PAGE,
    type MetadataLogsEventType,
    type MetadataLogsRecord,
} from "@neonflux/contracts/metadata-logs"
import type { Client } from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Effect } from "effect"
import type { MetadataLogsStore } from "./metadata-log-store.ts"
import { metadataLogBinding } from "./metadata-log-store.ts"
import {
    executeMetadataLogBatch,
    executeMetadataLogRecord,
    embedCharCount,
    MAX_BATCH_EMBEDS,
    MetadataLogHandlingError,
    packMetadataLogBatches,
} from "./metadata-logs.ts"
import { createMetadataObservationSession } from "./metadata-log-projector.ts"
import { startSignalledWorker } from "./signalled-worker.ts"

/** Adaptive coalescing window when fewer than 10 small records are due (flushes immediately at 10 embeds, >= 4,500 chars, or >= 1.5s old) */
export const METADATA_BATCH_WINDOW_MS = 1500
export const METADATA_BATCH_IMMEDIATE_CHARS = 4500

export function createMetadataOperationReporter(store: MetadataLogsStore, serverId: string) {
    const observation = createMetadataObservationSession(),
        pending = new Map<string, { at: number; count: number }>()
    return (
        type: Extract<MetadataLogsEventType, "backend-failure" | "delivery-failure" | "gateway-discontinuity">,
        count = 1,
    ) =>
        Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis,
                previous = pending.get(type) ?? { at: -Infinity, count: 0 }
            previous.count = Math.min(10000, previous.count + count)
            pending.set(type, previous)
            if (now - previous.at < 60000) return
            const scope = observation(serverId, now),
                total = previous.count
            previous.at = now
            previous.count = 0
            yield* store
                .admit({
                    serverId,
                    event: {
                        originServerId: serverId,
                        category: "operations",
                        type,
                        source: { kind: "observation", sessionId: scope.sessionId, sequence: scope.sequence },
                        observedAt: now,
                        actor: { kind: "unknown" },
                        resourceIds: [],
                        changedFields: [],
                        count: total,
                        outcome: type === "gateway-discontinuity" ? "observed" : "failed",
                    },
                })
                .pipe(Effect.catch(() => Effect.void))
        })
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
        let page = yield* store.work({ serverId, operation: { type: "discover", ...(cursor ? { cursor } : {}) } })
        if (page.type !== "work" || page.records.length > METADATA_WORK_PAGE)
            return yield* Effect.fail(new MetadataLogHandlingError({ stage: "response" }))
        // Adaptive micro-batching window: hold briefly when a small fresh batch can coalesce burst siblings
        const batchWindowMs = options?.batchWindowMs ?? 0
        if (batchWindowMs > 0 && page.records.length > 0 && page.records.length < MAX_BATCH_EMBEDS && !cursor) {
            const now = yield* Clock.currentTimeMillis
            const oldestAdmitted = Math.min(...page.records.map((r) => r.admittedAt))
            const totalChars = page.records.reduce((sum, r) => sum + embedCharCount(r.presentation.embed), 0)
            const remaining = batchWindowMs - Math.max(0, now - oldestAdmitted)
            if (remaining > 0 && totalChars < METADATA_BATCH_IMMEDIATE_CHARS) {
                yield* Effect.sleep(`${Math.min(batchWindowMs, remaining)} millis`)
                const refreshed = yield* store.work({ serverId, operation: { type: "discover" } })
                if (refreshed.type === "work" && refreshed.records.length <= METADATA_WORK_PAGE) page = refreshed
            }
        }
        let attempted = 0,
            sent = 0
        const runSingle = (record: MetadataLogsRecord) =>
            executeMetadataLogRecord(store, serverId, client, record).pipe(
                Effect.tap((result) =>
                    Effect.sync(() => {
                        if (result.attempted) attempted++
                        if (result.sent) sent++
                    }),
                ),
                Effect.catchCause((cause) =>
                    Cause.hasInterrupts(cause)
                        ? Effect.failCause(cause)
                        : Effect.gen(function* () {
                              if (report) yield* report("delivery-failure")
                              if (record.delivery)
                                  yield* store
                                      .work({
                                          serverId,
                                          operation: { type: "defer", binding: metadataLogBinding(record.delivery) },
                                      })
                                      .pipe(Effect.catch(() => Effect.void))
                          }),
                ),
            )
        for (const group of packMetadataLogBatches(page.records)) {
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
                        : Effect.gen(function* () {
                              if (report) yield* report("delivery-failure")
                              for (const record of group.records) {
                                  if (!record.delivery) continue
                                  yield* store
                                      .work({
                                          serverId,
                                          operation: { type: "defer", binding: metadataLogBinding(record.delivery) },
                                      })
                                      .pipe(Effect.catch(() => Effect.void))
                              }
                              return { attempted: 0, sent: 0, fallback: [] as MetadataLogsRecord[] }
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
        const report = createMetadataOperationReporter(store, serverId)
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
        let observed = discontinuities()
        // Gateway gaps are counted in memory and reported at most once a minute. Due deliveries are woken by the work
        // dispatcher, so an idle server makes no requests
        yield* Effect.gen(function* () {
            for (;;) {
                yield* Effect.sleep("60 seconds")
                const current = discontinuities()
                if (current > observed) yield* report("gateway-discontinuity", Math.min(10000, current - observed))
                observed = current
            }
        }).pipe(Effect.forkScoped({ startImmediately: true }))
        return { notify: () => wake }
    })
}
