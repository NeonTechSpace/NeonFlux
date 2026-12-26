import type { ChannelMemberContext } from "@neonflux/contracts/shared"
import {
    permissionBits,
    Permissions,
    reactions,
    type Client,
    type MessageReference,
    type ReactionEmoji,
} from "@neontechspace/fluxerly/effect"
import { createEchoSuppressor, reactionEchoKey, type EchoSuppressor } from "@neontechspace/fluxerly/panels"
import { Clock, Effect } from "effect"
import { MISSED_REACTORS, readCardReactors } from "./card-reactors.ts"
import { contained, warnFailure } from "./contained.ts"
import { isConfined } from "./jail-memory.ts"
import { lfgMemberActor, startLfgGroup } from "./lfg-management.ts"
import type { LfgStore } from "./lfg-store.ts"
import {
    forgetLfgCard,
    lfgCardIndex,
    lfgJoinEmoji,
    LfgCardIndex,
    rememberLfgCard,
    rememberLfgChannel,
    seedLfgReaction,
    syncLfgCards,
    updateLfgCard,
} from "./lfg-worker.ts"
import { memberFacts, readNativeMember } from "./member-evidence.ts"
import { withRoleMember } from "./roles.ts"
import {
    channelPermissionInput,
    memberTimeout,
    readAuthenticatedBotId,
    readSafetyAuthority,
} from "./safety-permissions.ts"
import type { VoiceRuntime } from "./voice-worker.ts"

export {
    forgetLfgCard,
    lfgCardIndex,
    lfgJoinEmoji,
    LfgCardIndex,
    rememberLfgCard,
    rememberLfgChannel,
    seedLfgReaction,
    syncLfgCards,
}

const isJoinEmoji = (emoji: ReactionEmoji) => reactions.matches(emoji, lfgJoinEmoji)

// Remembers refused ✅ reactions the bot itself just removed, so the resulting MESSAGE_REACTION_REMOVE gateway event
// does not trigger a spurious leave (for example when a member who already joined by command clicks ✅)
const SUPPRESS_TTL_MS = 15000
const suppressedRemovals = new WeakMap<
    Client,
    { readonly suppressor: EchoSuppressor; readonly setNow: (now: number) => void }
>()
function suppressorFor(client: Client, now: number) {
    let entry = suppressedRemovals.get(client)
    if (!entry) {
        let currentNow = now
        entry = {
            suppressor: createEchoSuppressor({ ttlMs: SUPPRESS_TTL_MS, now: () => currentNow }),
            setNow: (next) => {
                currentNow = next
            },
        }
        suppressedRemovals.set(client, entry)
    }
    entry.setNow(now)
    return entry.suppressor
}

/**
 * Handles a ✅ added or removed on an open LFG group card. Reactions with any other emoji or on unrelated messages
 * outside the LFG channel make no backend or API calls
 */
export function handleLfgCardReaction(
    store: LfgStore,
    rooms: VoiceRuntime,
    serverId: string,
    client: Client,
    event: MessageReference & { guildId?: string; userId: string; emoji: ReactionEmoji },
    added: boolean,
) {
    return Effect.gen(function* () {
        if (!isJoinEmoji(event.emoji) || (event.guildId !== undefined && event.guildId !== serverId)) return
        if (event.userId === (yield* readAuthenticatedBotId(client))) return
        const card = yield* lfgCardIndex(client, serverId).lookup(store, serverId, event.channelId, event.id)
        if (!card) return
        yield* withRoleMember(
            client,
            event.userId,
            Effect.gen(function* () {
                const now = yield* Clock.currentTimeMillis
                const key =
                    reactionEchoKey(card.channelId, event.id, event.userId, lfgJoinEmoji) ??
                    `${serverId}:${event.id}:${event.userId}`
                const message = { id: event.id, channelId: card.channelId }
                if (!added) {
                    if (suppressorFor(client, now).consume(key)) return
                    const native = yield* readNativeMember(client, serverId, event.userId, {
                        cached: true,
                        allowAbsent: true,
                    }).pipe(Effect.catch(() => Effect.succeed(undefined)))
                    if (native?.member?.isBot) return
                    const result = yield* store.manage({
                        serverId,
                        originServerId: serverId,
                        messageId: event.id,
                        createdAt: now,
                        actor: lfgMemberActor(serverId, event.userId),
                        managerAuthorized: false,
                        operation: { type: "leave", groupNo: card.groupNo },
                    })
                    if (result.type === "refused") {
                        if (result.reason === "missing") forgetLfgCard(client, serverId, event.id)
                        return
                    }
                    if (result.type === "group") yield* updateLfgCard(client, serverId, result.group, { state: "open" })
                    return
                }
                const refuseReaction = () =>
                    Effect.gen(function* () {
                        suppressorFor(client, now).expect(key)
                        const removed = yield* client.messages
                            .removeUserReaction(message, lfgJoinEmoji, event.userId, { timeoutMs: 5000 })
                            .pipe(
                                Effect.as(true),
                                Effect.catch(() => Effect.succeed(false)),
                            )
                        if (!removed) suppressorFor(client, yield* Clock.currentTimeMillis).consume(key)
                    })
                const authority = yield* readSafetyAuthority(client, serverId, event.userId, {
                    channelId: card.channelId,
                    permission: Permissions.ViewChannel,
                    cached: true,
                }).pipe(Effect.catch(() => Effect.succeed(undefined)))
                if (!authority) {
                    yield* refuseReaction()
                    return
                }
                // Ignore other bots silently
                if (authority.actor.isBot || event.userId === authority.botId) return
                if (
                    isConfined(serverId, event.userId) ||
                    authority.actorTimedOut ||
                    memberTimeout(client, authority.actor, now) !== "none" ||
                    !authority.actorViewsChannel
                ) {
                    yield* refuseReaction()
                    return
                }
                const bits = yield* Effect.try(() =>
                    client.permissions.calculate({
                        guild: authority.guild,
                        member: authority.actor,
                        roles: authority.roles,
                        ...channelPermissionInput(authority),
                    }),
                ).pipe(Effect.catch(() => Effect.succeed(undefined)))
                if (bits === undefined) {
                    yield* refuseReaction()
                    return
                }
                const canView = permissionBits.has(bits, "ViewChannel"),
                    canReadHistory = permissionBits.has(bits, "ReadMessageHistory")
                const facts = memberFacts(authority.actor, serverId, event.userId)
                if (!canView || !canReadHistory || !facts || Date.parse(facts.joinedAt) > now) {
                    yield* refuseReaction()
                    return
                }
                const member: ChannelMemberContext = { ...facts, canView, canReadHistory }
                const source = {
                    serverId,
                    originServerId: serverId,
                    messageId: event.id,
                    createdAt: now,
                }
                const result = yield* store.manage({
                    ...source,
                    actor: lfgMemberActor(serverId, event.userId),
                    managerAuthorized: false,
                    member,
                    operation: { type: "join", groupNo: card.groupNo },
                })
                if (result.type === "refused") {
                    if (result.reason === "missing") forgetLfgCard(client, serverId, event.id)
                    yield* refuseReaction()
                    return
                }
                if (result.type !== "group") return
                const group = result.group
                yield* updateLfgCard(client, serverId, group, { state: "open" })
                if (group.memberIds.length >= group.size) {
                    yield* startLfgGroup(store, rooms, client, source, event.userId, card.groupNo).pipe(
                        Effect.catch((error) => warnFailure("A group filled by reaction could not start", error)),
                    )
                }
            }),
            `lfg:${serverId}`,
        )
    })
}

/**
 * Lets members in who reacted with ✅ on a group card while the bot could not see it, after a start or a lost connection. Without Manage
 * messages the bot cannot take back the reaction of someone who was refused or left by command, so there a reaction says nothing. A ✅ that
 * was taken off meanwhile changes nothing either, since a member may have joined by command
 */
export function followMissedLfgReactions(store: LfgStore, rooms: VoiceRuntime, serverId: string, client: Client) {
    return Effect.gen(function* () {
        const listed = yield* store.query({ serverId, operation: { type: "list" } })
        if (listed.type !== "groups" || !listed.settings.enabled || !listed.groups.length) return
        syncLfgCards(client, serverId, listed.settings, listed.groups, yield* Clock.currentTimeMillis)
        const botId = yield* readAuthenticatedBotId(client)
        let left = MISSED_REACTORS
        for (const { messageId, channelId, memberIds } of listed.groups) {
            if (!messageId) continue
            yield* contained(
                Effect.gen(function* () {
                    const message = { id: messageId, channelId },
                        reactors = yield* readCardReactors(client, message, [lfgJoinEmoji]),
                        missed = [...reactors.get(lfgJoinEmoji)!.users].filter((userId) => !memberIds.includes(userId))
                    if (!missed.length) return
                    const authority = yield* readSafetyAuthority(client, serverId, botId, { channelId }),
                        bits = client.permissions.calculate({
                            guild: authority.guild,
                            member: authority.bot,
                            roles: authority.roles,
                            ...channelPermissionInput(authority),
                        })
                    if (!permissionBits.has(bits, "ManageMessages")) return
                    for (const userId of missed) {
                        if (left-- <= 0) return
                        yield* handleLfgCardReaction(
                            store,
                            rooms,
                            serverId,
                            client,
                            { ...message, guildId: serverId, userId, emoji: { name: lfgJoinEmoji } as ReactionEmoji },
                            true,
                        )
                    }
                }),
                "Missed reactions on a group card could not be followed",
            )
        }
    })
}
