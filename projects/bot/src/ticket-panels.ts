import { TICKET_PANEL_EMOJI } from "@neonflux/contracts/member-notices"
import type { TicketPanel } from "@neonflux/contracts/tickets"
import {
    AllowedMentions,
    permissionBits,
    reactions,
    type Client,
    type MessageReaction,
    type MessageReference,
    type ReactionEmoji,
} from "@neontechspace/fluxerly/effect"
import { Clock, Effect } from "effect"
import type { BotConfig } from "./config.ts"
import { serverLabel, serverOption } from "./server-scope.ts"
import type { TicketStore } from "./ticket-store.ts"
import { readTicketAuthority, TicketPermissionError } from "./ticket-permissions.ts"
import { MISSED_REACTORS, readCardReactors } from "./card-reactors.ts"
import { channelPermissionInput, readAuthenticatedBotId, readSafetyAuthority } from "./safety-permissions.ts"
import { memberDm, openDmIntake, ticketRefusalText } from "./ticket-management.ts"
import { contained, warnFailure } from "./contained.ts"
import { explainRefusedReaction } from "./refused-reaction.ts"

export type TicketPanelIndex = ReturnType<typeof createTicketPanelIndex>
/** Each running server's panel index, so a category the dashboard deletes takes its panel out of it */
export const ticketPanelIndexes = new Map<string, TicketPanelIndex>()
/** Every ticket panel of a server, read a page at a time until the last */
export function readTicketPanels(store: TicketStore, serverId: string) {
    return Effect.gen(function* () {
        const found: TicketPanel[] = []
        let after: string | undefined
        do {
            const result = yield* store.work({
                serverId,
                operation: { type: "panels", ...(after === undefined ? {} : { after }) },
            })
            if (result.type !== "panels") break
            found.push(...result.panels)
            after = result.nextAfter
        } while (after !== undefined)
        return found
    })
}
/**
 * The ticket panel messages of one server, read from the backend on the first reaction and then kept up to date by the
 * panel commands, which are the only way panels change. A reaction on any other message then costs nothing
 */
export function createTicketPanelIndex(store: TicketStore, serverId: string) {
    let panels: Map<string, TicketPanel> | undefined
    // Each read asks the backend again, so the index holds every panel or, after a failed read, none
    const load = readTicketPanels(store, serverId).pipe(
        Effect.map((found) => (panels = new Map(found.map((panel) => [panel.messageId, panel] as const)))),
        // A failed read leaves the index unread, so the next reaction tries again
        Effect.catch((error) => warnFailure("Ticket panels could not be read", error).pipe(Effect.as(undefined))),
    )
    const known = Effect.suspend(() => (panels ? Effect.succeed(panels) : load))
    return {
        /** The panel a message is, or undefined */
        panel: (messageId: string) => known.pipe(Effect.map((found) => found?.get(messageId))),
        /** The panel of a category, or undefined */
        ofCategory: (name: string) =>
            known.pipe(
                Effect.map((found) => [...(found?.values() ?? [])].find((panel) => panel.categoryName === name)),
            ),
        all: known.pipe(Effect.map((found) => [...(found?.values() ?? [])])),
        saved: (panel: TicketPanel, replaced?: TicketPanel) =>
            Effect.sync(() => {
                if (replaced) panels?.delete(replaced.messageId)
                panels?.set(panel.messageId, panel)
            }),
        removed: (panel: TicketPanel) =>
            Effect.sync(() => {
                panels?.delete(panel.messageId)
            }),
    }
}

/** Puts the bot's 🎫 back on a panel after someone cleared it, so members still have it to press */
export const restoreTicketPanelReaction = (index: TicketPanelIndex, client: Client, message: MessageReference) =>
    index
        .panel(message.id)
        .pipe(
            Effect.flatMap((panel) =>
                panel?.channelId === message.channelId
                    ? client.messages.addReaction(
                          { id: message.id, channelId: message.channelId },
                          TICKET_PANEL_EMOJI,
                          { timeoutMs: 5000 },
                      )
                    : Effect.void,
            ),
        )

/**
 * How long a click may wait for Fluxer to say who clicked, and how long telling them that it did not may take. Each read behind it has its own
 * longer limit, and one after the other they would hold up every later reaction while Fluxer is silent
 */
export const PANEL_READ_MS = 15000
/**
 * A reaction on a ticket panel opens an intake for the member, whose questions and every refusal go to their DM. The
 * member's reaction is removed once, also when no DM can be opened, and then a note under the panel says for a moment why. Answers whether the
 * message was a panel
 */
export function handleTicketPanelReaction(
    store: TicketStore,
    index: TicketPanelIndex,
    config: BotConfig,
    client: Client,
    reaction: Pick<MessageReaction, "id" | "channelId" | "guildId" | "emoji">,
    userId: string,
) {
    return Effect.gen(function* () {
        if (reaction.guildId !== config.serverId) return false
        const panel = yield* index.panel(reaction.id)
        if (!panel) return false
        if (!reactions.matches(reaction.emoji, TICKET_PANEL_EMOJI)) return true
        // Only a member who is no bot gets a DM, and the bot's own reaction is no request
        const facts = yield* readTicketAuthority(client, config.serverId, userId).pipe(
            Effect.timeoutOption(PANEL_READ_MS),
            Effect.map((read) => (read._tag === "Some" ? read.value : new TicketPermissionError({ stage: "read" }))),
            Effect.catch((error) => Effect.succeed(error)),
        )
        // The member's reaction goes once either way, so a later 🎫 after they allow DMs opens the intake at once
        const removeReaction = client.messages
            .removeUserReaction({ id: reaction.id, channelId: reaction.channelId }, TICKET_PANEL_EMOJI, userId, {
                timeoutMs: 5000,
            })
            .pipe(Effect.ignore)
        if (facts instanceof TicketPermissionError) {
            // Another bot, or someone who left the server
            if (facts.stage !== "read" || facts.status === 404) return true
            // Fluxer did not answer, so the member learns that the click did nothing and can click again
            yield* Effect.gen(function* () {
                yield* removeReaction
                const dmId = yield* memberDm(client, userId)
                if (dmId === undefined) return
                yield* client.messages.send(
                    dmId,
                    {
                        content: `NeonFlux could not open your ticket on **${yield* serverLabel(client, config.serverId)}** just now. React with ${TICKET_PANEL_EMOJI} again in a minute`,
                        allowedMentions: AllowedMentions.none,
                    },
                    { timeoutMs: 5000 },
                )
            }).pipe(Effect.timeoutOption(PANEL_READ_MS), Effect.ignore)
            return true
        }
        const [dmId, label] = yield* Effect.all(
            [memberDm(client, userId), serverLabel(client, config.serverId), removeReaction],
            { concurrency: "unbounded" },
        )
        const unreachable = explainRefusedReaction(
            client,
            config.serverId,
            reaction.channelId,
            userId,
            `Allow direct messages from this server, then react with ${TICKET_PANEL_EMOJI} again. NeonFlux asks its questions there`,
        )
        if (dmId === undefined) {
            yield* unreachable
            return true
        }
        const send = (content: string) =>
            client.messages.send(dmId, { content, allowedMentions: AllowedMentions.none }, { timeoutMs: 5000 })
        // The DM message is the intake's source, a fresh Fluxer ID for each request
        const opening = yield* send(`Your ${panel.categoryName} ticket on **${label}**`).pipe(
            Effect.catch(() => Effect.succeed(undefined)),
        )
        if (opening) {
            const createdAt = yield* Clock.currentTimeMillis
            yield* openDmIntake(store, config, client, facts, dmId, panel.categoryName, opening.id, createdAt).pipe(
                Effect.flatMap(({ ask }) => ask),
                Effect.catch((error) => send(ticketRefusalText(error, `!ticket${serverOption(config)}`))),
                Effect.ignore,
            )
        } else yield* unreachable
        return true
    })
}

/** Requests one check opens for clicks the bot missed, over all panels. The reactions of anyone else go, so their next click works */
const MISSED_REQUESTS = 10
/**
 * Handles the 🎫 members left on a ticket panel while the bot could not see it, after a start or a lost connection. Each handled reaction
 * is taken back, which needs Manage messages. Without that right a 🎫 stays after every request, so there one says nothing
 */
export function followMissedTicketReactions(
    store: TicketStore,
    index: TicketPanelIndex,
    config: BotConfig,
    client: Client,
) {
    return Effect.gen(function* () {
        const panels = yield* index.all
        if (!panels.length) return
        const { serverId } = config,
            botId = yield* readAuthenticatedBotId(client)
        let left = MISSED_REACTORS,
            requests = MISSED_REQUESTS
        for (const { messageId, channelId } of panels)
            yield* contained(
                Effect.gen(function* () {
                    const message = { id: messageId, channelId },
                        reactors = yield* readCardReactors(client, message, [TICKET_PANEL_EMOJI]),
                        missed = [...reactors.get(TICKET_PANEL_EMOJI)!.users]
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
                        if (requests-- > 0)
                            yield* handleTicketPanelReaction(
                                store,
                                index,
                                config,
                                client,
                                { ...message, guildId: serverId, emoji: { name: TICKET_PANEL_EMOJI } as ReactionEmoji },
                                userId,
                            )
                        else
                            yield* client.messages
                                .removeUserReaction(message, TICKET_PANEL_EMOJI, userId, { timeoutMs: 5000 })
                                .pipe(Effect.ignore)
                    }
                }),
                "Missed reactions on a ticket panel could not be followed",
            )
    })
}
