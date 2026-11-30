import {
    mcpChannelAllowed,
    type McpReadChannel,
    type McpReadMessage,
    type McpReadReadyJob,
    type McpReadResult,
    type McpReadThread,
} from "@neonflux/contracts/mcp"
import {
    ChannelType,
    Permissions,
    isThreadChannel,
    type Client,
    type GuildChannel,
    type Message,
} from "@neontechspace/fluxerly/effect"
import { Effect } from "effect"
import type { DashboardMcpStore } from "./dashboard-mcp-store.ts"
import { clip } from "./reply-style.ts"
import { readSafetyAuthority } from "./safety-permissions.ts"
import { sorted } from "./structure.ts"

const READ_REQUIRED = Permissions.ViewChannel | Permissions.ReadMessageHistory
const MAX_THREADS = 200

function channelKind(type: GuildChannel["type"]): McpReadChannel["type"] | undefined {
    switch (type) {
        case ChannelType.Category:
            return "category"
        case ChannelType.Text:
            return "text"
        case ChannelType.Announcement:
            return "announcement"
        case ChannelType.Forum:
            return "forum"
        case ChannelType.Media:
            return "media"
        default:
            return undefined
    }
}

const threadParentKinds = new Set<McpReadChannel["type"]>(["text", "announcement", "forum", "media"])
const has = (bits: bigint, perm: bigint) => (bits & perm) === perm
const label = (name: string | undefined, id: string) => clip(name?.trim() ? name : id, 100, "")

function mapMessage(message: Message): McpReadMessage {
    const embeds = message.embeds
        .slice(0, 5)
        .map((embed) => ({
            ...(embed.title?.trim() ? { title: clip(embed.title.trim(), 256, "") } : {}),
            ...(embed.description?.trim() ? { description: clip(embed.description.trim(), 500, "") } : {}),
        }))
        .filter((embed) => embed.title !== undefined || embed.description !== undefined)
    const replyToId = message.referencedMessage?.id ?? message.messageReference?.id
    return {
        id: message.id,
        channelId: message.channelId,
        authorId: message.author.id,
        authorName: clip(message.author.displayName || message.author.username, 100, ""),
        authorBot: message.author.isBot,
        content: clip(message.content, 4000, ""),
        createdAt: message.createdAt ?? "",
        ...(message.editedAt ? { editedAt: message.editedAt } : {}),
        ...(replyToId ? { replyToId } : {}),
        attachmentCount: Math.min(100, message.attachments.length),
        embedCount: Math.min(50, message.embeds.length),
        ...(embeds.length ? { embeds } : {}),
    }
}

function readReadableChannels(client: Client, serverId: string, job: McpReadReadyJob) {
    return Effect.gen(function* () {
        const { guild, roles, actor, bot } = yield* readSafetyAuthority(client, serverId, job.actorId)
        const all = (yield* client.channels.fetchAll(serverId, { timeoutMs: 5000 })).filter(
            (channel) => channel.guildId === serverId && channelKind(channel.type) !== undefined,
        )
        const byId = new Map(all.map((channel) => [channel.id, channel]))
        const hasBaseRead = (channel: GuildChannel) => {
            if (channel.type === ChannelType.Category) return false
            const actorBits = client.permissions.calculate({ guild, member: actor, roles, channel })
            const botBits = client.permissions.calculate({ guild, member: bot, roles, channel })
            return has(actorBits, READ_REQUIRED) && has(botBits, READ_REQUIRED)
        }
        const permittedNonCategories = all.filter(hasBaseRead)
        const readableNonCategories = permittedNonCategories.filter((channel) =>
            mcpChannelAllowed(job.filterMode, job.channelIds, [channel.id, channel.parentId]),
        )
        const readableIds = new Set(readableNonCategories.map((channel) => channel.id))
        const neededCategoryIds = new Set(
            readableNonCategories
                .map((channel) => channel.parentId)
                .filter((id): id is string => typeof id === "string" && byId.has(id)),
        )
        const shown = all.filter((channel) => readableIds.has(channel.id) || neededCategoryIds.has(channel.id))
        const channels: McpReadChannel[] = sorted(shown).map(({ channel, parentId }) => ({
            id: channel.id,
            type: channelKind(channel.type)!,
            name: label(channel.name, channel.id),
            parentId,
            ...("topic" in channel && typeof channel.topic === "string" && channel.topic.trim()
                ? { topic: clip(channel.topic.trim(), 300, "") }
                : {}),
        }))

        const parentCanPrivate = new Map<string, boolean>()
        for (const channel of permittedNonCategories) {
            const kind = channelKind(channel.type)
            if (!kind || !threadParentKinds.has(kind)) continue
            const actorBits = client.permissions.calculate({ guild, member: actor, roles, channel })
            const botBits = client.permissions.calculate({ guild, member: bot, roles, channel })
            parentCanPrivate.set(
                channel.id,
                has(actorBits, Permissions.ManageThreads) && has(botBits, Permissions.ManageThreads),
            )
        }

        const activeThreads = (yield* client.threads.fetchActive(serverId, { timeoutMs: 5000 })).filter((thread) => {
            const parent = byId.get(thread.parentId)
            if (!parent || !parentCanPrivate.has(parent.id)) return false
            if (!mcpChannelAllowed(job.filterMode, job.channelIds, [thread.id, parent.id, parent.parentId]))
                return false
            if (thread.type === ChannelType.PrivateThread) return parentCanPrivate.get(parent.id) === true
            return true
        })

        const threads: McpReadThread[] = activeThreads.slice(0, MAX_THREADS).map((thread) => ({
            id: thread.id,
            parentId: thread.parentId,
            name: label(thread.name, thread.id),
            archived: thread.archived,
            private: thread.type === ChannelType.PrivateThread,
        }))

        return {
            type: "channels" as const,
            channels,
            threads,
            threadsTruncated: activeThreads.length > MAX_THREADS,
        } satisfies McpReadResult
    })
}

function readChannelMessages(
    client: Client,
    serverId: string,
    job: McpReadReadyJob,
    work: Extract<McpReadReadyJob["work"], { type: "messages" }>,
) {
    return Effect.gen(function* () {
        const { guild, roles, actor, bot } = yield* readSafetyAuthority(client, serverId, job.actorId)
        const all = (yield* client.channels.fetchAll(serverId, { timeoutMs: 5000 })).filter(
            (channel) => channel.guildId === serverId,
        )
        const byId = new Map(all.map((channel) => [channel.id, channel]))

        let targetChannel: GuildChannel | undefined = byId.get(work.channelId)
        let parentChannel: GuildChannel | undefined
        let isPrivateThread = false

        if (!targetChannel) {
            const fetched = yield* client.channels
                .fetch(work.channelId, { timeoutMs: 5000 })
                .pipe(Effect.catch(() => Effect.succeed(undefined)))
            if (fetched && isThreadChannel(fetched) && fetched.guildId === serverId) {
                targetChannel = fetched
                parentChannel = byId.get(fetched.parentId)
                isPrivateThread = fetched.type === ChannelType.PrivateThread
            }
        } else if (isThreadChannel(targetChannel)) {
            parentChannel = byId.get(targetChannel.parentId)
            isPrivateThread = targetChannel.type === ChannelType.PrivateThread
        }

        if (!targetChannel || targetChannel.type === ChannelType.Category) {
            return yield* Effect.fail("Channel or thread not found in this server")
        }
        if (targetChannel.type === ChannelType.Forum || targetChannel.type === ChannelType.Media) {
            return yield* Effect.fail(
                "Forum and Media channels hold posts as threads. Call neonflux_list_channels to pick a post thread ID",
            )
        }
        if (
            !isThreadChannel(targetChannel) &&
            targetChannel.type !== ChannelType.Text &&
            targetChannel.type !== ChannelType.Announcement
        ) {
            return yield* Effect.fail("Messages can only be read in text, announcement or thread channels")
        }
        if (isThreadChannel(targetChannel) && !parentChannel) {
            return yield* Effect.fail("Parent channel for this thread could not be verified")
        }

        const candidateIds = parentChannel
            ? [targetChannel.id, parentChannel.id, parentChannel.parentId]
            : [targetChannel.id, targetChannel.parentId]
        if (!mcpChannelAllowed(job.filterMode, job.channelIds, candidateIds)) {
            return yield* Effect.fail("This channel is blocked by the MCP token's channel filter")
        }

        const permChannel = parentChannel ?? targetChannel
        const actorBits = client.permissions.calculate({ guild, member: actor, roles, channel: permChannel })
        const botBits = client.permissions.calculate({ guild, member: bot, roles, channel: permChannel })
        if (!has(botBits, READ_REQUIRED)) {
            return yield* Effect.fail("NeonFlux lacks View channel or Read message history in this channel")
        }
        if (!has(actorBits, READ_REQUIRED)) {
            return yield* Effect.fail(
                "The manager who created this MCP token cannot read message history in this channel",
            )
        }
        if (
            isPrivateThread &&
            (!has(botBits, Permissions.ManageThreads) || !has(actorBits, Permissions.ManageThreads))
        ) {
            return yield* Effect.fail(
                "Reading a private thread requires Manage threads for both NeonFlux and the token creator",
            )
        }

        const page = yield* client.messages.fetchHistory(
            targetChannel.id,
            { limit: work.limit, ...(work.before ? { before: work.before } : {}) },
            { timeoutMs: 5000 },
        )
        const verified = page
            .filter((message) => message.channelId === targetChannel.id && (message.guildId ?? serverId) === serverId)
            .slice(0, work.limit)

        return {
            type: "messages" as const,
            channelId: targetChannel.id,
            channelName: label(targetChannel.name, targetChannel.id),
            messages: verified.map(mapMessage),
            hasMore: verified.length === work.limit,
        } satisfies McpReadResult
    })
}

function runReadJob(client: Client, serverId: string, job: McpReadReadyJob): Effect.Effect<McpReadResult, unknown> {
    if (job.work.type === "channels") return readReadableChannels(client, serverId, job)
    return readChannelMessages(client, serverId, job, job.work)
}

/** Handles queued live MCP channel and message read jobs for one server */
export function processDashboardMcpPass(store: DashboardMcpStore, serverId: string, client: Client) {
    return Effect.gen(function* () {
        const { jobs } = yield* store.ready(serverId)
        for (const job of jobs) {
            const outcome = yield* runReadJob(client, serverId, job).pipe(
                Effect.map((result) => ({ ok: true as const, result })),
                Effect.catch((error) =>
                    Effect.succeed({
                        ok: false as const,
                        error:
                            typeof error === "string"
                                ? clip(error, 500, "")
                                : "Could not read channel data from Fluxer. Check bot permissions and try again",
                    }),
                ),
            )
            yield* store.answer(serverId, job.id, outcome).pipe(Effect.ignore)
        }
    })
}
