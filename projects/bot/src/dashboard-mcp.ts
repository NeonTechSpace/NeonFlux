import {
    MCP_CREATOR_REFUSED,
    mcpChannelAllowed,
    type McpReadChannel,
    type McpReadMessage,
    type McpReadReadyJob,
    type McpReadResult,
    type McpReadRole,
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
import type { DashboardMcpAnswer, DashboardMcpStore } from "./dashboard-mcp-store.ts"
import { pauseFix } from "./permission-fix.ts"
import { clip } from "./reply-style.ts"
import { readSafetyAuthority, type SafetyAuthority } from "./safety-permissions.ts"
import { dashboardPage } from "./signalled-worker.ts"
import { sorted } from "./structure.ts"

const READ_REQUIRED = Permissions.ViewChannel | Permissions.ReadMessageHistory
const MAX_CHANNELS = 500
const MAX_ROLES = 500
const MAX_THREADS = 200

function channelKind(type: GuildChannel["type"]): McpReadChannel["type"] | undefined {
    switch (type) {
        case ChannelType.Category:
            return "category"
        case ChannelType.Text:
            return "text"
        case ChannelType.Voice:
            return "voice"
        case ChannelType.Stage:
            return "stage"
        case ChannelType.Announcement:
            return "announcement"
        case ChannelType.Forum:
            return "forum"
        case ChannelType.Media:
            return "media"
        case ChannelType.Link:
            return "link"
        default:
            return undefined
    }
}

const threadParentKinds = new Set<McpReadChannel["type"]>(["text", "announcement", "forum", "media"])
const has = (bits: bigint, perm: bigint) => (bits & perm) === perm
const label = (name: string | undefined, id: string) => clip(name?.trim() ? name : id, 100, "")
const clampInt = (value: number | undefined, min: number, max: number) =>
    Math.max(min, Math.min(max, Number.isFinite(value) ? Math.trunc(value!) : min))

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

function readReadableChannels(
    client: Client,
    serverId: string,
    job: McpReadReadyJob,
    work: Extract<McpReadReadyJob["work"], { type: "channels" }>,
    { guild, roles, actor, bot }: SafetyAuthority,
) {
    return Effect.gen(function* () {
        const all = (yield* client.channels.fetchAll(serverId, { timeoutMs: 5000 })).filter(
            (channel) => channel.guildId === serverId && channelKind(channel.type) !== undefined,
        )
        const byId = new Map(all.map((channel) => [channel.id, channel]))
        const mapChannels = (shown: readonly GuildChannel[]): McpReadChannel[] =>
            sorted(shown)
                .slice(0, MAX_CHANNELS)
                .map(({ channel, parentId }) => ({
                    id: channel.id,
                    type: channelKind(channel.type)!,
                    name: label(channel.name, channel.id),
                    parentId,
                    ...("topic" in channel && typeof channel.topic === "string" && channel.topic.trim()
                        ? { topic: clip(channel.topic.trim(), 300, "") }
                        : {}),
                }))

        if (work.catalogOnly) {
            const canView = (channel: GuildChannel) => {
                const actorBits = client.permissions.calculate({ guild, member: actor, roles, channel })
                const botBits = client.permissions.calculate({ guild, member: bot, roles, channel })
                return has(actorBits, Permissions.ViewChannel) && has(botBits, Permissions.ViewChannel)
            }
            const visibleNonCategories = all.filter(
                (channel) => channel.type !== ChannelType.Category && canView(channel),
            )
            const visibleIds = new Set(visibleNonCategories.map((channel) => channel.id))
            const neededCategoryIds = new Set(
                visibleNonCategories
                    .map((channel) => channel.parentId)
                    .filter(
                        (id): id is string => typeof id === "string" && byId.get(id)?.type === ChannelType.Category,
                    ),
            )
            const shown = all.filter(
                (channel) =>
                    visibleIds.has(channel.id) ||
                    neededCategoryIds.has(channel.id) ||
                    (channel.type === ChannelType.Category && canView(channel)),
            )
            return {
                type: "channels" as const,
                channels: mapChannels(shown),
                threads: [],
                threadsTruncated: false,
            } satisfies McpReadResult
        }

        const hasBaseRead = (channel: GuildChannel) => {
            const kind = channelKind(channel.type)
            if (!kind || !threadParentKinds.has(kind)) return false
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
                .filter((id): id is string => typeof id === "string" && byId.get(id)?.type === ChannelType.Category),
        )
        const shown = all.filter((channel) => readableIds.has(channel.id) || neededCategoryIds.has(channel.id))
        const channels = mapChannels(shown)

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

function readServerRoles({ roles }: SafetyAuthority) {
    const mapped: McpReadRole[] = [...roles]
        .sort((a, b) => b.position - a.position || (a.id === b.id ? 0 : BigInt(a.id) < BigInt(b.id) ? -1 : 1))
        .slice(0, MAX_ROLES)
        .map((role) => ({
            id: role.id,
            name: label(role.name, role.id),
            position: clampInt(role.position, 0, 10000),
            color: clampInt(role.color, 0, 0xffffff),
            hoist: role.hoist === true,
            managed: role.managed,
            mentionable: role.mentionable === true,
        }))
    return Effect.succeed({ type: "roles" as const, roles: mapped } satisfies McpReadResult)
}

function readChannelMessages(
    client: Client,
    serverId: string,
    job: McpReadReadyJob,
    work: Extract<McpReadReadyJob["work"], { type: "messages" }>,
    { guild, roles, actor, bot }: SafetyAuthority,
) {
    return Effect.gen(function* () {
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
            return yield* Effect.fail("This AI access key may not read this channel")
        }

        const permChannel = parentChannel ?? targetChannel
        const actorBits = client.permissions.calculate({ guild, member: actor, roles, channel: permChannel })
        const botBits = client.permissions.calculate({ guild, member: bot, roles, channel: permChannel })
        if (!has(botBits, READ_REQUIRED)) {
            return yield* Effect.fail("NeonFlux lacks View channel or Read message history in this channel")
        }
        if (!has(actorBits, READ_REQUIRED)) {
            return yield* Effect.fail(
                "The member who created this AI access key cannot read message history in this channel",
            )
        }
        if (
            isPrivateThread &&
            (!has(botBits, Permissions.ManageThreads) || !has(actorBits, Permissions.ManageThreads))
        ) {
            return yield* Effect.fail(
                "Reading a private thread requires Manage threads for both NeonFlux and the member who created the key",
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

function runReadJob(
    client: Client,
    serverId: string,
    job: McpReadReadyJob,
    authority: SafetyAuthority,
): Effect.Effect<McpReadResult, unknown> {
    if (job.work.type === "manager")
        return Effect.succeed({
            type: "manager" as const,
            originServerId: authority.guild.id,
            actorId: authority.actorId,
            managerAuthorized: true as const,
        })
    if (job.work.type === "channels") return readReadableChannels(client, serverId, job, job.work, authority)
    if (job.work.type === "roles") return readServerRoles(authority)
    return readChannelMessages(client, serverId, job, job.work, authority)
}

const readFailure = (error: unknown) =>
    typeof error === "string"
        ? clip(error, 500, "")
        : (pauseFix(error) ?? "Could not read server data from Fluxer. Check bot permissions and try again")

/**
 * Reads the key's creator once, which every job needs, and refuses the job when they no longer manage the server. The answer carries
 * what that read showed, so a chat read or a change also counts as a check of the creator. A failed read says nothing about them
 */
function answerReadJob(client: Client, serverId: string, job: McpReadReadyJob): Effect.Effect<DashboardMcpAnswer> {
    return Effect.gen(function* () {
        const authority = yield* readSafetyAuthority(client, serverId, job.actorId, {
            permission: Permissions.ManageGuild,
        }).pipe(
            // The server has no such member, so the creator left
            Effect.catch((error) =>
                error.operation === "actor" && error.memberAbsent ? Effect.succeed(undefined) : Effect.fail(error),
            ),
        )
        if (!authority || !(authority.isOwner || authority.isAdmin || authority.nativePermissionAuthorized))
            return { ok: false as const, creatorManages: false, error: MCP_CREATOR_REFUSED }
        return yield* runReadJob(client, serverId, job, authority).pipe(
            Effect.map((result) => ({ ok: true as const, creatorManages: true as const, result })),
            Effect.catch((error) =>
                Effect.succeed({ ok: false as const, creatorManages: true, error: readFailure(error) }),
            ),
        )
    }).pipe(Effect.catch((error) => Effect.succeed({ ok: false as const, error: readFailure(error) })))
}

/** Handles live MCP reads and checks of a key's creator for one server */
export function processDashboardMcpPass(store: DashboardMcpStore, serverId: string, client: Client) {
    return Effect.gen(function* () {
        const { jobs } = yield* store.ready(serverId)
        // An assistant often reads several channels at once and waits for all of them
        yield* Effect.forEach(
            jobs,
            (job) =>
                answerReadJob(client, serverId, job).pipe(
                    Effect.flatMap((answer) => store.answer(serverId, job.id, answer).pipe(Effect.ignore)),
                ),
            { concurrency: 4, discard: true },
        )
        return dashboardPage(jobs)
    })
}
