import type {
    LockdownFeatureToggle,
    LockdownPhase,
    LockdownPlanRow,
    LockdownWorkRow,
} from "@neonflux/contracts/lockdown"
import {
    calculatePermissionsForRoles,
    ChannelType,
    errors,
    guildFeatures,
    hierarchy,
    ignoreNotFound,
    isThreadChannel,
    permissionBits,
    Permissions,
    type Client,
    type GuildChannel,
    type GuildRole,
} from "@neontechspace/fluxerly/effect"
import { Cause, Data, Effect, Exit } from "effect"
import { overwriteSnapshot } from "./action-executor.ts"
import { contained, warnFailure } from "./contained.ts"
import {
    allowBotPosting,
    postingPermissions,
    readAuthenticatedBotId,
    readSafetyAuthority,
} from "./safety-permissions.ts"

export class LockdownPlanError extends Data.TaggedError("LockdownPlanError")<{}> {}

// Fluxer's edge answers a plain 429 with a five second wait when busy, and a wait as long as the timeout fails the write unsent
const options = { timeoutMs: 15000, auditReason: "NeonFlux lockdown" }
/**
 * A write's result. A write known unsent, or that Fluxer answered with a 429, may go again, so a raid does not leave a channel open waiting for
 * staff. Fluxer refusing it fails, and an unknown result stays uncertain and is never repeated
 */
const writeOutcome = (operation: Effect.Effect<unknown, unknown>) =>
    Effect.gen(function* () {
        const result = yield* Effect.exit(operation)
        if (Exit.isSuccess(result)) return "done" as const
        if (Cause.hasInterrupts(result.cause)) return yield* Effect.failCause(result.cause)
        const write = errors.classifyWrite(result.cause)
        if (write === "retry" || errors.outcome(result.cause) === "notDispatched") return "retry" as const
        return write === "rejected" ? ("failed" as const) : ("uncertain" as const)
    })
/** The channels whose chat a lockdown stops. Threads follow their parent, and a category holds no chat */
const lockableTypes: readonly unknown[] = [
    ChannelType.Text,
    ChannelType.Announcement,
    ChannelType.Forum,
    ChannelType.Media,
    ChannelType.Voice,
    ChannelType.Stage,
]
type Overwrites = NonNullable<GuildChannel["permissionOverwrites"]>[number]
const memberOverwrite = (channel: GuildChannel, botId: string): Overwrites | undefined =>
    channel.permissionOverwrites?.find((item) => item.id === botId && item.type === "member")
const roleOverwrite = (channel: GuildChannel, serverId: string): Overwrites | undefined =>
    channel.permissionOverwrites?.find((item) => item.id === serverId && item.type === "role")

/** A role that runs the server rather than a role members join with. A channel only such roles view is a staff channel */
const staffPermissions =
    Permissions.Administrator |
    Permissions.ManageGuild |
    Permissions.ManageRoles |
    Permissions.ManageChannels |
    Permissions.ManageMessages |
    Permissions.BanMembers |
    Permissions.KickMembers |
    Permissions.ModerateMembers
/**
 * Whether only staff can view a channel. Many servers show channels through a member role and deny View channel to everyone, so a denial for
 * everyone alone does not make a channel private. A member overwrite, as a ticket has, shows it to one person, not to a role. staffRoleIds
 * are roles staff named as such, which may hold no permission of their own
 */
export function privateChannel(
    channel: GuildChannel,
    serverId: string,
    roles: readonly GuildRole[],
    staffRoleIds: readonly string[] = [],
) {
    const views = (roleIds: readonly string[]) =>
        permissionBits.has(
            calculatePermissionsForRoles({
                guild: { id: serverId },
                roles,
                roleIds,
                ...(isThreadChannel(channel) || channel.permissionOverwrites === undefined ? {} : { channel }),
            }),
            "ViewChannel",
        )
    return (
        !views([]) &&
        !roles.some(
            (role) =>
                !hierarchy.isEveryoneRole(role, serverId) &&
                !staffRoleIds.includes(role.id) &&
                (role.permissions & staffPermissions) === 0n &&
                views([role.id]),
        )
    )
}
/**
 * Whether a lockdown of this channel leaves a role able to post. Fluxer applies a channel's everyone overwrite first and role overwrites
 * after it, so a role's own allow for Send messages outlives the denial. A lockdown changes only the everyone role, so it can only say so
 */
const roleStillPosts = (channel: GuildChannel, serverId: string, roles: readonly GuildRole[]) =>
    channel.permissionOverwrites?.some(
        (item) =>
            item.type === "role" &&
            item.id !== serverId &&
            (item.allow & Permissions.SendMessages) !== 0n &&
            ((roles.find((role) => role.id === item.id)?.permissions ?? 0n) & staffPermissions) === 0n,
    ) ?? false

/** One channel of a new lockdown, from the bot's fresh read. A lockdown owns only what it adds, so a !security lock keeps what it holds */
export function lockdownPlanRow(
    channel: GuildChannel,
    serverId: string,
    botId: string,
    roles: readonly GuildRole[],
    botServerPermissions: bigint,
): LockdownPlanRow | undefined {
    if (!lockableTypes.includes(channel.type)) return undefined
    const everyone = overwriteSnapshot(channel, serverId),
        own = memberOverwrite(channel, botId)
    const botBefore = own
        ? { exists: true, allow: own.allow.toString(), deny: own.deny.toString() }
        : { exists: false, allow: "0", deny: "0" }
    const row = { channelId: channel.id, everyone, botBefore }
    // Fluxer lets a bot stop denying only permissions it holds, so a lockdown owns SendMessages and the thread bits the bot holds
    const wanted = Permissions.SendMessages | (botServerPermissions & postingPermissions)
    // Private staff and ticket channels already hold nothing for everyone
    if (privateChannel(channel, serverId, roles)) return { ...row, skip: "private", bits: "0" }
    const bits = wanted & ~BigInt(everyone.deny)
    if (!bits) return { ...row, skip: "held", bits: "0" }
    // The lockdown denies these for the bot too, so it first allows them for itself, as a channel lock does
    const botSet =
        !permissionBits.has(botServerPermissions, "Administrator") &&
        !permissionBits.overwriteSatisfies(own, { allow: bits, deny: 0n })
            ? { allow: ((own?.allow ?? 0n) | bits).toString(), deny: ((own?.deny ?? 0n) & ~bits).toString() }
            : undefined
    return { ...row, bits: bits.toString(), ...(botSet ? { botSet } : {}) }
}

/** What the channels hold now, read fresh with what NeonFlux may do. canWrite is false without Manage roles */
export function readLockdownFacts(client: Client, serverId: string) {
    return Effect.gen(function* () {
        const botId = yield* readAuthenticatedBotId(client)
        const authority = yield* readSafetyAuthority(client, serverId, botId, { permission: Permissions.ManageRoles })
        const channels = yield* client.channels.fetchAll(serverId, { timeoutMs: options.timeoutMs })
        return {
            botId,
            channels,
            canWrite: authority.botPermissionAuthorized,
            botServerPermissions: authority.botServerPermissions,
            roles: authority.roles,
        }
    })
}
/** The server's channels as a lockdown plan, with those that keep a role that can still post */
export function readLockdownPlan(client: Client, serverId: string) {
    return readLockdownFacts(client, serverId).pipe(
        Effect.flatMap((facts) =>
            Effect.try({
                try: () => {
                    const rows = facts.channels.flatMap((channel) => {
                        const row = lockdownPlanRow(
                            channel,
                            serverId,
                            facts.botId,
                            facts.roles,
                            facts.botServerPermissions,
                        )
                        return row ? [{ row, channel }] : []
                    })
                    return {
                        canWrite: facts.canWrite,
                        plan: rows.map(({ row }) => row),
                        stillPostIds: rows
                            .filter(({ row, channel }) => !row.skip && roleStillPosts(channel, serverId, facts.roles))
                            .map(({ row }) => row.channelId),
                    }
                },
                catch: () => new LockdownPlanError(),
            }),
        ),
    )
}

/** Ends a live stage in a locked stage channel, disconnecting everyone. A 404 (no live stage) is a no-op, and any other failure only logs a warning */
export function endLockdownStage(client: Client, channelId: string) {
    return contained(
        client.stages.delete(channelId, { ...options, disconnectAll: true }).pipe(ignoreNotFound()),
        "A live stage could not be ended during the lockdown",
    )
}

/** Locks one channel from its fresh read. Unrelated bits the channel holds now stay as they are */
export function lockChannel(
    client: Client,
    serverId: string,
    botId: string,
    botServerPermissions: bigint,
    row: LockdownWorkRow,
    channel: GuildChannel,
    endLiveStages = false,
) {
    const bits = BigInt(row.bits),
        current = roleOverwrite(channel, serverId)
    return Effect.gen(function* () {
        const outcome = yield* writeOutcome(
            allowBotPosting(
                client,
                channel.id,
                botId,
                botServerPermissions,
                bits,
                memberOverwrite(channel, botId),
                options,
            ).pipe(
                Effect.andThen(
                    client.channels.setPermissionOverwrite(
                        channel.id,
                        permissionBits.overwrite({
                            id: serverId,
                            type: "role",
                            allow: (current?.allow ?? 0n) & ~bits,
                            deny: (current?.deny ?? 0n) | bits,
                        }),
                        options,
                    ),
                ),
            ),
        )
        if (outcome === "done" && endLiveStages && channel.type === ChannelType.Stage)
            yield* endLockdownStage(client, channel.id)
        return outcome
    })
}
/**
 * Gives one channel back only what this lockdown changed, from its fresh read. A bit no longer denied was changed by someone since and
 * stays their choice. An everyone overwrite that did not exist before and now holds nothing is removed, and NeonFlux's own allow goes
 * when it is still exactly what the lockdown set
 */
export function restoreChannel(
    client: Client,
    serverId: string,
    botId: string,
    row: LockdownWorkRow,
    channel: GuildChannel,
) {
    const current = roleOverwrite(channel, serverId),
        still = BigInt(row.bits) & (current?.deny ?? 0n)
    const writes: Effect.Effect<unknown, unknown>[] = []
    if (current && still) {
        const next = permissionBits.overwrite({
            id: serverId,
            type: "role",
            allow: (current.allow & ~still) | (BigInt(row.everyone.allow) & still),
            deny: (current.deny & ~still) | (BigInt(row.everyone.deny) & still),
        })
        writes.push(
            !row.everyone.exists && permissionBits.isEmptyOverwrite(next)
                ? client.channels.removePermissionOverwrite(channel.id, serverId, options)
                : client.channels.setPermissionOverwrite(channel.id, next, options),
        )
    }
    const own = memberOverwrite(channel, botId)
    if (row.botSet && own && own.allow.toString() === row.botSet.allow && own.deny.toString() === row.botSet.deny)
        writes.push(
            row.botBefore.exists
                ? client.channels.setPermissionOverwrite(
                      channel.id,
                      permissionBits.overwrite({
                          id: botId,
                          type: "member",
                          allow: BigInt(row.botBefore.allow),
                          deny: BigInt(row.botBefore.deny),
                      }),
                      options,
                  )
                : client.channels.removePermissionOverwrite(channel.id, botId, options),
        )
    return writeOutcome(Effect.forEach(writes, (write) => write, { discard: true }))
}
/**
 * Whether a channel holds what its phase set out to do, read without writing anything. A restore has two writes, so one that stopped between
 * them counts as done only once NeonFlux's own allow is gone too
 */
export function lockdownSettled(row: LockdownWorkRow, channel: GuildChannel, serverId: string, botId: string) {
    const current = roleOverwrite(channel, serverId),
        bits = BigInt(row.bits)
    if (row.phase === "lock") return permissionBits.overwriteSatisfies(current, { allow: 0n, deny: bits })
    const own = memberOverwrite(channel, botId)
    const allowLeft =
        row.botSet && own?.allow.toString() === row.botSet.allow && own.deny.toString() === row.botSet.deny
    return ((current?.deny ?? 0n) & bits) === 0n && !allowLeft
}

/**
 * Pauses the server's invites and member DMs, or gives them back. A pause answers what this lockdown added, so what was paused before it
 * stays untouched at its end, and what it could not add. A restore answers what is no longer paused. Whatever is missing from an answer is
 * tried again
 */
export function applyLockdownToggles(
    client: Client,
    serverId: string,
    phase: LockdownPhase,
    toggles: readonly LockdownFeatureToggle[],
): Effect.Effect<{ applied: LockdownFeatureToggle[]; failed?: LockdownFeatureToggle[] }> {
    const change = (
        patch: Parameters<typeof guildFeatures.patch>[1],
        features: Parameters<typeof guildFeatures.patch>[0],
    ) => client.guilds.edit(serverId, { featureToggles: guildFeatures.patch(features, patch) }, options)
    return Effect.gen(function* () {
        const botId = yield* readAuthenticatedBotId(client)
        const authority = yield* readSafetyAuthority(client, serverId, botId, {
            permission: Permissions.ManageGuild,
        })
        const { features } = authority.guild,
            current = guildFeatures.toggles(features)
        const due = toggles.filter((toggle) => current.includes(toggle) === (phase === "restore")),
            settled = toggles.filter((toggle) => !due.includes(toggle))
        if (!due.length) return { applied: phase === "restore" ? [...toggles] : [] }
        if (!authority.botPermissionAuthorized) {
            yield* Effect.logWarning("Lockdown server toggles were not changed because NeonFlux lacks Manage community")
            return phase === "restore" ? { applied: settled } : { applied: [], failed: due }
        }
        const written = yield* Effect.exit(change(phase === "restore" ? { disable: due } : { enable: due }, features))
        if (Exit.isFailure(written)) {
            if (Cause.hasInterrupts(written.cause)) return yield* Effect.failCause(written.cause)
            yield* warnFailure("Lockdown server toggles could not be updated", written.cause)
            // A lost answer may hide a change that did happen, which one read tells. Without that read a pause counts as made, so the end of
            // the lockdown looks at it again
            const now =
                errors.classifyWrite(written.cause) === "uncertain"
                    ? yield* client.guilds.fetch(serverId, { timeoutMs: options.timeoutMs }).pipe(
                          Effect.map((guild) => guildFeatures.toggles(guild.features)),
                          Effect.catch(() => Effect.succeed(phase === "restore" ? current : [...current, ...due])),
                      )
                    : current
            const done = due.filter((toggle) => now.includes(toggle) !== current.includes(toggle)),
                left = due.filter((toggle) => !done.includes(toggle))
            return phase === "restore"
                ? { applied: [...settled, ...done] }
                : { applied: done, ...(left.length ? { failed: left } : {}) }
        }
        return { applied: phase === "restore" ? [...toggles] : due }
    }).pipe(
        // Nothing was sent, since only the reads before the change can end up here
        Effect.catch((error) =>
            warnFailure("Lockdown server toggles could not be updated", error).pipe(
                Effect.as(phase === "restore" ? { applied: [] } : { applied: [], failed: [...toggles] }),
            ),
        ),
    )
}
