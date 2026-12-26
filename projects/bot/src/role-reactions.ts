import type { RolesPanel } from "@neonflux/contracts/roles"
import { reactions, type Client, type MessageReference, type ReactionEmoji } from "@neontechspace/fluxerly/effect"
import { Clock, Effect } from "effect"
import { MISSED_REACTORS } from "./card-reactors.ts"
import { contained } from "./contained.ts"
import { readNativeMembers } from "./member-evidence.ts"
import { addPanelReactions, sameEmoji, type RoleReactionTarget } from "./roles.ts"
import type { RolesStore } from "./roles-store.ts"

/** Reads the server's settings and panels as the bot itself, since every panel read goes with a member */
function readRolePanels(store: RolesStore, serverId: string, client: Client) {
    return Effect.gen(function* () {
        const self = yield* client.members.getOrFetchSelf(serverId)
        return yield* store.memberQuery({
            serverId,
            context: {
                originServerId: serverId,
                userId: self.userId,
                joinedAt: self.joinedAt,
                roleIds: [],
                isBot: true,
                timeoutUntil: null,
                botId: self.userId,
                botAuthorized: false,
                roles: [],
            },
        })
    })
}

/** How soon the reactions of the same message are put back again, so NeonFlux never races another bot that keeps clearing them */
const RESTORE_GAP_MS = 30000
const restored = new WeakMap<Client, Map<string, number>>()
/**
 * Puts NeonFlux's own reactions back after someone cleared a panel's message, so members can go on. The roles picked there stay, since a
 * cleared message says nothing about a single member
 */
export function restorePanelReactions(
    store: RolesStore,
    serverId: string,
    client: Client,
    message: MessageReference,
    emoji?: ReactionEmoji,
) {
    return Effect.gen(function* () {
        const panel = (yield* readRolePanels(store, serverId, client)).panels.find(
                (item) => item.published?.messageId === message.id && !item.withdrawing,
            ),
            published = panel?.published
        if (!published) return
        // An emoji NeonFlux clears itself, because its meaning changed, gets its reaction back from that change
        const own = published.mappings
            .map((mapping) => mapping.emoji)
            .filter((mapped) => !published.pendingClear?.includes(mapped) && (!emoji || sameEmoji(mapped, emoji)))
        if (!own.length) return
        const now = yield* Clock.currentTimeMillis,
            times = restored.get(client) ?? new Map<string, number>(),
            key = `${message.id} ${emoji ? own[0] : ""}`
        restored.set(client, times)
        for (const [id, at] of times) if (now - at >= RESTORE_GAP_MS) times.delete(id)
        if (times.has(key)) return
        times.set(key, now)
        yield* addPanelReactions(client, { id: published.messageId, channelId: published.channelId }, own)
    })
}

/** People read for one emoji at most. A more popular one is left out, since its list says little for the many requests it takes */
const REACTORS_PER_EMOJI = 500
/** Pages of 100 people one look reads over all panels, one a second, which leaves most of Fluxer's 30 every 10 seconds to live reactions */
const PAGES = 60
/** Members whose reaction the backend looks up at once */
const UNHANDLED_PAGE = 50
/**
 * Follows the reactions on role panels and the rules message that came while the bot could not see them, after a start or a lost connection.
 * Whoever reacted for a role, lacks it and never got it from the panel is handled as if they had reacted now, by react. Someone who took a
 * reaction off meanwhile keeps the role
 */
export function followMissedRoleReactions(
    store: RolesStore,
    serverId: string,
    client: Client,
    react: (target: RoleReactionTarget, userId: string, panel: RolesPanel) => Effect.Effect<unknown, unknown>,
) {
    return Effect.gen(function* () {
        const { settings, panels } = yield* readRolePanels(store, serverId, client)
        let left = MISSED_REACTORS,
            pages = PAGES
        const follow = (panel: RolesPanel) =>
            Effect.gen(function* () {
                const published = panel.published!,
                    message = { id: published.messageId, channelId: published.channelId },
                    shown = (yield* client.messages.fetch(message, { timeoutMs: 5000 })).reactions ?? []
                const holders = new Map<string, Set<string>>()
                for (const mapping of published.mappings) {
                    if (published.pendingClear?.includes(mapping.emoji)) continue
                    const row = shown.find((entry) => reactions.matches(entry.emoji, mapping.emoji)),
                        others = (row?.count ?? 0) - (row?.me ? 1 : 0)
                    if (others <= 0 || others > REACTORS_PER_EMOJI) continue
                    const users = new Set<string>()
                    let after: string | undefined
                    do {
                        if (pages-- <= 0) return
                        yield* Effect.sleep("1 second")
                        const read = yield* client.messages.fetchReactionUsers(
                            message,
                            mapping.emoji,
                            { limit: 100, ...(after ? { after } : {}) },
                            { timeoutMs: 15000 },
                        )
                        for (const user of read.items) if (!user.isBot) users.add(user.id)
                        after = read.hasMore ? (read.nextAfter ?? undefined) : undefined
                    } while (after)
                    holders.set(mapping.emoji, users)
                }
                const found = yield* readNativeMembers(
                    client,
                    serverId,
                    [...holders.values()].flatMap((users) => [...users]),
                    30000,
                )
                for (const mapping of published.mappings) {
                    const lacking = [...(holders.get(mapping.emoji) ?? [])].flatMap((userId) => {
                        const member = found.get(userId)?.member
                        return member && !member.isBot && !member.roleIds.includes(mapping.roleId)
                            ? [{ userId, joinedAt: member.joinedAt }]
                            : []
                    })
                    for (let at = 0; at < lacking.length && left > 0; at += UNHANDLED_PAGE) {
                        const answer = yield* store.reactionJobs({
                            serverId,
                            operation: {
                                type: "unhandled",
                                messageId: message.id,
                                roleId: mapping.roleId,
                                members: lacking.slice(at, at + UNHANDLED_PAGE),
                            },
                        })
                        if (answer.type !== "unhandled") return
                        const { name, id } = shown.find((entry) =>
                                reactions.matches(entry.emoji, mapping.emoji),
                            )!.emoji,
                            emoji: ReactionEmoji = { name, ...(id ? { id } : {}) }
                        for (const userId of answer.userIds) {
                            if (left-- <= 0) return
                            yield* react({ ...message, guildId: serverId, emojis: [emoji] }, userId, panel)
                        }
                    }
                }
            })
        // Newcomers who wait to get in go before roles
        const open = panels.filter(
            (panel) =>
                panel.published &&
                panel.enabled &&
                !panel.withdrawing &&
                (panel.kind === "reaction" ? settings.panelsEnabled : settings.verificationEnabled),
        )
        for (const kind of ["verification", "reaction"] as const)
            for (const panel of open)
                if (panel.kind === kind && left > 0 && pages > 0)
                    yield* contained(follow(panel), `Missed reactions on panel ${panel.name} could not be read`)
    })
}
