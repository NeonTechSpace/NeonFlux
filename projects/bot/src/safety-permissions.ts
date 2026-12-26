import { fetchChannelsBatchEffect } from "@neontechspace/fluxerly/bulk"
import {
    calculatePermissionsForRoles,
    permissionBits,
    hierarchy,
    isThreadChannel,
    errors,
    Permissions,
    UserOperationError,
    type Client,
    type Guild,
    type GuildMember,
    type GuildRole,
    type GuildChannel,
    type User,
} from "@neontechspace/fluxerly/effect"
import { Clock, Context, Data, Effect } from "effect"
import { readNativeMember } from "./member-evidence.ts"
import { noticeThread, threadForgets } from "./thread-memory.ts"

export const nativeHumanAccount = (user: User | undefined) => !!user && !user.isBot && !user.isSystem
export const nativeBotAccount = (user: User | undefined) => !!user && user.isBot && !user.isSystem
/**
 * A fresh read of an account, the bot's own when userId is left out. Undefined means Fluxer answered with no valid account.
 * The SDK rejects bot and system flags that are not booleans, so isBot and isSystem are exact. Transport failures still fail
 */
export function readNativeAccount(client: Client, userId?: string) {
    return (
        userId === undefined
            ? client.users.fetchSelf({ timeoutMs: 5000 })
            : client.users.fetch(userId, { timeoutMs: 5000 })
    ).pipe(
        Effect.catch((error) =>
            error instanceof UserOperationError && error.status !== null
                ? Effect.succeed(undefined)
                : Effect.fail(error),
        ),
    )
}
type PermissionReadOperation = "self" | "guild" | "roles" | "actor" | "bot" | "channel" | "target"

export class SafetyPermissionError extends Data.TaggedError("SafetyPermissionError")<{
    readonly stage: "identity" | "permissions" | "target" | "channel" | "private-channel"
    readonly operation?: PermissionReadOperation
    /** Fluxer answered that what was read does not exist */
    readonly notFound?: boolean
    /** Fluxer answered that this server has no such member, not only that something is missing */
    readonly memberAbsent?: boolean
    readonly status?: number
    readonly retryAfterMs?: number
}> {}

function permissionReadError(error: unknown, operation: PermissionReadOperation) {
    const status = errors.status(error)
    const retryAfterMs = errors.retryAfterMs(error)
    return new SafetyPermissionError({
        stage: "permissions",
        operation,
        ...(errors.isNotFound(error) ? { notFound: true } : {}),
        ...(errors.isNotFound(error, "member") ? { memberAbsent: true } : {}),
        ...(status !== undefined ? { status } : {}),
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    })
}

/** The bot's own ID as the gateway's READY reported it. Startup work before the first READY reads it fresh */
export function readAuthenticatedBotId(client: Client) {
    return client.users.getOrFetchSelf().pipe(Effect.map((user) => user.id))
}

/** Whether a member is timed out at a moment. A timestamp the SDK cannot read counts as unknown, which callers treat as timed out (they test for "none") */
export function memberTimeout(client: Client, member: Pick<GuildMember, "communicationDisabledUntil">, now: number) {
    try {
        return client.members.timeoutState(member, { now: new Date(now) })
    } catch {
        return "unknown" as const
    }
}

const SHARED_READ_MS = 5000
const sharedReads = new WeakMap<Client, Map<string, number>>()
const SharesReads = Context.Reference<boolean>("neonflux/SharesReads", { defaultValue: () => false })
/** Lets work that comes in bursts, such as dashboard changes, joins and greetings, share its server reads. Everything else reads fresh */
export const shareServerReads = Effect.provideService(SharesReads, true)
/**
 * The server, its roles and the bot's own member for a decision. Several dashboard changes or joins in a row share one read for 5 seconds,
 * so they do not use up Fluxer's limit. In that time these come from the SDK's cache, which the read filled and gateway events keep
 * current. The member who asks and their target are never shared
 */
export function serverReads(client: Client, serverId: string) {
    const share = <A, E, R, E2, R2>(
        kind: string,
        cached: () => Effect.Effect<A, E, R>,
        fresh: () => Effect.Effect<A, E2, R2>,
    ) =>
        Effect.gen(function* () {
            if (!(yield* SharesReads)) return yield* fresh()
            const now = yield* Clock.currentTimeMillis,
                reads = sharedReads.get(client) ?? new Map<string, number>(),
                key = `${serverId} ${kind}`
            sharedReads.set(client, reads)
            const age = now - (reads.get(key) ?? -Infinity)
            if (age >= 0 && age < SHARED_READ_MS) return yield* cached()
            const value = yield* fresh()
            reads.set(key, now)
            return value
        })
    return {
        guild: share(
            "guild",
            () => client.guilds.getOrFetch(serverId),
            () => client.guilds.fetch(serverId),
        ),
        roles: share(
            "roles",
            () => client.roles.getAllOrFetch(serverId),
            () => client.roles.fetchAll(serverId),
        ),
        bot: (userId: string) =>
            share(
                "bot",
                () => client.members.getOrFetch({ guildId: serverId, userId }),
                () => client.members.fetch({ guildId: serverId, userId }),
            ),
    }
}

export type SafetyAuthority = {
    actorId: string
    roleIds: string[]
    isOwner: boolean
    isAdmin: boolean
    nativePermissionAuthorized: boolean
    botId: string
    botPermissionAuthorized: boolean
    actorCanManageTarget: boolean
    botCanManageTarget: boolean
    targetProtected: boolean
    targetPresent: boolean
    guild: Guild
    roles: readonly GuildRole[]
    actor: GuildMember
    bot: GuildMember
    target?: GuildMember
    channel?: GuildChannel
    /** The channel a thread takes its permissions from */
    parentChannel?: GuildChannel
    /** The bot's server-wide permissions, without channel overwrites */
    botServerPermissions: bigint
    /** Whether the actor is currently timed out in this server, treating an unreadable timeout timestamp as timed out */
    actorTimedOut: boolean
    /** The actor's roles that rank below NeonFlux, the only ones a bot-only right counts through. None while the actor is timed out */
    rightRoleIds: string[]
    /** The actor can view the channel of this read. It needs none when no channel was read */
    actorViewsChannel: boolean
}

/** Everything that posts in a channel or its threads. Locks and closed tickets deny these bits */
export const postingPermissions =
    Permissions.SendMessages |
    Permissions.SendMessagesInThreads |
    Permissions.CreatePublicThreads |
    Permissions.CreatePrivateThreads
/** The posting bits the bot holds server-wide, as decimal. Fluxer lets a bot stop denying only permissions it holds, so a lock or close owns no other thread bit */
export const restorablePostingBits = (botServerPermissions: bigint) => String(botServerPermissions & postingPermissions)
/** Bits a lock or ticket grant owns. Lock, unlock, close and reopen grants carry them, and their execution refuses a grant without them */
export const ownedPostingBits = (grant: { readonly ownedPermissions?: string | undefined }) =>
    BigInt(grant.ownedPermissions ?? "0") & postingPermissions
/**
 * Fluxer lets a bot lift a denial only of permissions it holds in the channel, and a denial for everyone also takes
 * them from the bot. A lock or close therefore first allows the bot the bits it is about to deny, unless it is an
 * Administrator or already has them
 */
export function allowBotPosting(
    client: Client,
    channelId: string,
    botId: string,
    botServerPermissions: bigint,
    owned: bigint,
    own: { readonly allow: bigint; readonly deny: bigint } | undefined,
    options?: Parameters<Client["channels"]["setPermissionOverwrite"]>[2],
) {
    return permissionBits.has(botServerPermissions, "Administrator") ||
        permissionBits.overwriteSatisfies(own, { allow: owned, deny: 0n })
        ? Effect.void
        : client.channels.setPermissionOverwrite(
              channelId,
              permissionBits.overwrite({
                  id: botId,
                  type: "member",
                  allow: (own?.allow ?? 0n) | owned,
                  deny: (own?.deny ?? 0n) & ~owned,
              }),
              options,
          )
}

/** The channel fields of a permission calculation, with the parent channel a thread needs */
export const channelPermissionInput = (authority: {
    readonly channel?: GuildChannel | undefined
    readonly parentChannel?: GuildChannel | undefined
}) =>
    authority.channel
        ? { channel: authority.channel, ...(authority.parentChannel ? { parentChannel: authority.parentChannel } : {}) }
        : {}

export function readSafetyAuthority(
    client: Client,
    serverId: string,
    actorId: string,
    options: {
        permission?: bigint
        targetId?: string
        allowAbsentTarget?: boolean
        channelId?: string
        /** Evaluation reads the bot's cached copies and reads Fluxer only for what is missing. Actions leave it out and read fresh, see serverReads */
        cached?: boolean
    } = {},
) {
    const read = <A, E, R>(operation: Effect.Effect<A, E, R>, name: PermissionReadOperation) =>
        operation.pipe(
            // Fluxerly's default 30-second deadline includes its rate-limit waits and the request
            Effect.timeout("30 seconds"),
            Effect.mapError((error) => permissionReadError(error, name)),
        )
    const evaluate = Effect.gen(function* () {
        const botId = yield* read(readAuthenticatedBotId(client), "self")
        const server = serverReads(client, serverId)
        // A channel read enters the SDK's cache, so later handlers of the same message find the channel's parent without reading it again
        const readChannel = (id: string) => {
            const forgets = threadForgets(client)
            return read(
                (options.cached ? client.channels.getOrFetch(id) : client.channels.fetch(id)).pipe(
                    Effect.tap((found) =>
                        Effect.sync(() => {
                            if (found.id === id && found.guildId === serverId) noticeThread(client, found, forgets)
                        }),
                    ),
                ),
                "channel",
            )
        }
        // The reads run side by side, since people wait for the slowest of them. Their results are looked at in one order, so a failure
        // reads the same whichever of them came first
        const guildRead = read(options.cached ? client.guilds.getOrFetch(serverId) : server.guild, "guild"),
            rolesRead = read(options.cached ? client.roles.getAllOrFetch(serverId) : server.roles, "roles"),
            actorRead = Effect.suspend(() =>
                read(
                    options.cached
                        ? client.members.getOrFetch({ guildId: serverId, userId: actorId })
                        : client.members.fetch({ guildId: serverId, userId: actorId }),
                    "actor",
                ),
            ),
            botRead = Effect.suspend(() =>
                read(options.cached ? client.members.getOrFetchSelf(serverId) : server.bot(botId), "bot"),
            ),
            targetRead = Effect.suspend(() =>
                read(
                    readNativeMember(client, serverId, options.targetId!, {
                        allowAbsent: options.allowAbsentTarget === true,
                        cached: options.cached === true,
                    }),
                    "target",
                ),
            )
        const found = yield* Effect.all(
            {
                guild: Effect.exit(guildRead),
                roles: Effect.exit(rolesRead),
                actor: Effect.exit(actorRead),
                // Protections act as the bot itself, so its member is read once
                bot: actorId === botId ? Effect.succeed(undefined) : Effect.exit(botRead),
                channel: options.channelId ? Effect.exit(readChannel(options.channelId)) : Effect.succeed(undefined),
                target: options.targetId ? Effect.exit(targetRead) : Effect.succeed(undefined),
            },
            { concurrency: "unbounded" },
        )
        const guild = yield* found.guild
        let roles = yield* found.roles
        const actor = yield* found.actor,
            bot = found.bot ? yield* found.bot : actor
        if (
            guild.id !== serverId ||
            actor.guildId !== serverId ||
            actor.userId !== actorId ||
            bot.guildId !== serverId ||
            bot.userId !== botId ||
            roles.some((role) => role.guildId !== serverId)
        ) {
            return yield* Effect.fail(new SafetyPermissionError({ stage: "identity" }))
        }
        const channel = found.channel ? yield* found.channel : undefined
        if (channel && (channel.id !== options.channelId || channel.guildId !== serverId)) {
            return yield* Effect.fail(new SafetyPermissionError({ stage: "channel" }))
        }
        // A thread has no overwrites and takes its permissions from its parent channel
        const parentId = channel && isThreadChannel(channel) ? channel.parentId : undefined
        const parentChannel = parentId ? yield* readChannel(parentId) : undefined
        if (parentChannel && (parentChannel.id !== parentId || parentChannel.guildId !== serverId)) {
            return yield* Effect.fail(new SafetyPermissionError({ stage: "channel" }))
        }
        const target = found.target ? (yield* found.target).member : undefined
        if (target && (target.guildId !== serverId || target.userId !== options.targetId)) {
            return yield* Effect.fail(new SafetyPermissionError({ stage: "target" }))
        }
        // A member holding a role the list lacks shows that a cached or shared list missed a change
        if (
            (options.cached || (yield* SharesReads)) &&
            [actor, bot, target].some((member) => member?.roleIds.some((id) => !roles.some((role) => role.id === id)))
        ) {
            roles = yield* read(client.roles.fetchAll(serverId), "roles")
        }
        const readAt = yield* Clock.currentTimeMillis
        return yield* Effect.try({
            try: (): SafetyAuthority => {
                const actorBits = client.permissions.calculate({
                    guild,
                    member: actor,
                    roles,
                    ...channelPermissionInput({ channel, parentChannel }),
                })
                const botBits = client.permissions.calculate({
                    guild,
                    member: bot,
                    roles,
                    ...channelPermissionInput({ channel, parentChannel }),
                })
                const targetBits = target ? client.permissions.calculate({ guild, member: target, roles }) : 0n
                const botServerPermissions = client.permissions.calculate({ guild, member: bot, roles })
                const targetProtected =
                    options.targetId !== undefined &&
                    (options.targetId === actorId ||
                        options.targetId === botId ||
                        options.targetId === guild.ownerId ||
                        permissionBits.has(targetBits, "Administrator"))
                const actorTimedOut = memberTimeout(client, actor, readAt) !== "none"
                return {
                    actorId,
                    roleIds: [...new Set([serverId, ...actor.roleIds])],
                    isOwner: guild.ownerId === actorId,
                    isAdmin: permissionBits.has(actorBits, "Administrator"),
                    nativePermissionAuthorized:
                        options.permission === undefined || (actorBits & options.permission) === options.permission,
                    botId,
                    botPermissionAuthorized:
                        options.permission === undefined || (botBits & options.permission) === options.permission,
                    actorCanManageTarget:
                        !targetProtected && (!target || hierarchy.canManage({ guild, actor, target, roles })),
                    botCanManageTarget:
                        !targetProtected && (!target || hierarchy.canManage({ guild, actor: bot, target, roles })),
                    targetProtected,
                    targetPresent: target !== undefined,
                    guild,
                    roles,
                    actor,
                    bot,
                    botServerPermissions,
                    actorTimedOut,
                    // A member timed out by anyone holds no right until it ends, so a timeout stops a hacked account here too
                    rightRoleIds: !actorTimedOut
                        ? hierarchy
                              .partitionManageableRoles({ guild, actor: bot, roleIds: actor.roleIds, roles })
                              .manageable.map((role) => role.id)
                        : [],
                    actorViewsChannel: !channel || (actorBits & Permissions.ViewChannel) !== 0n,
                    ...(target ? { target } : {}),
                    ...(channel ? { channel } : {}),
                    ...(parentChannel ? { parentChannel } : {}),
                }
            },
            catch: () => new SafetyPermissionError({ stage: "permissions" }),
        })
    })
    return evaluate.pipe(
        Effect.catch((error) =>
            error instanceof SafetyPermissionError && error.retryAfterMs !== undefined && error.retryAfterMs <= 60000
                ? Effect.sleep(error.retryAfterMs).pipe(Effect.andThen(evaluate))
                : Effect.fail(error),
        ),
        Effect.mapError((error) =>
            error instanceof SafetyPermissionError ? error : new SafetyPermissionError({ stage: "permissions" }),
        ),
    )
}

/**
 * The roles that can view the channel an authority read, when only roles can: Each role other than the everyone role that views it held
 * alone beside the everyone role, leaving out Administrator roles, which may read every answer anyway. Holding several roles never shows a
 * channel that none of them shows alone. Undefined when the everyone role views it, a member overwrite lets someone other than the bot view
 * it, or its overwrites were not reported. The bot's own member overwrite is how NeonFlux enters a staff channel, so it is ignored. A role
 * the bot holds still counts, since Fluxer does not mark a role as the bot's own and members may hold it too. A thread follows its parent,
 * so a private thread in a public channel counts as public
 */
export function channelViewerRoles(
    authority: Pick<SafetyAuthority, "guild" | "roles" | "channel" | "parentChannel" | "botId">,
): string[] | undefined {
    const channel = authority.parentChannel ?? authority.channel
    if (!channel) return undefined
    const overwrites = "permissionOverwrites" in channel ? channel.permissionOverwrites : undefined
    if (overwrites === undefined) return undefined
    const views = (role?: GuildRole) =>
        permissionBits.has(
            calculatePermissionsForRoles({
                guild: authority.guild,
                roleIds: role ? [role.id] : [],
                roles: authority.roles,
                channel,
            }),
            "ViewChannel",
        )
    if (
        views() ||
        overwrites.some(
            (item) =>
                item.type === "member" && item.id !== authority.botId && permissionBits.has(item.allow, "ViewChannel"),
        )
    )
        return undefined
    return authority.roles
        .filter(
            (role) =>
                !hierarchy.isEveryoneRole(role, authority.guild.id) &&
                !permissionBits.has(role.permissions, "Administrator") &&
                views(role),
        )
        .map((role) => role.id)
}

/**
 * Read fresh channels in input order. Fluxerly already fetches omitted channels such as threads individually.
 * A failed batch must stop the operation, including when a channel belongs to another server
 */
export function readChannels(client: Client, serverId: string, ids: readonly string[]) {
    return Effect.gen(function* () {
        if (ids.length === 0) return []
        const batch = yield* fetchChannelsBatchEffect(client, serverId, ids, { timeoutMs: 5000 })
        const channels: GuildChannel[] = []
        for (const id of ids) {
            const found = batch.channels.get(id)
            if (found) {
                channels.push(found)
                continue
            }
            const failure = batch.failed.get(id)
            if (failure !== undefined) return yield* Effect.fail(failure)
            return yield* Effect.fail(new SafetyPermissionError({ stage: "channel", notFound: true }))
        }
        return channels
    })
}

export function verifyPrivateAuthor(client: Client, channelId: string, authorId: string) {
    return client.directMessages.fetch(channelId, { timeoutMs: 5000 }).pipe(
        Effect.flatMap((channel) =>
            channel.id === channelId &&
            channel.type === "dm" &&
            channel.recipients.some(
                (recipient) => recipient.id === authorId && !recipient.isBot && !recipient.isSystem,
            ) &&
            channel.recipients.every((recipient) => recipient.id === authorId || recipient.isBot)
                ? Effect.void
                : Effect.fail(new SafetyPermissionError({ stage: "private-channel" })),
        ),
        Effect.mapError(() => new SafetyPermissionError({ stage: "private-channel" })),
    )
}
