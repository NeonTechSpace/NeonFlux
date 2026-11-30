import {
    METADATA_MAX_BATCH_CHARS,
    METADATA_MAX_BATCH_EMBEDS,
    metadataEmbedCharCount,
    type MetadataLogsEmbed,
    type MetadataLogsRecord,
    type MetadataLogsObservation,
} from "@neonflux/contracts/metadata-logs"
import { randomBytes } from "node:crypto"
import { errors, snowflakes, type Client, type Message } from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Data, Effect, Exit } from "effect"
import { object } from "./metadata-log-projector.ts"
import {
    MetadataLogPermissionError,
    readMetadataLogAutomationContext,
    readMetadataLogContext,
} from "./metadata-log-permissions.ts"
import { metadataLogBinding, type MetadataLogsStore } from "./metadata-log-store.ts"
import { NO_MENTIONS } from "./reply-style.ts"

export const MAX_BATCH_EMBEDS = METADATA_MAX_BATCH_EMBEDS
export const MAX_BATCH_CHARS = METADATA_MAX_BATCH_CHARS
export const embedCharCount = metadataEmbedCharCount

export class MetadataLogHandlingError extends Data.TaggedError("MetadataLogHandlingError")<{
    readonly stage: "response" | "authority" | "expired" | "private"
}> {}

interface ExpectedMetadataLogMessage {
    readonly messageId: string
    readonly channelId: string
    readonly botId: string
    readonly content: string
    readonly embed: MetadataLogsEmbed
    readonly serverId: string
    readonly embedIndex?: number | undefined
}

function isInvalidFormBodyCause(cause: Cause.Cause<unknown>): boolean {
    if (errors.apiCode(cause) === "invalidFormBody") return true
    const squashed = Cause.squash(cause)
    if (typeof squashed === "object" && squashed !== null) {
        const record = squashed as { status?: unknown; reason?: unknown }
        if (record.status === 400 || record.reason === "invalidInput") return true
    }
    return false
}

function clampedRetryAfterMs(cause: Cause.Cause<unknown>): number | undefined {
    const ms = errors.retryAfterMs(cause)
    if (typeof ms !== "number" || !Number.isFinite(ms)) return undefined
    return Math.min(600000, Math.max(1000, Math.ceil(ms)))
}

export function matchesMetadataLogMessage(message: Message, expected: ExpectedMetadataLogMessage) {
    const validEmbedCount =
        expected.embedIndex !== undefined
            ? message.embeds.length >= 1 && message.embeds.length <= MAX_BATCH_EMBEDS
            : message.embeds.length === 1
    const embed = validEmbedCount ? message.embeds[expected.embedIndex ?? 0] : undefined
    const matchesEmbed =
        !!embed &&
        (embed.type === undefined || embed.type === "rich") &&
        Object.entries(embed).every(
            ([key, value]) => value === undefined || ["type", "title", "description", "color"].includes(key),
        ) &&
        embed.title === expected.embed.title &&
        embed.description === expected.embed.description &&
        embed.color === expected.embed.color
    return (
        message.id === expected.messageId &&
        message.channelId === expected.channelId &&
        message.author.id === expected.botId &&
        message.author.isBot === true &&
        (message.author.isSystem === undefined || message.author.isSystem === false) &&
        (message.guildId === undefined || message.guildId === expected.serverId) &&
        message.content === expected.content &&
        matchesEmbed &&
        message.attachments.length === 0 &&
        message.webhookId === undefined
    )
}

export function matchesMetadataLogSnapshot(raw: unknown, expected: ExpectedMetadataLogMessage) {
    const v = object(raw),
        author = object(v?.author)
    const embeds = v?.embeds
    const validEmbedCount =
        Array.isArray(embeds) &&
        (expected.embedIndex !== undefined
            ? embeds.length >= 1 && embeds.length <= MAX_BATCH_EMBEDS
            : embeds.length === 1)
    const embed = validEmbedCount ? object(embeds[expected.embedIndex ?? 0]) : undefined
    const matchesEmbed =
        !!embed &&
        (embed.type === undefined || embed.type === "rich") &&
        Object.keys(embed).every((key) => ["type", "title", "description", "color"].includes(key)) &&
        embed.title === expected.embed.title &&
        embed.description === expected.embed.description &&
        embed.color === expected.embed.color
    return (
        v?.id === expected.messageId &&
        v.channel_id === expected.channelId &&
        author?.id === expected.botId &&
        author.bot === true &&
        (author.system === undefined || author.system === false) &&
        (v.guild_id === undefined || v.guild_id === expected.serverId) &&
        v.content === expected.content &&
        matchesEmbed &&
        (v.attachments === undefined || (Array.isArray(v.attachments) && v.attachments.length === 0)) &&
        (v.webhook_id === undefined || v.webhook_id === null)
    )
}

export type MetadataLogWorkGroup =
    | { readonly kind: "single"; readonly record: MetadataLogsRecord }
    | { readonly kind: "batch"; readonly channelId: string; readonly records: readonly MetadataLogsRecord[] }

/**
 * Greedily packs eligible pending records targeting the same channel into batches of up to 10 embeds
 * and 5,800 UTF-16 code units, preserving record order. Records marked batchDisabled or exceeding the
 * combined budget run through the single-embed path
 */
export function packMetadataLogBatches(records: readonly MetadataLogsRecord[]): MetadataLogWorkGroup[] {
    const groups: MetadataLogWorkGroup[] = [],
        byChannel = new Map<string, MetadataLogsRecord[]>()
    for (const record of records) {
        const d = record.delivery
        const eligible =
            d !== null &&
            d.claimedAt === undefined &&
            !d.batchDisabled &&
            (d.state === "queued" || (d.state === "failed" && d.noDispatch === true)) &&
            embedCharCount(record.presentation.embed) <= MAX_BATCH_CHARS
        if (!eligible) {
            groups.push({ kind: "single", record })
            continue
        }
        const list = byChannel.get(d.channelId) ?? []
        list.push(record)
        byChannel.set(d.channelId, list)
    }
    for (const [channelId, channelRecords] of byChannel) {
        let current: MetadataLogsRecord[] = [],
            chars = 0
        const flush = () => {
            if (current.length === 1) groups.push({ kind: "single", record: current[0]! })
            else if (current.length >= 2) groups.push({ kind: "batch", channelId, records: current })
            current = []
            chars = 0
        }
        for (const record of channelRecords) {
            const size = embedCharCount(record.presentation.embed)
            if (current.length > 0 && (current.length >= MAX_BATCH_EMBEDS || chars + size > MAX_BATCH_CHARS)) flush()
            current.push(record)
            chars += size
        }
        flush()
    }
    return groups
}

/**
 * Reserve, claim once, send and record the outcome. A lost claim response never sends. When Fluxer answers that the log channel does
 * not exist, the post fails unsent for good instead of waiting for its next try
 */
export function executeMetadataLogRecord(
    store: MetadataLogsStore,
    serverId: string,
    client: Client,
    record: MetadataLogsRecord,
) {
    return Effect.gen(function* () {
        const delivery = record.delivery
        if (
            !delivery ||
            delivery.claimedAt !== undefined ||
            (delivery.state !== "queued" &&
                delivery.state !== "reserved" &&
                !(delivery.state === "failed" && delivery.noDispatch))
        )
            return { attempted: false, sent: false }
        const read = yield* readMetadataLogAutomationContext(client, serverId, delivery.channelId).pipe(
            Effect.catch((error) =>
                error instanceof MetadataLogPermissionError && error.stage === "missing"
                    ? Effect.succeed(undefined)
                    : Effect.fail(error),
            ),
        )
        if (!read) {
            yield* store.work({
                serverId,
                operation: { type: "destination-missing", binding: metadataLogBinding(delivery) },
            })
            return { attempted: false, sent: false }
        }
        const { context } = read
        if (!context.botAuthorized) return yield* Effect.fail(new MetadataLogHandlingError({ stage: "authority" }))
        const reserved = yield* store.work({
            serverId,
            operation: { type: "reserve", binding: metadataLogBinding(delivery), context },
        })
        if (reserved.type === "record") return { attempted: false, sent: false }
        if (reserved.type !== "reserved") return yield* Effect.fail(new MetadataLogHandlingError({ stage: "response" }))
        const grant = reserved.grant,
            binding = metadataLogBinding(grant),
            claimToken = randomBytes(16).toString("hex")
        const claim = yield* store.work({ serverId, operation: { type: "claim", binding, context, claimToken } })
        if (claim.type !== "claimed" || !claim.claimed) return { attempted: false, sent: false }
        const startedAt = yield* Clock.currentTimeMillis
        if (startedAt >= grant.dispatchExpiresAt) {
            // This invocation owns the claim but has not called the provider. Never replay this claim.
            yield* store.work({
                serverId,
                operation: { type: "outcome", binding, claimToken, outcome: "failed", observedAt: startedAt },
            })
            return { attempted: false, sent: false }
        }
        const sent = yield* Effect.exit(
            client.messages.send(
                grant.channelId,
                { content: grant.content, embeds: [grant.embed], allowedMentions: NO_MENTIONS },
                { timeoutMs: 5000 },
            ),
        )
        const messageId =
            Exit.isSuccess(sent) &&
            snowflakes.isValid(sent.value.id) &&
            sent.value.id !== "0" &&
            sent.value.channelId === grant.channelId
                ? sent.value.id
                : undefined
        // The SDK calls a failure retryable only when nothing was sent, such as a rate limit, so the post may retry
        const unsent = Exit.isFailure(sent) && errors.isRetryable(sent.cause)
        const retryAfterMs = unsent ? clampedRetryAfterMs(sent.cause) : undefined
        yield* store.work({
            serverId,
            operation: {
                type: "outcome",
                binding,
                claimToken,
                outcome: messageId ? "sent" : unsent ? "failed" : "uncertain",
                ...(messageId ? { messageId } : {}),
                ...(unsent ? { unsent: true as const } : {}),
                ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
                observedAt: yield* Clock.currentTimeMillis,
            },
        })
        return { attempted: true, sent: messageId !== undefined }
    })
}

/**
 * Reserves, atomically claims, and delivers 2..10 embeds targeting one channel in a single Fluxer POST.
 * Falls back cleanly to single-embed delivery on reservation shortfall, route drift before claim,
 * or Fluxer 400 invalidFormBody, while preserving at-most-once uncertainty after wire dispatch
 */
export function executeMetadataLogBatch(
    store: MetadataLogsStore,
    serverId: string,
    client: Client,
    channelId: string,
    records: readonly MetadataLogsRecord[],
) {
    return Effect.gen(function* () {
        if (records.length < 2) return { attempted: 0, sent: 0, fallback: [...records] }
        const read = yield* readMetadataLogAutomationContext(client, serverId, channelId).pipe(
            Effect.catch((error) =>
                error instanceof MetadataLogPermissionError && error.stage === "missing"
                    ? Effect.succeed(undefined)
                    : Effect.fail(error),
            ),
        )
        if (!read) {
            for (const record of records) {
                if (!record.delivery) continue
                yield* store
                    .work({
                        serverId,
                        operation: { type: "destination-missing", binding: metadataLogBinding(record.delivery) },
                    })
                    .pipe(Effect.catch(() => Effect.void))
            }
            return { attempted: 0, sent: 0, fallback: [] as MetadataLogsRecord[] }
        }
        const { context } = read
        if (!context.botAuthorized) return yield* Effect.fail(new MetadataLogHandlingError({ stage: "authority" }))
        const bindings = records
            .map((r) => (r.delivery ? metadataLogBinding(r.delivery) : undefined))
            .filter((b): b is ReturnType<typeof metadataLogBinding> => b !== undefined)
        if (bindings.length < 2) return { attempted: 0, sent: 0, fallback: [...records] }

        const reserved = yield* store.work({
            serverId,
            operation: { type: "reserve-batch", channelId, bindings, context },
        })
        if (reserved.type !== "reserved-batch")
            return yield* Effect.fail(new MetadataLogHandlingError({ stage: "response" }))
        if (reserved.grants.length < 2) {
            // Fewer than two records remained eligible for batching; let caller deliver each via single-record path
            return { attempted: 0, sent: 0, fallback: [...records] }
        }
        const batchId = reserved.batchId,
            claimToken = randomBytes(16).toString("hex"),
            grantBindings = reserved.grants.map((grant) => metadataLogBinding(grant))
        const claimed = yield* store.work({
            serverId,
            operation: { type: "claim-batch", channelId, batchId, bindings: grantBindings, context, claimToken },
        })
        if (claimed.type !== "claimed-batch")
            return yield* Effect.fail(new MetadataLogHandlingError({ stage: "response" }))
        const skippedSet = new Set(reserved.skipped)
        if (!claimed.claimed) {
            // Drift detected before any Fluxer send; released siblings return to single-record path with fresh bindings
            const stale = new Set(claimed.staleRecordNos)
            const released =
                claimed.records ?? records.filter((r) => !stale.has(r.recordNo) && !skippedSet.has(r.recordNo))
            return {
                attempted: 0,
                sent: 0,
                fallback: [...released, ...records.filter((r) => skippedSet.has(r.recordNo))],
            }
        }
        const startedAt = yield* Clock.currentTimeMillis
        if (claimed.grants.some((grant) => startedAt >= grant.dispatchExpiresAt)) {
            yield* store.work({
                serverId,
                operation: {
                    type: "outcome-batch",
                    channelId,
                    batchId,
                    bindings: grantBindings,
                    claimToken,
                    outcome: "failed",
                    observedAt: startedAt,
                },
            })
            return { attempted: 0, sent: 0, fallback: [] as MetadataLogsRecord[] }
        }
        const sent = yield* Effect.exit(
            client.messages.send(
                channelId,
                {
                    content: "",
                    embeds: claimed.grants.map((grant) => grant.embed),
                    allowedMentions: NO_MENTIONS,
                },
                { timeoutMs: 8000 },
            ),
        )
        const messageId =
            Exit.isSuccess(sent) &&
            snowflakes.isValid(sent.value.id) &&
            sent.value.id !== "0" &&
            sent.value.channelId === channelId
                ? sent.value.id
                : undefined
        const unsent = Exit.isFailure(sent) && errors.isRetryable(sent.cause)
        const batchInvalid = !unsent && Exit.isFailure(sent) && isInvalidFormBodyCause(sent.cause)
        const retryAfterMs = unsent ? clampedRetryAfterMs(sent.cause) : undefined
        const outcomeResult = yield* store.work({
            serverId,
            operation: {
                type: "outcome-batch",
                channelId,
                batchId,
                bindings: grantBindings,
                claimToken,
                outcome: messageId ? "sent" : unsent || batchInvalid ? "failed" : "uncertain",
                ...(messageId ? { messageId } : {}),
                ...(unsent || batchInvalid ? { unsent: true as const } : {}),
                ...(batchInvalid ? { batchInvalid: true as const } : {}),
                ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
                observedAt: yield* Clock.currentTimeMillis,
            },
        })
        const invalidFallback =
            batchInvalid && outcomeResult.type === "outcome-batch"
                ? outcomeResult.records.filter((r) => r.delivery?.state === "queued")
                : []
        return {
            attempted: claimed.grants.length,
            sent: messageId ? claimed.grants.length : 0,
            fallback: [...invalidFallback, ...records.filter((r) => skippedSet.has(r.recordNo))],
        }
    })
}

export function observeMetadataLogRecord(
    client: Client,
    serverId: string,
    actorId: string,
    record: MetadataLogsRecord,
) {
    return Effect.gen(function* () {
        const d = record.delivery
        if (!d?.grant || !d.messageId || d.claimedAt === undefined)
            return yield* Effect.fail(new MetadataLogHandlingError({ stage: "response" }))
        const authority = yield* readMetadataLogContext(client, serverId, actorId, d.channelId)
        if (!authority.context.botAuthorized || authority.context.botId !== d.grant.botId)
            return yield* Effect.fail(new MetadataLogHandlingError({ stage: "authority" }))
        let status: MetadataLogsObservation["status"] = "unknown"
        const response = yield* client.messages
            .fetch({ channelId: d.channelId, id: d.messageId }, { timeoutMs: 5000 })
            .pipe(
                Effect.map((message) => ({ kind: "present" as const, message })),
                Effect.catch((error) =>
                    Effect.succeed({
                        kind: errors.isNotFound(error) ? ("absent" as const) : ("unknown" as const),
                    }),
                ),
            )
        if (response.kind === "absent") {
            const fresh = yield* readMetadataLogContext(client, serverId, actorId, d.channelId)
            if (fresh.context.botAuthorized) status = "absent"
        } else if (response.kind === "present") {
            status = matchesMetadataLogMessage(response.message, {
                messageId: d.messageId,
                channelId: d.channelId,
                botId: d.grant.botId,
                content: d.grant.content,
                embed: d.grant.embed,
                serverId,
                embedIndex: d.grant.embedIndex,
            })
                ? "match"
                : "conflict"
        }
        return {
            originServerId: authority.authority.guild.id,
            messageId: d.messageId,
            channelId: d.channelId,
            botId: d.grant.botId,
            observedAt: yield* Clock.currentTimeMillis,
            status,
            ...(status === "match"
                ? {
                      content: d.grant.content,
                      embed: d.grant.embed,
                      ...(d.grant.embedIndex !== undefined ? { embedIndex: d.grant.embedIndex } : {}),
                  }
                : {}),
        } satisfies MetadataLogsObservation
    })
}
