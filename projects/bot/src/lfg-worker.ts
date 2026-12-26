import { LFG_WORK_PAGE, lfgRoomAt, type LfgGroup, type LfgSettings } from "@neonflux/contracts/lfg"
import { format, type Client, type MessageReference } from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Effect } from "effect"
import { replyPrefix, serverReplyStyle } from "./general-settings.ts"
import type { LfgStore } from "./lfg-store.ts"
import { inLine } from "./roles.ts"
import { panelIndexTtlMs } from "./role-panel-index.ts"
import { at, code, inPostableStyle, NO_MENTIONS, renderCard, wholeBody, type Card } from "./reply-style.ts"
import { startSignalledWorker } from "./signalled-worker.ts"
import { contained, warnFailure } from "./contained.ts"

/** The one reaction a group card offers to join or leave */
export const lfgJoinEmoji = "✅"

export interface LfgCardEntry {
    readonly groupNo: number
    readonly channelId: string
}

/**
 * In-memory lookup of open LFG group cards for one server. Populated when cards are posted or listed, and lazily
 * refreshed at most once on startup or cache expiry so reactions on unrelated messages cost no backend reads
 */
export class LfgCardIndex {
    private readonly state: {
        cards: Map<string, LfgCardEntry>
        channelId: string | null | undefined
        loaded: boolean
        learnedAt: number
        generation: number
    } = {
        cards: new Map(),
        channelId: undefined,
        loaded: false,
        learnedAt: 0,
        generation: 0,
    }
    private readonly ttlMs: number

    constructor(ttlMs = panelIndexTtlMs) {
        this.ttlMs = ttlMs
    }

    get(messageId: string): LfgCardEntry | undefined {
        return this.state.cards.get(messageId)
    }

    /** Whether the server may have an open group. Groups are only posted by this process, so once they were read an empty index has none */
    mayHaveGroups() {
        return !this.state.loaded || this.state.cards.size > 0
    }

    /** The channel new groups go to, or undefined until it was read */
    channel() {
        return this.state.channelId
    }

    remember(messageId: string, entry: LfgCardEntry) {
        this.state.cards.set(messageId, entry)
        this.state.channelId = entry.channelId
        this.state.generation++
    }

    setChannel(channelId: string | null) {
        this.state.channelId = channelId
        this.state.generation++
    }

    forget(messageId: string | null | undefined) {
        if (!messageId) return
        this.state.cards.delete(messageId)
        this.state.generation++
    }

    sync(settings: Pick<LfgSettings, "channelId">, groups: readonly LfgGroup[], now: number) {
        const next = new Map<string, LfgCardEntry>()
        for (const group of groups)
            if (group.messageId) next.set(group.messageId, { groupNo: group.groupNo, channelId: group.channelId })
        this.state.cards = next
        this.state.channelId = settings.channelId
        this.state.loaded = true
        this.state.learnedAt = now
        this.state.generation++
    }

    lookup(store: LfgStore, serverId: string, channelId: string, messageId: string) {
        const { state, ttlMs } = this
        return Effect.gen(function* () {
            const known = state.cards.get(messageId)
            if (known) return known.channelId === channelId ? known : undefined
            const now = yield* Clock.currentTimeMillis
            if (state.loaded && now - state.learnedAt < ttlMs) return undefined
            // When the group channel is already known, reactions in other channels need no backend read
            if (state.channelId !== undefined && state.channelId !== channelId) return undefined
            const started = state.generation
            const listed = yield* store
                .query({ serverId, operation: { type: "list" } })
                .pipe(
                    Effect.catch((error) =>
                        warnFailure("Open groups could not be read", error).pipe(Effect.as(undefined)),
                    ),
                )
            if (!listed || listed.type !== "groups") return undefined
            const next = new Map<string, LfgCardEntry>()
            for (const group of listed.groups)
                if (group.messageId) next.set(group.messageId, { groupNo: group.groupNo, channelId: group.channelId })
            if (started === state.generation) {
                state.cards = next
                state.channelId = listed.settings.channelId
                state.loaded = true
                state.learnedAt = now
            }
            const entry = state.cards.get(messageId) ?? next.get(messageId)
            return entry && entry.channelId === channelId ? entry : undefined
        })
    }
}

const indexes = new WeakMap<Client, Map<string, LfgCardIndex>>()
export function lfgCardIndex(client: Client, serverId: string) {
    let servers = indexes.get(client)
    if (!servers) indexes.set(client, (servers = new Map()))
    let index = servers.get(serverId)
    if (!index) servers.set(serverId, (index = new LfgCardIndex()))
    return index
}
export function rememberLfgCard(client: Client, serverId: string, messageId: string, entry: LfgCardEntry) {
    lfgCardIndex(client, serverId).remember(messageId, entry)
}
export function rememberLfgChannel(client: Client, serverId: string, channelId: string | null) {
    lfgCardIndex(client, serverId).setChannel(channelId)
}
export function forgetLfgCard(client: Client, serverId: string, messageId: string | null | undefined) {
    lfgCardIndex(client, serverId).forget(messageId)
}
export function syncLfgCards(
    client: Client,
    serverId: string,
    settings: Pick<LfgSettings, "channelId">,
    groups: readonly LfgGroup[],
    now: number,
) {
    lfgCardIndex(client, serverId).sync(settings, groups, now)
}
/** Adds the bot's ✅ to a posted group card. Missing AddReactions leaves the card open and usable by command */
export function seedLfgReaction(client: Client, message: MessageReference) {
    return client.messages.addReaction(message, lfgJoinEmoji, { timeoutMs: 5000 }).pipe(Effect.catch(() => Effect.void))
}

type LfgCardState =
    | { readonly state: "open"; readonly problem?: string | undefined }
    | { readonly state: "cancelled" | "expired" | "host-left" }
    | { readonly state: "started"; readonly roomId: string }

/** What an open group's card says last: How to join, or what a full group waits for */
function openFields(group: LfgGroup, problem: string | undefined, prefix: string): (readonly [string, string])[] {
    if (group.memberIds.length < group.size)
        return [
            ["Open until", at(group.expiresAt)],
            ["Join", `React with ${lfgJoinEmoji} or send ${code(`${prefix}lfg join ${group.groupNo}`)}`],
        ]
    const roomAt = lfgRoomAt(group)
    return problem
        ? [
              ["Full, but its room could not open", problem],
              ["Try again", code(`${prefix}lfg start ${group.groupNo}`)],
          ]
        : [["Status", roomAt === undefined ? "Full" : `Full. The room opens ${at(roomAt)}`]]
}

/** The one message that shows a group. Its mentions name members without notifying them */
export function lfgCard(group: LfgGroup, card: LfgCardState, prefix: string): Card {
    const closed =
        card.state === "open"
            ? undefined
            : card.state === "started"
              ? `Started in ${format.channelMention(card.roomId)}`
              : card.state === "cancelled"
                ? "Cancelled"
                : card.state === "host-left"
                  ? "Closed because its host left the server"
                  : group.memberIds.length < group.size
                    ? "Closed before it filled"
                    : "Closed without a room"
    return {
        title: `Group #${group.groupNo}: ${group.activity}`,
        ...(group.note ? { description: group.note } : {}),
        fields: [
            ["Host", format.userMention(group.hostId)],
            [`Members, ${group.memberIds.length} of ${group.size}`, group.memberIds.map(format.userMention).join(", ")],
            ...(group.startsAt !== undefined ? [["Starts", at(group.startsAt)] as const] : []),
            ...(closed === undefined
                ? openFields(group, card.state === "open" ? card.problem : undefined, prefix)
                : [["Status", closed] as const]),
        ],
    }
}
/**
 * Runs a change of a group with the edit of its card, after the changes of that group before it. Members join side by side, and without this
 * an older list of members could reach the card last
 */
export const inGroup = <A, E, R>(client: Client, serverId: string, groupNo: number, work: Effect.Effect<A, E, R>) =>
    inLine(client, `group:${serverId}:${groupNo}`, work)
/** Brings a group's card up to date. A card that cannot be edited, for example because staff deleted it, stays as it is */
export function updateLfgCard(client: Client, serverId: string, group: LfgGroup, card: LfgCardState) {
    if (!group.messageId) return Effect.void
    const target = { channelId: group.channelId, id: group.messageId },
        shown = lfgCard(group, card, replyPrefix(serverId, serverId))
    return inPostableStyle(serverReplyStyle(serverId), (style) =>
        client.messages.edit(
            target,
            // Fluxer highlights every mention of an edit that leaves the setting out
            { ...wholeBody(renderCard(shown, style)[0]!), allowedMentions: NO_MENTIONS },
            { timeoutMs: 5000 },
        ),
    ).pipe(
        Effect.asVoid,
        Effect.catchCause((cause) =>
            Cause.hasInterrupts(cause)
                ? Effect.failCause(cause)
                : warnFailure("A group card could not be updated", cause),
        ),
    )
}

/**
 * Gives back the places of a member who left the server and closes the groups they host. A server without open groups pays no request
 */
export function leaveLfgGroups(store: LfgStore, serverId: string, client: Client, userId: string) {
    return Effect.gen(function* () {
        if (!lfgCardIndex(client, serverId).mayHaveGroups()) return
        const { groups, left } = yield* store.work({ serverId, left: userId })
        for (const group of groups) {
            forgetLfgCard(client, serverId, group.messageId)
            yield* updateLfgCard(client, serverId, group, { state: "host-left" })
        }
        for (const group of left ?? []) yield* updateLfgCard(client, serverId, group, { state: "open" })
    })
}
/** Puts the bot's ✅ back on an open group's card after someone cleared it, so members still have it to press */
export function restoreLfgReaction(client: Client, serverId: string, message: MessageReference) {
    return lfgCardIndex(client, serverId).get(message.id)?.channelId === message.channelId
        ? seedLfgReaction(client, message)
        : Effect.void
}

/** Pages of expired groups one pass closes at most */
const PAGES_PER_PASS = 10
/** openRoom starts one full group whose room is due */
export function startLfgWorker(
    store: LfgStore,
    serverId: string,
    client: Client,
    openRoom?: (group: LfgGroup) => Effect.Effect<void, unknown>,
) {
    return Effect.gen(function* () {
        // The backend closes the groups it returns, so the next page holds other groups
        const pass = Effect.gen(function* () {
            for (let page = 0; page < PAGES_PER_PASS; page++) {
                const { groups, rooms = [] } = yield* store.work({ serverId, ...(openRoom ? { rooms: true } : {}) })
                for (const group of groups) {
                    forgetLfgCard(client, serverId, group.messageId)
                    yield* updateLfgCard(client, serverId, group, { state: "expired" })
                }
                for (const group of rooms)
                    if (openRoom) yield* contained(openRoom(group), "A full group could not start at its time")
                if (groups.length < LFG_WORK_PAGE && rooms.length < LFG_WORK_PAGE) return
            }
        })
        const { wake } = yield* startSignalledWorker(
            pass,
            Effect.logWarning("Due groups could not be read. They stay due for the next check"),
        )
        // The work dispatcher wakes this worker once groups are due
        return { notify: () => wake }
    })
}
