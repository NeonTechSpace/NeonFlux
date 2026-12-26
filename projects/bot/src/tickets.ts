import {
    sameTicketChannelIdentity,
    ticketChannelsEqual,
    ticketOverwritesEqual,
    type TicketActionGrant,
    type TicketBinding,
    type TicketChannelSnapshot,
    type TicketOverwrite,
} from "@neonflux/contracts/tickets"
import { errors, ChannelType, notFoundToUndefined, Permissions, type Client } from "@neontechspace/fluxerly/effect"
import { Clock, Data, Effect, Exit } from "effect"
import { randomUUID } from "node:crypto"
import {
    canonicalPublishingContent,
    equalPublishingContent,
    type PublishingContent,
} from "@neonflux/contracts/publishing-base"
import { publishingMessageContent } from "./publishing-content.ts"
import { verifyPublishingMessage } from "./publishing-permissions.ts"
import { allowBotPosting, ownedPostingBits } from "./safety-permissions.ts"
import {
    nativeTicketOverwrites,
    readTicketAuthority,
    snapshotTicketChannel,
    verifyTicketChannelIdentity,
    verifyTicketPrivateAuthor,
} from "./ticket-permissions.ts"
import { letGuestsWrite, silenceGuests } from "./ticket-guests.ts"
import type { TicketStore } from "./ticket-store.ts"

export class TicketHandlingError extends Data.TaggedError("TicketHandlingError")<{
    readonly stage: "grant" | "identity" | "snapshot" | "claim" | "content" | "chain" | "transcript"
}> {}
const ticketBinding = (serverId: string, grant: TicketActionGrant): TicketBinding => ({
    serverId,
    ticketNo: grant.ticketNo,
    generation: grant.generation,
    attemptId: grant.attemptId,
    sourceId: grant.sourceId,
})
const bits = (entry: TicketOverwrite | undefined, mask: bigint) => ({
    allow: BigInt(entry?.allow ?? "0") & mask,
    deny: BigInt(entry?.deny ?? "0") & mask,
})
const isGuest = (grant: TicketActionGrant, entry: TicketOverwrite) =>
    entry.type === "member" && grant.guestIds?.includes(entry.id) === true
const target = (channel: TicketChannelSnapshot, id: string) => channel.overwrites.find((entry) => entry.id === id)
const sameOwned = (
    a: TicketChannelSnapshot,
    b: TicketChannelSnapshot,
    serverId: string,
    requesterId: string,
    mask: bigint,
) =>
    sameTicketChannelIdentity(a, b) &&
    [serverId, requesterId].every((id) => {
        const x = bits(target(a, id), mask),
            y = bits(target(b, id), mask)
        return x.allow === y.allow && x.deny === y.deny
    })

/** Write only the owned bits: SendMessages and the thread bits the bot held when the close began. Other bits remain provider observations */
function mergeTicketSendOverwrite(current: TicketChannelSnapshot, desired: TicketOverwrite, mask: bigint) {
    const previous = target(current, desired.id)
    if (previous && previous.type !== desired.type) throw new TicketHandlingError({ stage: "snapshot" })
    return {
        id: desired.id,
        type: desired.type,
        allow: ((BigInt(previous?.allow ?? "0") & ~mask) | (BigInt(desired.allow) & mask)).toString(),
        deny: ((BigInt(previous?.deny ?? "0") & ~mask) | (BigInt(desired.deny) & mask)).toString(),
    }
}

/** guests says that the ticket's guests may still write, which holds until a step of a close took that away */
function noDefeatingSend(channel: TicketChannelSnapshot, grant: TicketActionGrant, guests: boolean) {
    const mask = ownedPostingBits(grant)
    return channel.overwrites.every(
        (entry) =>
            !(BigInt(entry.allow) & mask) ||
            entry.id === channel.serverId ||
            entry.id === grant.requesterId ||
            entry.id === grant.botId ||
            (guests && isGuest(grant, entry)) ||
            (entry.type === "role" && grant.supportRoleIds.includes(entry.id)),
    )
}
function audienceMatches(channel: TicketChannelSnapshot, grant: TicketActionGrant) {
    if (grant.visibility !== "private") return true
    const everyone = target(channel, channel.serverId)
    return (
        !!everyone &&
        !(BigInt(everyone.allow) & Permissions.ViewChannel) &&
        !!(BigInt(everyone.deny) & Permissions.ViewChannel) &&
        channel.overwrites.every(
            (entry) =>
                !(BigInt(entry.allow) & Permissions.ViewChannel) ||
                entry.id === grant.botId ||
                entry.id === grant.requesterId ||
                isGuest(grant, entry) ||
                (entry.type === "role" && grant.supportRoleIds.includes(entry.id)),
        )
    )
}

/** Execute one reservation once. A denied or unknown claim cannot finalize another invocation */
export function performTicketGrant(
    store: TicketStore,
    serverId: string,
    client: Client,
    grant: TicketActionGrant,
    privateChannelId?: string,
) {
    return Effect.suspend(() => {
        const binding = ticketBinding(serverId, grant),
            claimToken = randomUUID().replaceAll("-", "")
        let claimRequested = false,
            ownsClaim = false,
            nativeInvoked = false,
            nativeStage = false
        let canAbandon = false,
            channelId: string | undefined,
            messageId: string | undefined,
            channel: TicketChannelSnapshot | undefined
        let observedAt: number | undefined,
            channelAbsent = false,
            nativeDeleteConfirmed = false,
            silentGuests: readonly string[] = []
        const write = Effect.gen(function* () {
            canAbandon = true
            if ((yield* Clock.currentTimeMillis) >= grant.dispatchExpiresAt)
                return yield* Effect.fail(new TicketHandlingError({ stage: "grant" }))
            const create = grant.action === "create",
                message = grant.action === "introduction" || grant.action === "reply",
                remove = grant.action === "delete"
            const permission = create
                ? Permissions.ManageChannels | Permissions.ManageRoles
                : message
                  ? Permissions.ViewChannel |
                    Permissions.SendMessages |
                    (grant.content?.embed && grant.action === "reply" ? Permissions.EmbedLinks : 0n)
                  : remove
                    ? Permissions.ViewChannel | Permissions.ManageChannels
                    : Permissions.ViewChannel | Permissions.ManageRoles
            const authority = yield* readTicketAuthority(client, serverId, grant.actorId, {
                ...(grant.channelId ? { channelId: grant.channelId } : {}),
                ...(create && grant.parentId ? { parentId: grant.parentId } : {}),
                botPermission: permission,
            })
            if (
                authority.botId !== grant.botId ||
                (create &&
                    !grant.escalatedFrom &&
                    (authority.actor.userId !== grant.requesterId ||
                        authority.actor.joinedAt !== grant.requesterJoinedAt))
            ) {
                return yield* Effect.fail(new TicketHandlingError({ stage: "identity" }))
            }
            // Staff run an escalated ticket's creation, so the requester's membership is read here instead
            if (create && grant.escalatedFrom) {
                const requester = yield* client.members.fetch(
                    { guildId: serverId, userId: grant.requesterId },
                    { timeoutMs: 5000 },
                )
                if (requester.userId !== grant.requesterId || requester.joinedAt !== grant.requesterJoinedAt)
                    return yield* Effect.fail(new TicketHandlingError({ stage: "identity" }))
            }
            let context = authority.context
            if (privateChannelId) {
                const dm = yield* verifyTicketPrivateAuthor(client, privateChannelId, grant.actorId)
                if (dm.botId !== grant.botId) return yield* Effect.fail(new TicketHandlingError({ stage: "identity" }))
                context = { ...context, actor: { ...context.actor, privateChannelVerified: true, privateChannelId } }
            }
            let merged: TicketOverwrite | undefined
            if (!create) {
                if (
                    !grant.channelId ||
                    !authority.context.channel ||
                    !grant.expectedChannel ||
                    authority.context.channel.channelId !== grant.channelId
                )
                    return yield* Effect.fail(new TicketHandlingError({ stage: "snapshot" }))
                const current = authority.context.channel
                if (!audienceMatches(current, grant))
                    return yield* Effect.fail(new TicketHandlingError({ stage: "snapshot" }))
                if (message || remove) {
                    if (!ticketChannelsEqual(current, grant.expectedChannel))
                        return yield* Effect.fail(new TicketHandlingError({ stage: "snapshot" }))
                } else {
                    if (
                        !grant.ownedPermissions ||
                        !sameOwned(
                            current,
                            grant.expectedChannel,
                            serverId,
                            grant.requesterId,
                            ownedPostingBits(grant),
                        ) ||
                        !noDefeatingSend(current, grant, true) ||
                        !grant.targetOverwrite ||
                        !grant.desiredChannel ||
                        ![serverId, grant.requesterId].includes(grant.targetOverwrite.id)
                    ) {
                        return yield* Effect.fail(new TicketHandlingError({ stage: "snapshot" }))
                    }
                    merged = yield* Effect.try({
                        try: () => mergeTicketSendOverwrite(current, grant.targetOverwrite!, ownedPostingBits(grant)),
                        catch: () => new TicketHandlingError({ stage: "snapshot" }),
                    })
                    yield* nativeTicketOverwrites([merged])
                }
            } else if (!grant.channelName || !grant.overwrites || !grant.overwrites.length)
                return yield* Effect.fail(new TicketHandlingError({ stage: "grant" }))
            if (message && !grant.content) return yield* Effect.fail(new TicketHandlingError({ stage: "content" }))
            const createOverwrites = create ? yield* nativeTicketOverwrites(grant.overwrites!) : undefined
            claimRequested = true
            const claim = yield* store.dispatch({ ...binding, claimToken, context })
            if (!claim.claimed || claim.dispatchExpiresAt !== grant.dispatchExpiresAt)
                return yield* Effect.fail(new TicketHandlingError({ stage: "claim" }))
            ownsClaim = true
            if ((yield* Clock.currentTimeMillis) >= grant.dispatchExpiresAt)
                return yield* Effect.fail(new TicketHandlingError({ stage: "claim" }))
            nativeStage = true
            nativeInvoked = true
            if (create) {
                const returned = yield* client.channels.create(
                    serverId,
                    {
                        type: ChannelType.Text,
                        name: grant.channelName!,
                        parentId: grant.parentId ?? null,
                        permissionOverwrites: createOverwrites!,
                    },
                    { timeoutMs: 5000 },
                )
                nativeStage = false
                const identity = yield* verifyTicketChannelIdentity(returned, { serverId })
                channelId = identity.channelId
                channel = yield* snapshotTicketChannel(returned)
                if (
                    channel.name !== grant.channelName ||
                    channel.parentId !== (grant.parentId ?? null) ||
                    !ticketOverwritesEqual(channel.overwrites, grant.overwrites!)
                )
                    return yield* Effect.fail(new TicketHandlingError({ stage: "snapshot" }))
                const fresh = yield* client.channels.fetch(channelId).pipe(Effect.timeout("5 seconds"))
                yield* verifyTicketChannelIdentity(fresh, { serverId, channelId })
                const observed = yield* snapshotTicketChannel(fresh)
                if (!ticketChannelsEqual(observed, channel) || !audienceMatches(observed, grant))
                    return yield* Effect.fail(new TicketHandlingError({ stage: "snapshot" }))
                channel = observed
                observedAt = yield* Clock.currentTimeMillis
            } else if (message) {
                const { content, embed } = grant.content!,
                    // A ticket always gets its first message, as text where NeonFlux may not post embeds
                    plain = {
                        content: [
                            content,
                            embed?.title && `**${embed.title}**`,
                            embed?.description,
                            embed?.footer?.text,
                        ]
                            .filter(Boolean)
                            .join("\n"),
                    }
                let sentContent: PublishingContent = grant.content!
                // The first message notifies the support roles that the backend wrote into it, and a reply notifies nobody
                const notified =
                    grant.action === "introduction"
                        ? grant.supportRoleIds.filter((id) => content?.includes(`<@&${id}>`))
                        : []
                const send = (value: PublishingContent) =>
                    client.messages.send(
                        grant.channelId!,
                        {
                            content: value.content,
                            embeds: value.embed ? [value.embed] : [],
                            ...(notified.length
                                ? {
                                      allowedMentions: {
                                          users: [],
                                          roles: notified,
                                          everyone: false,
                                          repliedUser: false,
                                      },
                                  }
                                : {}),
                        },
                        { timeoutMs: 5000 },
                    )
                const returned = yield* send(sentContent).pipe(
                    Effect.catchIf(
                        (error) =>
                            grant.action === "introduction" &&
                            embed !== undefined &&
                            errors.apiCode(error) === "missingPermissions",
                        () => send((sentContent = plain)),
                    ),
                )
                nativeStage = false
                yield* verifyPublishingMessage(returned, {
                    serverId,
                    channelId: grant.channelId!,
                    messageId: returned.id,
                    botId: grant.botId,
                    verifiedChannel: authority.channel!,
                })
                channelId = grant.channelId
                messageId = returned.id
                const comparable = publishingMessageContent(returned)
                if (!comparable || !equalPublishingContent(comparable, canonicalPublishingContent(sentContent)))
                    return yield* Effect.fail(new TicketHandlingError({ stage: "content" }))
                observedAt = yield* Clock.currentTimeMillis
            } else if (remove) {
                channelId = grant.channelId
                yield* client.channels.delete(channelId!, { timeoutMs: 5000 })
                nativeDeleteConfirmed = true
                nativeStage = false
                const after = yield* client.channels
                    .fetch(channelId!)
                    .pipe(Effect.timeout("5 seconds"), notFoundToUndefined("channel"))
                if (after !== undefined) return yield* Effect.fail(new TicketHandlingError({ stage: "snapshot" }))
                channelAbsent = true
                observedAt = yield* Clock.currentTimeMillis
            } else {
                const closing = grant.action.startsWith("close-")
                channelId = grant.channelId
                const overwrite = (yield* nativeTicketOverwrites([merged!]))[0]!
                // Closing denies the bot's own posting bits too, and Fluxer lets it lift a denial only of bits it holds
                if (grant.action === "close-everyone") {
                    const own = authority.context.channel!.overwrites.find(
                        (entry) => entry.id === grant.botId && entry.type === "member",
                    )
                    yield* allowBotPosting(
                        client,
                        channelId!,
                        grant.botId,
                        authority.botGuildPermissions,
                        ownedPostingBits(grant),
                        own && { allow: BigInt(own.allow), deny: BigInt(own.deny) },
                        { timeoutMs: 5000 },
                    )
                }
                const open = authority.context.channel!,
                    guests = grant.guestIds ?? [],
                    // A guest's own right to write would outlast a close, so it goes first
                    silenced = closing ? yield* silenceGuests(client, open, guests, ownedPostingBits(grant)) : []
                yield* client.channels.setPermissionOverwrite(channelId!, overwrite, { timeoutMs: 5000 }).pipe(
                    Effect.tapError((error) =>
                        // The first step of a close that Fluxer refused leaves the ticket open, for its guests too
                        grant.action === "close-everyone" && errors.classifyWrite(error) === "rejected"
                            ? letGuestsWrite(client, open, silenced)
                            : Effect.void,
                    ),
                )
                nativeStage = false
                if (grant.action === "reopen-everyone") silentGuests = yield* letGuestsWrite(client, open, guests)
                const after = yield* client.channels.fetch(channelId!).pipe(Effect.timeout("5 seconds"))
                yield* verifyTicketChannelIdentity(after, { serverId, channelId: channelId! })
                channel = yield* snapshotTicketChannel(after)
                if (
                    !sameOwned(channel, grant.desiredChannel!, serverId, grant.requesterId, ownedPostingBits(grant)) ||
                    !noDefeatingSend(channel, grant, !closing) ||
                    !audienceMatches(channel, grant)
                )
                    return yield* Effect.fail(new TicketHandlingError({ stage: "snapshot" }))
                observedAt = yield* Clock.currentTimeMillis
            }
        })
        const complete = Effect.gen(function* () {
            const result = yield* Effect.exit(write)
            const proof = Exit.isFailure(result) && nativeStage && errors.outcome(result.cause) === "notDispatched"
            const noDispatch = Exit.isFailure(result) && (!nativeInvoked || proof)
            const outcome = Exit.isSuccess(result)
                ? ("succeeded" as const)
                : noDispatch
                  ? ("failed" as const)
                  : ("uncertain" as const)
            if (!ownsClaim && (claimRequested || !canAbandon))
                return { outcome: "uncertain" as const, recorded: false, silentGuests }
            const acknowledgement = yield* store
                .outcome({
                    ...binding,
                    ...(ownsClaim ? { claimToken } : {}),
                    outcome,
                    ...(noDispatch ? { noDispatch: true as const } : {}),
                    ...(!noDispatch && channelId ? { channelId } : {}),
                    ...(!noDispatch && channel ? { channel } : {}),
                    ...(!noDispatch && messageId ? { messageId } : {}),
                    ...(!noDispatch && observedAt !== undefined ? { observedAt } : {}),
                    ...(channelAbsent ? { channelAbsent: true as const } : {}),
                    ...(nativeDeleteConfirmed ? { nativeDeleteConfirmed: true as const } : {}),
                })
                .pipe(
                    Effect.match({
                        onFailure: () => ({ recorded: false }),
                        onSuccess: (value) => value,
                    }),
                )
            return {
                ...acknowledgement,
                outcome,
                ...(channelId ? { channelId } : {}),
                ...(messageId ? { messageId } : {}),
                nativeDeleteConfirmed,
                /** Guests who did not get their right to write back with a reopen */
                silentGuests,
            }
        })
        return complete.pipe(
            Effect.onInterrupt(() =>
                Effect.gen(function* () {
                    if (!ownsClaim || !nativeInvoked) return
                    // onInterrupt masks finalization, while timeout runs an interruptible acknowledgement child.
                    yield* store
                        .outcome({
                            ...binding,
                            claimToken,
                            outcome: "uncertain",
                            ...(channelId ? { channelId } : {}),
                            ...(channel ? { channel } : {}),
                            ...(messageId ? { messageId } : {}),
                            ...(observedAt !== undefined ? { observedAt } : {}),
                            ...(channelAbsent ? { channelAbsent: true as const } : {}),
                            ...(nativeDeleteConfirmed ? { nativeDeleteConfirmed: true as const } : {}),
                        })
                        .pipe(
                            Effect.interruptible,
                            Effect.timeout("5 seconds"),
                            Effect.catchCause(() => Effect.void),
                        )
                }),
            ),
        )
    })
}

export function performTicketChain(
    store: TicketStore,
    serverId: string,
    client: Client,
    initial: TicketActionGrant,
    privateChannelId?: string,
) {
    return Effect.gen(function* () {
        let grant = initial
        const results: Effect.Success<ReturnType<typeof performTicketGrant>>[] = []
        const attempts = new Set<string>()
        for (let step = 0; step < 2; step++) {
            if (
                attempts.has(grant.attemptId) ||
                grant.ticketNo !== initial.ticketNo ||
                grant.actorId !== initial.actorId ||
                grant.botId !== initial.botId ||
                grant.requesterId !== initial.requesterId ||
                grant.sourceId !== initial.sourceId
            )
                return yield* Effect.fail(new TicketHandlingError({ stage: "chain" }))
            attempts.add(grant.attemptId)
            const result = yield* performTicketGrant(store, serverId, client, grant, privateChannelId)
            results.push(result)
            if (result.outcome !== "succeeded" || !result.recorded || !("grant" in result) || !result.grant)
                return results
            const next = result.grant
            const expected =
                grant.action === "create"
                    ? "introduction"
                    : grant.action === "close-everyone"
                      ? "close-requester"
                      : grant.action === "reopen-requester"
                        ? "reopen-everyone"
                        : undefined
            if (next.action !== expected || next.generation <= grant.generation)
                return yield* Effect.fail(new TicketHandlingError({ stage: "chain" }))
            grant = next
        }
        return results
    })
}
