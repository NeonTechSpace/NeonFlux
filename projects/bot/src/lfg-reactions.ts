import {
    permissionBits,
    reactions,
    type Client,
    type MessageReference,
    type ReactionEmoji,
} from "@neontechspace/fluxerly/effect"
import { createEchoSuppressor, reactionEchoKey, type EchoSuppressor } from "@neontechspace/fluxerly/panels"
import { Clock, Effect } from "effect"
import { MISSED_REACTORS, readCardReactors } from "./card-reactors.ts"
import { contained } from "./contained.ts"
import { replyPrefix, withPrefix } from "./general-settings.ts"
import { isConfined } from "./jail-memory.ts"
import { lfgMemberActor, lfgRefusalText, openFullLfgGroup, readLfgMember } from "./lfg-management.ts"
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
    inGroup,
    updateLfgCard,
} from "./lfg-worker.ts"
import { readNativeMember } from "./member-evidence.ts"
import { explainRefusedReaction } from "./refused-reaction.ts"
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
 * outside the LFG channel make no backend or API calls. A refused one is taken back with a short note under the card, unless quiet leaves
 * the note out because the member reacted a while ago
 */
export function handleLfgCardReaction(
    store: LfgStore,
    rooms: VoiceRuntime,
    serverId: string,
    client: Client,
    event: MessageReference & { guildId?: string; userId: string; emoji: ReactionEmoji },
    added: boolean,
    quiet = false,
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
                const change = (request: Parameters<LfgStore["manage"]>[0]) =>
                    inGroup(
                        client,
                        serverId,
                        card.groupNo,
                        store
                            .manage(request)
                            .pipe(
                                Effect.tap((result) =>
                                    result.type === "group"
                                        ? updateLfgCard(client, serverId, result.group, { state: "open" })
                                        : Effect.void,
                                ),
                            ),
                    )
                if (!added) {
                    if (suppressorFor(client, now).consume(key)) return
                    const native = yield* readNativeMember(client, serverId, event.userId, {
                        cached: true,
                        allowAbsent: true,
                    }).pipe(Effect.catch(() => Effect.succeed(undefined)))
                    if (native?.member?.isBot) return
                    const result = yield* change({
                        serverId,
                        originServerId: serverId,
                        messageId: event.id,
                        createdAt: now,
                        actor: lfgMemberActor(serverId, event.userId),
                        managerAuthorized: false,
                        operation: { type: "leave", groupNo: card.groupNo },
                    })
                    if (result.type === "refused" && result.reason === "missing")
                        forgetLfgCard(client, serverId, event.id)
                    return
                }
                const refuseReaction = (reason?: string) =>
                    Effect.gen(function* () {
                        suppressorFor(client, now).expect(key)
                        const removed = yield* client.messages
                            .removeUserReaction(message, lfgJoinEmoji, event.userId, { timeoutMs: 5000 })
                            .pipe(
                                Effect.as(true),
                                Effect.catch(() => Effect.succeed(false)),
                            )
                        if (!removed) suppressorFor(client, yield* Clock.currentTimeMillis).consume(key)
                        else if (reason && !quiet)
                            yield* explainRefusedReaction(
                                client,
                                serverId,
                                card.channelId,
                                event.userId,
                                withPrefix(reason, replyPrefix(serverId, serverId)),
                            )
                    })
                const read = yield* readLfgMember(client, serverId, event.userId, card.channelId).pipe(
                    Effect.catch(() => Effect.succeed(undefined)),
                )
                if (!read) {
                    yield* refuseReaction("NeonFlux could not check your access right now. Try again in a minute")
                    return
                }
                const { authority, member } = read
                // Ignore other bots silently
                if (authority.actor.isBot || event.userId === authority.botId) return
                // Someone who cannot read the channel would not see a note either
                if (!member || Date.parse(member.joinedAt) > now) {
                    yield* refuseReaction()
                    return
                }
                if (
                    isConfined(serverId, event.userId) ||
                    authority.actorTimedOut ||
                    memberTimeout(client, authority.actor, now) !== "none"
                ) {
                    yield* refuseReaction(lfgRefusalText({ type: "refused", reason: "ineligible" }))
                    return
                }
                const source = {
                    serverId,
                    originServerId: serverId,
                    messageId: event.id,
                    createdAt: now,
                }
                const result = yield* change({
                    ...source,
                    actor: lfgMemberActor(serverId, event.userId),
                    managerAuthorized: false,
                    member,
                    operation: { type: "join", groupNo: card.groupNo },
                })
                if (result.type === "refused") {
                    if (result.reason === "missing") forgetLfgCard(client, serverId, event.id)
                    yield* refuseReaction(lfgRefusalText(result))
                    return
                }
                if (result.type !== "group") return
                const group = result.group
                if (group.memberIds.length >= group.size)
                    yield* openFullLfgGroup(store, rooms, client, source, event.userId, group)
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
        if (listed.type !== "groups") return
        syncLfgCards(client, serverId, listed.settings, listed.groups, yield* Clock.currentTimeMillis)
        if (!listed.settings.enabled || !listed.groups.length) return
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
                            true,
                        )
                    }
                }),
                "Missed reactions on a group card could not be followed",
            )
        }
    })
}
