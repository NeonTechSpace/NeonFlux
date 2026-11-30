import type { MetadataLogsEmbed, MetadataLogsRecord, MetadataLogsObservation } from "@neonflux/contracts/metadata-logs"
import { randomBytes } from "node:crypto"
import { errors, snowflakes, type Client, type Message } from "@neontechspace/fluxerly/effect"
import { Clock, Data, Effect, Exit } from "effect"
import { object } from "./metadata-log-projector.ts"
import {
    MetadataLogPermissionError,
    readMetadataLogAutomationContext,
    readMetadataLogContext,
} from "./metadata-log-permissions.ts"
import { metadataLogBinding, type MetadataLogsStore } from "./metadata-log-store.ts"
import { NO_MENTIONS } from "./reply-style.ts"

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
}

export function matchesMetadataLogMessage(message: Message, expected: ExpectedMetadataLogMessage) {
    const embed = message.embeds.length === 1 ? message.embeds[0] : undefined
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
    const embed = Array.isArray(embeds) && embeds.length === 1 ? object(embeds[0]) : undefined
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
        yield* store.work({
            serverId,
            operation: {
                type: "outcome",
                binding,
                claimToken,
                outcome: messageId ? "sent" : unsent ? "failed" : "uncertain",
                ...(messageId ? { messageId } : {}),
                ...(unsent ? { unsent: true as const } : {}),
                observedAt: yield* Clock.currentTimeMillis,
            },
        })
        return { attempted: true, sent: messageId !== undefined }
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
            ...(status === "match" ? { content: d.grant.content, embed: d.grant.embed } : {}),
        } satisfies MetadataLogsObservation
    })
}
