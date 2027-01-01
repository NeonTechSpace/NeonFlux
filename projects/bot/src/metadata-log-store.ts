import {
    MetadataLogsAdmitResult,
    MetadataLogsQueryResult,
    MetadataLogsManageResult,
    MetadataLogsWorkResult,
    metadataJoinMentions,
    sameMetadataLogBinding,
    type MetadataLogsEvent,
    type MetadataLogsBinding,
    type MetadataLogsAdmitRequest,
    type MetadataLogsManageRequest,
    type MetadataLogsQueryRequest,
    type MetadataLogsWorkRequest,
} from "@neonflux/contracts/metadata-logs"
import { isDeepStrictEqual } from "node:util"
import { Clock, Data, Effect, Schema } from "effect"
import type { BackendConfig } from "./config.ts"
import { createBackendRequest, failureFields } from "./backend-http.ts"

function metadataSnapshot(event: MetadataLogsEvent) {
    const { originServerId: _origin, ...snapshot } = event
    return snapshot
}
export function metadataLogBinding(v: MetadataLogsBinding): MetadataLogsBinding {
    return {
        recordNo: v.recordNo,
        routeRevision: v.routeRevision,
        moduleRevision: v.moduleRevision,
        generation: v.generation,
        channelId: v.channelId,
        ownerId: v.ownerId,
        ...(v.routeEventType ? { routeEventType: v.routeEventType } : {}),
    }
}
export class MetadataLogsStoreError extends Data.TaggedError("MetadataLogsStoreError")<{
    readonly operation: string
    readonly status: number | null
    readonly code?: string
    readonly reason?: string
}> {}
export interface MetadataLogsStore {
    admit(input: MetadataLogsAdmitRequest): Effect.Effect<MetadataLogsAdmitResult, MetadataLogsStoreError>
    manage(input: MetadataLogsManageRequest): Effect.Effect<MetadataLogsManageResult, MetadataLogsStoreError>
    query(input: MetadataLogsQueryRequest): Effect.Effect<MetadataLogsQueryResult, MetadataLogsStoreError>
    work(input: MetadataLogsWorkRequest): Effect.Effect<MetadataLogsWorkResult, MetadataLogsStoreError>
}
export function createMetadataLogsStore(config: BackendConfig): MetadataLogsStore {
    const request = createBackendRequest(config)
    const call = <A>(
        operation: string,
        input: unknown,
        schema: Schema.Codec<A>,
        matches: (v: A, receivedAt: number) => boolean,
    ) =>
        request(`/metadata-logs/${operation}`, input).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })),
            Effect.flatMap((v) =>
                Clock.currentTimeMillis.pipe(
                    Effect.flatMap((now) =>
                        matches(v, now)
                            ? Effect.succeed(v)
                            : Effect.fail(new MetadataLogsStoreError({ operation, status: null })),
                    ),
                ),
            ),
            Effect.mapError(
                (e) =>
                    new MetadataLogsStoreError({
                        operation,
                        ...failureFields(e),
                    }),
            ),
        )
    return {
        admit: (input) =>
            call("admit", input, MetadataLogsAdmitResult, (v) =>
                !v.admitted
                    ? v.duplicate === (v.reason === "duplicate")
                    : (v.record.event.originServerId === undefined ||
                          v.record.event.originServerId === input.serverId) &&
                      isDeepStrictEqual(metadataSnapshot(v.record.event), metadataSnapshot(input.event)),
            ),
        query: (input) =>
            call("query", input, MetadataLogsQueryResult, (v) => {
                const op = input.operation
                if (op.type === "settings" || op.type === "counters") return v.type === op.type
                if (op.type === "show") return v.type === "record" && v.record.recordNo === op.recordNo
                return op.type === "list" && v.type === "records"
            }),
        manage: (input) =>
            call("manage", input, MetadataLogsManageResult, (v) => {
                if (v.duplicate) return true
                const op = input.operation
                if (op.type === "forget") return v.type === "forgotten" && v.recordNo === op.recordNo
                if (op.type === "reconcile")
                    return (
                        v.type === "reconciled" &&
                        v.record.recordNo === op.binding.recordNo &&
                        !!v.record.delivery &&
                        sameMetadataLogBinding(v.record.delivery, op.binding)
                    )
                if (v.type !== "settings") return false
                if (op.type === "module")
                    return v.settings.revision === op.expectedRevision + 1 && v.settings.enabled === op.enabled
                if (op.type === "webhook-posts")
                    return v.settings.revision === op.expectedRevision + 1 && v.settings.webhookPosts === op.enabled
                if (op.type === "join-pings")
                    return (
                        v.settings.revision === op.expectedRevision + 1 &&
                        metadataJoinMentions(v.settings.joinPings) === metadataJoinMentions(op)
                    )
                if (op.type === "channels")
                    return (
                        v.settings.revision === op.expectedRevision + 1 &&
                        v.settings.allChannels === (op.allChannels ?? false) &&
                        JSON.stringify(v.settings.messageChannelIds) === JSON.stringify(op.messageChannelIds) &&
                        JSON.stringify(v.settings.excludedChannelIds) === JSON.stringify(op.excludedChannelIds)
                    )
                if (op.type === "event-route" || op.type === "event-clear") {
                    const r = v.settings.eventRoutes.find((r) => r.eventType === op.eventType)
                    return (
                        v.settings.configRevision === op.expectedRevision + 1 &&
                        (op.type === "event-clear"
                            ? r === undefined
                            : r?.enabled === op.enabled && r.channelId === op.channelId && r.ownerId === op.ownerId)
                    )
                }
                if (op.type === "routes-batch") {
                    return (
                        v.settings.configRevision === op.expectedRevision + 1 &&
                        (op.enabled === undefined || v.settings.enabled === op.enabled) &&
                        op.routes.every((want) => {
                            const r = v.settings.routes.find((item) => item.category === want.category)
                            return (
                                r !== undefined &&
                                r.enabled === want.enabled &&
                                (!want.enabled ||
                                    (r.channelId === want.channelId &&
                                        (want.ownerId === undefined || r.ownerId === want.ownerId)))
                            )
                        })
                    )
                }
                if (op.category === "audit") {
                    const r = v.settings.eventRoutes.find((r) => r.eventType === "audit-entry")
                    return (
                        v.settings.configRevision === op.expectedRevision + 1 ||
                        (op.type === "clear"
                            ? r === undefined
                            : r?.enabled === op.enabled &&
                              (!op.enabled || (r.channelId === op.channelId && r.ownerId === op.ownerId)))
                    )
                }
                const r = v.settings.routes.find((r) => r.category === op.category)
                return (
                    r?.revision === op.expectedRevision + 1 &&
                    (op.type === "clear"
                        ? !r.enabled && r.channelId === undefined && r.ownerId === undefined
                        : r.enabled === op.enabled && r.channelId === op.channelId && r.ownerId === op.ownerId)
                )
            }),
        work: (input) =>
            call("work", input, MetadataLogsWorkResult, (v, now) => {
                const op = input.operation
                if (op.type === "messages") return v.type === "messages"
                if (op.type === "discover")
                    return (
                        v.type === "work" &&
                        (!v.nextCursor || v.nextCursor !== op.cursor) &&
                        new Set(v.records.map((r) => r.recordNo)).size === v.records.length &&
                        v.records.every(
                            (r) =>
                                r.delivery !== null &&
                                r.delivery.claimedAt === undefined &&
                                (r.delivery.state === "queued" ||
                                    r.delivery.state === "reserved" ||
                                    (r.delivery.state === "failed" && r.delivery.noDispatch === true)),
                        )
                    )
                if (op.type === "channel-wait") return v.type === "channel-wait"
                if (op.type === "reserve-batch") {
                    if (
                        v.type !== "reserved-batch" &&
                        !(v.type === "claimed-batch" && op.claimToken && v.claimed && v.grants.length >= 2)
                    )
                        return false
                    const byNo = new Map(op.bindings.map((b) => [b.recordNo, b]))
                    return (
                        v.grants.every((g, index) => {
                            const b = byNo.get(g.recordNo)
                            return (
                                b !== undefined &&
                                g.channelId === op.channelId &&
                                g.routeRevision === b.routeRevision &&
                                g.ownerId === b.ownerId &&
                                g.routeEventType === b.routeEventType &&
                                g.moduleRevision >= b.moduleRevision &&
                                (g.generation === b.generation || g.generation === b.generation + 1) &&
                                g.botId === op.context.botId &&
                                g.dispatchExpiresAt <= now + 120000 &&
                                g.batchId === v.batchId &&
                                g.embedIndex === index &&
                                g.batchSize === v.grants.length
                            )
                        }) && (v.skipped ?? []).every((recordNo) => byNo.has(recordNo))
                    )
                }
                if (op.type === "claim-batch") {
                    if (v.type !== "claimed-batch" || v.batchId !== op.batchId) return false
                    const byNo = new Map(op.bindings.map((b) => [b.recordNo, b]))
                    if (!v.claimed)
                        return (
                            v.grants.length === 0 &&
                            v.staleRecordNos.every((recordNo) => byNo.has(recordNo)) &&
                            (v.records === undefined || v.records.every((r) => byNo.has(r.recordNo)))
                        )
                    return (
                        v.staleRecordNos.length === 0 &&
                        v.grants.length === op.bindings.length &&
                        v.grants.every((g) => {
                            const b = byNo.get(g.recordNo)
                            return (
                                b !== undefined &&
                                sameMetadataLogBinding(g, b) &&
                                g.botId === op.context.botId &&
                                g.batchId === op.batchId &&
                                g.dispatchExpiresAt <= now + 120000
                            )
                        })
                    )
                }
                if (op.type === "outcome-batch") {
                    if (v.type !== "outcome-batch" || v.batchId !== op.batchId) return false
                    const byNo = new Map(op.bindings.map((b) => [b.recordNo, b]))
                    return (
                        v.records.length === op.bindings.length &&
                        v.records.every((r) => {
                            const b = byNo.get(r.recordNo)
                            return b !== undefined && !!r.delivery && sameMetadataLogBinding(r.delivery, b)
                        })
                    )
                }
                if (v.type === "record")
                    return (
                        "binding" in op &&
                        v.record.recordNo === op.binding.recordNo &&
                        !!v.record.delivery &&
                        sameMetadataLogBinding(v.record.delivery, op.binding) &&
                        (op.type !== "destination-missing" || v.record.delivery.problem === "channel")
                    )
                if (
                    (v.type !== (op.type === "reserve" ? "reserved" : "claimed") &&
                        !(op.type === "reserve" && op.claimToken && v.type === "claimed" && v.claimed)) ||
                    !("grant" in v) ||
                    !("context" in op) ||
                    !("binding" in op)
                )
                    return false
                const g = v.grant,
                    b = op.binding
                const matches =
                    op.type === "reserve"
                        ? g.recordNo === b.recordNo &&
                          g.routeRevision === b.routeRevision &&
                          g.channelId === b.channelId &&
                          g.ownerId === b.ownerId &&
                          g.routeEventType === b.routeEventType &&
                          g.moduleRevision >= b.moduleRevision &&
                          (g.generation === b.generation || g.generation === b.generation + 1)
                        : sameMetadataLogBinding(g, b)
                return matches && g.botId === op.context.botId && g.dispatchExpiresAt <= now + 120000
            }),
    }
}
