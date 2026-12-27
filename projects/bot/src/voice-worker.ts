import { visibleText } from "@neonflux/contracts/common"
import {
    VOICE_GENERATOR_LIMIT,
    VOICE_ROOM_LIMIT,
    type VoiceGenerator,
    type VoiceRoom,
    type VoiceRoomView,
} from "@neonflux/contracts/voice"
import {
    format,
    errors,
    ChannelType,
    type Client,
    type Message,
    type PreviousSnapshots,
    type VoiceState,
    type VoiceStateSnapshot,
} from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Context, Effect, Scope } from "effect"
import { contained, createLastingRead, forkContained, warnFailure } from "./contained.ts"
import { memberName } from "./member-evidence.ts"
import { VoiceStoreError, type VoiceStore } from "./voice-store.ts"
import { clip, duration } from "./reply-style.ts"
import { readAuthenticatedBotId } from "./safety-permissions.ts"
import { postVoicePanel, voiceRoomPage } from "./voice-panel.ts"

/** Rooms stay for this long after they become empty. A member who is mid-join can be invisible for up to 30 seconds */
export const voiceGraceMs = 45000
/** A group room waits this long for its first member, since the group is called in by a mention rather than moved in */
export const groupRoomGraceMs = 600000
/** How long a member stays in a generator before NeonFlux moves them. Fluxer's app ignores a move while it still connects to the first channel */
export const settleMs = 3000
/**
 * Some apps lose a move and drop out of voice about five seconds later, and nobody outside voice can be moved, so whoever left within lostMoveMs
 * of a move gets the way to their room. Going to another channel looks like leaving first, so NeonFlux waits switchMs to tell them apart
 */
const lostMoveMs = 10000,
    switchMs = 2000
export const voiceRoomLimit = VOICE_ROOM_LIMIT,
    voiceGeneratorLimit = VOICE_GENERATOR_LIMIT
const loadRetryMs = 60000
const shardRetryMs = 5000
/** The longest wait between two tries to delete an empty room that Fluxer did not let go */
const deleteRetryMaxMs = 3600000
/** How long a note in a generator's chat stays, unless it is no longer of use before. A room nobody joins is closed by then */
export const noticeStayMs = 60000
const joinWithin = `join it yourself within ${duration(voiceGraceMs / 1000)}`
export function renderRoomName(template: string, ownerName: string) {
    return (
        visibleText(clip(visibleText(template.replaceAll("{owner}", visibleText(ownerName))), 100, "")) || "Voice room"
    )
}

/**
 * A new room channel with its generator's category, member limit and region. Generator rooms and group rooms both start
 * here, and a group room holds at least its group, unless the generator sets no limit
 */
export function createRoomChannel(
    client: Client,
    serverId: string,
    generator: VoiceGenerator,
    name: string,
    groupSize = 0,
) {
    return Effect.gen(function* () {
        const created = yield* client.channels.create(
            serverId,
            {
                type: ChannelType.Voice,
                name,
                parentId: generator.categoryId,
                userLimit: generator.userLimit === null ? 0 : Math.max(generator.userLimit, groupSize),
            },
            { auditReason: "Temporary voice room" },
        )
        // Fluxer ignores rtc_region on creation, so a fixed region is set with an edit right after
        if (generator.region !== null) {
            const regions = yield* client.voice.getRegions()
            if (regions.length > 0 && !regions.some((known) => known.id === generator.region))
                yield* Effect.logWarning(
                    "A temporary voice room kept automatic region routing because its fixed region is not offered by Fluxer",
                )
            else
                yield* contained(
                    client.channels.edit(created.id, { rtcRegion: generator.region }),
                    "A temporary voice room kept automatic region routing because its fixed region could not be applied",
                )
        }
        return created
    })
}

/**
 * Voice leaves remembered since the last snapshot, which an older snapshot still waiting to run must not bring back. The leaves that matter
 * arrive while one snapshot waits for its server to start or for a slot, so this is far more than that needs. Past it, the tracker rejects
 * snapshots that are not newer than the newest leave it forgot, and cleanup waits for the next snapshot
 */
const leftLimit = 1000

export type VoiceRuntime = ReturnType<typeof createVoiceRuntime>
/** Each running server's voice runtime, so dashboard changes applied by the bot can refresh it */
export const voiceRuntimes = new Map<string, VoiceRuntime>()

/**
 * Temporary voice rooms for one server. Occupancy comes only from voice events keyed by connection.
 * A new gateway session of the server's shard, a restart or a community outage leaves the tracker unsynced until Fluxer sends
 * a fresh voice snapshot, and nothing is deleted while it is unsynced. A resume replays the missed events, so it keeps the tracker
 * and a due deletion only waits for the shard to be connected. Timers live in memory, so idle servers make no backend calls
 */
export function createVoiceRuntime(store: VoiceStore, serverId: string, websiteUrl?: string, multi = false) {
    const generators = new Map<string, VoiceGenerator>(),
        rooms = new Map<string, VoiceRoom>()
    // Which room each controls card belongs to, so a reaction on any other message costs no read at all. It fills with the rooms when they load,
    // which happens on the first voice event, so a server with no live rooms never reads it
    const panels = new Map<string, string>()
    const keepRoom = (room: VoiceRoom) => {
        rooms.set(room.channelId, room)
        if (room.panelMessageId) panels.set(room.panelMessageId, room.channelId)
    }
    // Each connection with the receipt of the event that set it and when it came to its channel, 0 for one that was there before, and the
    // receipt of each leave since the last snapshot
    const connections = new Map<string, { userId: string; channelId: string; receipt: number; since: number }>(),
        left = new Map<string, number>()
    let snapshotReceipt = 0,
        outageReceipt = 0,
        forgottenLeave = 0
    const timers = new Map<string, number>(),
        creating = new Set<string>()
    // A longer wait before a room's first deletion, which ends once anyone joined it
    const firstGrace = new Map<string, number>()
    // How often reading or deleting an empty room failed in a row, so each new try waits longer
    const failedDeletes = new Map<string, number>()
    // When each member was last moved, until they leave voice
    const moved = new Map<string, number>()
    // The note each member was last sent in a generator's chat, for as long as it stands there, and the room it leads to
    type Note = { text: string; roomId?: string | undefined; sent?: Pick<Message, "id" | "channelId"> }
    const notes = new Map<string, Note>()
    let loaded = false,
        lastLoadAt = Number.NEGATIVE_INFINITY,
        synced = false,
        sdkTracked = false,
        sessionEpoch: number | undefined,
        sequence = 0
    let client: Client | undefined, scope: Scope.Scope | undefined, services: Context.Context<never> | undefined

    // A shard's session epoch changes with every new session, which can miss voice events and then sends the snapshot again.
    // A resume replays the missed events and keeps it
    const shard = () => {
        const shardId = client?.shardIdForGuild(serverId)
        return client?.shards.find((known) => known.shardId === shardId)
    }
    const isSynced = () => {
        if (synced && shard()?.sessionEpoch !== sessionEpoch) {
            synced = false
            timers.clear()
        }
        return synced
    }
    const occupancy = (channelId: string) => {
        let count = 0
        for (const connection of connections.values()) if (connection.channelId === channelId) count++
        return count
    }
    // Room work and timers run with the server runtime's services, such as its Clock, whichever event started them
    const fork = <E, R>(effect: Effect.Effect<void, E, R>, warning: string) =>
        forkContained(effect, warning, scope, services)

    const load = Effect.gen(function* () {
        lastLoadAt = yield* Clock.currentTimeMillis
        const state = yield* store.query({ serverId, operation: { type: "state" } })
        if (state.type !== "state") return
        generators.clear()
        for (const generator of state.generators) generators.set(generator.channelId, generator)
        // Only this process changes room records, so rooms it already knows are kept
        for (const room of state.rooms) keepRoom(room)
        loaded = true
    })
    const lastingRead = createLastingRead()
    const ensureLoaded = Effect.gen(function* () {
        if (loaded) return true
        if ((yield* Clock.currentTimeMillis) - lastLoadAt < loadRetryMs) return false
        yield* contained(load, "Voice generators could not be loaded. Rooms pause until the backend answers")
        if (loaded) for (const channelId of [...rooms.keys()]) yield* reconcile(channelId)
        return loaded
    })

    const forget = (channelId: string) =>
        Effect.gen(function* () {
            timers.delete(channelId)
            firstGrace.delete(channelId)
            failedDeletes.delete(channelId)
            const panelMessageId = rooms.get(channelId)?.panelMessageId
            if (panelMessageId) panels.delete(panelMessageId)
            const room = rooms.delete(channelId),
                generator = generators.delete(channelId)
            if (room || generator)
                yield* contained(
                    store.rooms({ serverId, operation: { type: "forget", channelId } }),
                    "A deleted voice channel could not be forgotten. Its record is checked again when the bot restarts",
                )
        })
    const current = (channelId: string, token: number) =>
        timers.get(channelId) === token && rooms.has(channelId) && isSynced() && occupancy(channelId) === 0
    const connected = () => shard()?.state === "Connected"
    const attemptDelete = (channelId: string, token: number) =>
        Effect.gen(function* () {
            // While the server's shard is down the room's occupancy may have changed unseen, so the deletion waits for the
            // connection and then starts over, since the replayed events may have changed the room
            while (true) {
                if (!current(channelId, token)) return
                if (!connected()) {
                    yield* Effect.sleep(shardRetryMs)
                    continue
                }
                const native = client!
                const read = yield* native.channels.fetch(channelId, { timeoutMs: 5000 }).pipe(
                    Effect.map((channel) => ({ channel, missing: false })),
                    Effect.catch((error) =>
                        Effect.succeed({ channel: undefined, missing: errors.isNotFound(error, "channel") }),
                    ),
                )
                if (read.missing) {
                    yield* forget(channelId)
                    return
                }
                if (!connected()) continue
                if (!read.channel) {
                    if (timers.get(channelId) === token) yield* retryDelete(channelId)
                    return
                }
                if (
                    read.channel.id !== channelId ||
                    read.channel.guildId !== serverId ||
                    read.channel.type !== ChannelType.Voice
                ) {
                    if (timers.get(channelId) === token) timers.delete(channelId)
                    return
                }
                // A join can arrive while the read is in flight, so emptiness and sync are checked again right before deleting
                if (
                    sdkTracked &&
                    !(yield* native.voice.isGuildSynced(serverId).pipe(Effect.catch(() => Effect.succeed(false))))
                ) {
                    synced = false
                    timers.clear()
                    return
                }
                if (!current(channelId, token)) return
                timers.delete(channelId)
                // A room that is already gone counts as deleted
                const failed = yield* native.channels
                    .delete(channelId, { auditReason: "Temporary voice room was empty" })
                    .pipe(
                        Effect.as(undefined),
                        Effect.catch((error) =>
                            Effect.succeed(errors.isNotFound(error, "channel") ? undefined : { error }),
                        ),
                    )
                if (!failed) yield* forget(channelId)
                else {
                    yield* warnFailure(
                        "A temporary voice room could not be deleted. NeonFlux tries again while it stays empty",
                        failed.error,
                    )
                    yield* retryDelete(channelId)
                }
                return
            }
        })
    // One failed request to Fluxer must not leave an empty room behind, so its timer starts over with a longer wait each time
    const retryDelete = (channelId: string): Effect.Effect<void> =>
        Effect.suspend(() => {
            timers.delete(channelId)
            firstGrace.delete(channelId)
            failedDeletes.set(channelId, (failedDeletes.get(channelId) ?? 0) + 1)
            return reconcile(channelId)
        })
    const reconcile = (channelId: string): Effect.Effect<void> =>
        Effect.gen(function* () {
            if (!rooms.has(channelId) || occupancy(channelId) > 0 || !isSynced()) {
                timers.delete(channelId)
                failedDeletes.delete(channelId)
                return
            }
            if (timers.has(channelId)) return
            const token = ++sequence
            timers.set(channelId, token)
            yield* fork(
                Effect.sleep(
                    firstGrace.get(channelId) ??
                        Math.min(deleteRetryMaxMs, voiceGraceMs * 2 ** (failedDeletes.get(channelId) ?? 0)),
                ).pipe(Effect.andThen(attemptDelete(channelId, token))),
                "Temporary voice room cleanup stopped",
            )
        })

    /** Records a room's fresh state. The change itself already happened in Fluxer, so a failure here only leaves its website page behind */
    const updateRoom = (
        channelId: string,
        change: { panelMessageId?: string; view?: VoiceRoomView; heldAllow?: string; lockGrants?: string[] },
    ) =>
        contained(
            store.rooms({ serverId, operation: { type: "update", channelId, ...change } }).pipe(
                Effect.map((result) => {
                    if (result.type === "updated" && result.room) keepRoom(result.room)
                }),
            ),
            "A temporary voice room's state could not be recorded",
        )
    /** Posts a room's controls card and replaces the one it had. A card whose outcome is unknown is never sent again by itself */
    const postPanel = (channelId: string) =>
        Effect.gen(function* () {
            const native = client!,
                earlier = rooms.get(channelId)?.panelMessageId
            const { messageId, react } = yield* postVoicePanel(
                native,
                serverId,
                channelId,
                voiceRoomPage(websiteUrl, serverId, multi),
            )
            // In memory before the reactions, so a member who reacts at once is heard
            panels.set(messageId, channelId)
            yield* react
            yield* updateRoom(channelId, { panelMessageId: messageId })
            if (earlier) {
                panels.delete(earlier)
                yield* native.messages.delete({ id: earlier, channelId }, { timeoutMs: 5000 }).pipe(Effect.ignore)
            }
        })
    /** The card every new room gets unless its generator turned it off */
    const welcomePanel = (room: VoiceRoom) =>
        ensureLoaded.pipe(
            Effect.flatMap(() =>
                generators.get(room.generatorChannelId)?.panel === false
                    ? Effect.void
                    : contained(
                          postPanel(room.channelId),
                          "A temporary voice room's controls card could not be posted",
                      ),
            ),
        )
    /** Takes a note away, once it is of no more use */
    const dropNote = (userId: string, note: Note) =>
        Effect.suspend(() => {
            if (notes.get(userId) === note) notes.delete(userId)
            const { sent } = note
            delete note.sent
            return sent
                ? contained(
                      client!.messages.delete({ id: sent.id, channelId: sent.channelId }, { timeoutMs: 5000 }),
                      "A note about a temporary voice room could not be removed",
                  )
                : Effect.void
        })
    /** Tells a member something in a generator's chat. The same note is not sent twice while it stands there, and a new one replaces the last */
    const notice = (generator: VoiceGenerator, userId: string, text: string, roomId?: string) =>
        Effect.gen(function* () {
            const last = notes.get(userId)
            if (last?.text === text) return
            const note: Note = { text, roomId }
            notes.set(userId, note)
            if (last) yield* dropNote(userId, last)
            yield* contained(
                client!.messages
                    .send(generator.channelId, { content: `${format.userMention(userId)} ${text}` })
                    .pipe(Effect.tap((sent) => Effect.sync(() => (note.sent = sent)))),
                text,
            )
            // They may have found their room while the note was on its way, or a newer note took its place
            const there = [...connections.values()].some(
                (connection) => connection.userId === userId && connection.channelId === roomId,
            )
            if (!note.sent || there || notes.get(userId) !== note) return yield* dropNote(userId, note)
            yield* fork(
                Effect.sleep(noticeStayMs).pipe(Effect.andThen(dropNote(userId, note))),
                "A note about a temporary voice room could not be removed",
            )
        })
    /** Waits until a member's app had time to connect to the generator, and answers the connection to move, or undefined when they left it */
    const settled = (userId: string, channelId: string) =>
        Effect.gen(function* () {
            while (true) {
                const own = [...connections].findLast(
                    ([, connection]) => connection.userId === userId && connection.channelId === channelId,
                )
                if (!own) return undefined
                const wait = own[1].since + settleMs - (yield* Clock.currentTimeMillis)
                if (wait <= 0) return own[0]
                yield* Effect.sleep(wait)
            }
        })
    // Fluxer lets nobody move the server owner, so they get the way to their room right away. It also refuses to move members ranked at or above
    // the bot, whatever its permissions, and into an occupied room whose members all use peer-to-peer voice, so whoever could not be moved is
    // told where their room is
    const move = (userId: string, channelId: string, generator: VoiceGenerator) =>
        Effect.gen(function* () {
            const room = `Your room is ${format.channelMention(channelId)}`
            const ownerId = yield* client!.guilds.getOrFetch(serverId).pipe(
                Effect.map((guild) => guild.ownerId),
                Effect.catch(() => Effect.succeed(undefined)),
            )
            if (userId === ownerId)
                return yield* notice(
                    generator,
                    userId,
                    `${room}. Fluxer lets nobody move the owner of a server, so ${joinWithin}`,
                    channelId,
                )
            const connectionId = yield* settled(userId, generator.channelId)
            // They left or went elsewhere by themselves
            if (connectionId === undefined) return
            moved.set(userId, yield* Clock.currentTimeMillis)
            yield* client!.members
                .move({ guildId: serverId, userId, connectionId }, channelId, { auditReason: "Temporary voice room" })
                .pipe(
                    Effect.as(undefined),
                    Effect.catchCause((cause) =>
                        Cause.hasInterrupts(cause)
                            ? Effect.failCause(cause)
                            : warnFailure("A member could not be moved into their temporary voice room", cause).pipe(
                                  Effect.as(cause),
                              ),
                    ),
                    Effect.flatMap((refusal) =>
                        refusal === undefined
                            ? Effect.void
                            : notice(
                                  generator,
                                  userId,
                                  // Joining by themselves fails the same way with an app that is too old
                                  errors.inspect(refusal).apiCode === "voiceMoveTargetUnsupported"
                                      ? `${room}, but your Fluxer app cannot join it yet. Update the app, then try again`
                                      : `${room}. Fluxer did not let NeonFlux move you there, so ${joinWithin}`,
                                  channelId,
                              ),
                    ),
                )
        })
    /** Tells a member who left voice right after a move where their room is, unless they only went to another channel */
    const showWayBack = (userId: string) =>
        Effect.gen(function* () {
            yield* Effect.sleep(switchMs)
            const room = [...rooms.values()].find((owned) => owned.ownerId === userId),
                generator = generators.get(room?.generatorChannelId ?? "")
            if (!room || !generator || [...connections.values()].some((connection) => connection.userId === userId))
                return
            // The room stays open for as long as the note says
            timers.delete(room.channelId)
            yield* reconcile(room.channelId)
            yield* notice(
                generator,
                userId,
                `Your room is ${format.channelMention(room.channelId)}. If you dropped out on the way there, ${joinWithin}`,
                room.channelId,
            )
        })
    const joinGenerator = (state: VoiceState) =>
        Effect.gen(function* () {
            const native = client!,
                generator = generators.get(state.channelId ?? "")
            if (!generator || creating.has(state.userId) || state.userId === (yield* readAuthenticatedBotId(native)))
                return
            creating.add(state.userId)
            yield* Effect.gen(function* () {
                const owned = [...rooms.values()].find((room) => room.ownerId === state.userId)
                if (owned) {
                    // Their room does not close while they are on the way back to it
                    timers.delete(owned.channelId)
                    yield* move(state.userId, owned.channelId, generator)
                    yield* reconcile(owned.channelId)
                    return
                }
                const full = `This server has reached its limit of ${voiceRoomLimit} temporary voice rooms`
                if (rooms.size >= voiceRoomLimit) {
                    yield* notice(generator, state.userId, full)
                    return
                }
                // Fluxer usually sends the member with the voice state, which saves a read
                const member =
                    state.member ??
                    (yield* native.members.fetch({ guildId: serverId, userId: state.userId }, { timeoutMs: 5000 }))
                if (member.isBot || member.guildId !== serverId || member.userId !== state.userId) return
                const created = yield* createRoomChannel(
                    native,
                    serverId,
                    generator,
                    renderRoomName(generator.template, memberName(member)),
                )
                const recorded = yield* store
                    .rooms({
                        serverId,
                        operation: {
                            type: "create",
                            channelId: created.id,
                            ownerId: state.userId,
                            generatorChannelId: generator.channelId,
                        },
                    })
                    .pipe(Effect.catch(() => Effect.succeed(undefined)))
                if (recorded?.type !== "created") {
                    // An unrecorded room would never be cleaned up, so the channel created moments ago is removed before anyone is moved in
                    yield* contained(
                        native.channels.delete(created.id, {
                            auditReason: "Temporary voice room could not be recorded",
                        }),
                        "An unrecorded temporary voice room could not be removed",
                    )
                    if (recorded?.type === "refused" && recorded.room) {
                        rooms.set(recorded.room.channelId, recorded.room)
                        yield* move(state.userId, recorded.room.channelId, generator)
                    } else if (recorded?.type === "refused" && recorded.reason === "room-limit")
                        yield* notice(generator, state.userId, full)
                    return
                }
                rooms.set(created.id, recorded.room)
                yield* reconcile(created.id)
                yield* Effect.all([move(state.userId, created.id, generator), welcomePanel(recorded.room)], {
                    concurrency: 2,
                    discard: true,
                })
            }).pipe(
                Effect.ensuring(
                    Effect.sync(() => {
                        creating.delete(state.userId)
                    }),
                ),
            )
        })

    const runtime = {
        serverId,
        // Generators and rooms load on the first voice event or room command. Nothing is deleted before a voice snapshot, which loads
        // them too, so a server whose members never use voice costs no backend call at startup
        start: (native: Client) =>
            Effect.gen(function* () {
                client = native
                scope = yield* Effect.scope
                services = yield* Effect.context<never>()
                voiceRuntimes.set(serverId, runtime)
                const alreadySynced = yield* native.voice
                    .isGuildSynced(serverId)
                    .pipe(Effect.catch(() => Effect.succeed(false)))
                if (alreadySynced && !synced) {
                    const cachedStates = yield* native.voice
                        .getGuildStates(serverId)
                        .pipe(Effect.catch(() => Effect.succeed([])))
                    for (const state of cachedStates) {
                        if (state.channelId && !connections.has(state.connectionId) && !left.has(state.connectionId))
                            connections.set(state.connectionId, {
                                userId: state.userId,
                                channelId: state.channelId,
                                receipt: snapshotReceipt,
                                since: 0,
                            })
                    }
                    synced = true
                    sdkTracked = true
                    sessionEpoch = shard()?.sessionEpoch
                }
                yield* Effect.addFinalizer(() =>
                    Effect.sync(() => {
                        if (voiceRuntimes.get(serverId) === runtime) voiceRuntimes.delete(serverId)
                    }),
                )
            }),
        /** Loads generators and rooms once, so a room command finds the rooms recorded before a restart. False while the backend is unavailable */
        ready: ensureLoaded,
        reload: () =>
            lastingRead(
                load.pipe(Effect.andThen(Effect.forEach([...rooms.keys()], reconcile, { discard: true }))),
                "Voice generators could not be refreshed. They are read again",
                scope,
            ),
        voiceState: (state: VoiceState, receipt: number, cachedPrevious?: PreviousSnapshots["voiceStateUpdate"]) =>
            Effect.gen(function* () {
                // A snapshot received after the update already holds its effect. The server's updates run in the order they were received
                if (state.guildId !== serverId || receipt < snapshotReceipt) return
                const previous = connections.get(state.connectionId) ?? cachedPrevious
                left.delete(state.connectionId)
                const now = yield* Clock.currentTimeMillis
                if (state.channelId === null) {
                    const movedAt = moved.get(state.userId)
                    moved.delete(state.userId)
                    if (movedAt !== undefined && now - movedAt < lostMoveMs)
                        yield* fork(
                            showWayBack(state.userId),
                            "A member who dropped out of voice could not be told where their room is",
                        )
                    connections.delete(state.connectionId)
                    left.set(state.connectionId, receipt)
                    if (left.size > leftLimit) {
                        const [oldest, at] = left.entries().next().value!
                        left.delete(oldest)
                        forgottenLeave = Math.max(forgottenLeave, at)
                    }
                } else {
                    const here = connections.get(state.connectionId)
                    connections.set(state.connectionId, {
                        userId: state.userId,
                        channelId: state.channelId,
                        receipt,
                        since: here?.channelId === state.channelId ? here.since : now,
                    })
                    firstGrace.delete(state.channelId)
                    const note = notes.get(state.userId)
                    if (note?.roomId === state.channelId)
                        yield* fork(
                            dropNote(state.userId, note),
                            "A note about a temporary voice room could not be removed",
                        )
                }
                if (!loaded && isSynced() && previous?.channelId) yield* ensureLoaded
                for (const channelId of new Set([previous?.channelId, state.channelId]))
                    if (channelId && rooms.has(channelId)) yield* reconcile(channelId)
                if (
                    state.channelId === null ||
                    previous?.channelId === state.channelId ||
                    !(yield* ensureLoaded) ||
                    !generators.has(state.channelId)
                )
                    return
                yield* fork(joinGenerator(state), "A temporary voice room could not be created")
            }),
        // A fresh full list replaces the tracker, the only event that makes deletion safe again. A snapshot received before one that was
        // applied, before an unavailable notice that was applied or before a leave that was forgotten is stale. A connection set by an event received after the snapshot stays
        /** The epoch is the receiving shard's session when the client accepted the snapshot, from the event's context */
        snapshot: (snapshot: VoiceStateSnapshot, epoch: number, receipt: number) =>
            Effect.gen(function* () {
                if (
                    snapshot.guildId !== serverId ||
                    receipt < snapshotReceipt ||
                    receipt < outageReceipt ||
                    receipt <= forgottenLeave
                )
                    return
                const newer = [...connections].filter(([, connection]) => connection.receipt > receipt)
                connections.clear()
                for (const [connectionId, connection] of newer) connections.set(connectionId, connection)
                for (const [connectionId, at] of left) if (at < receipt) left.delete(connectionId)
                const listed = snapshot.voiceStates.filter(
                    (state) => state.channelId && !connections.has(state.connectionId) && !left.has(state.connectionId),
                )
                for (const state of listed)
                    connections.set(state.connectionId, {
                        userId: state.userId,
                        channelId: state.channelId!,
                        receipt,
                        since: 0,
                    })
                timers.clear()
                synced = true
                if (
                    client &&
                    (yield* client.voice.isGuildSynced(serverId).pipe(Effect.catch(() => Effect.succeed(false))))
                )
                    sdkTracked = true
                sessionEpoch = epoch
                snapshotReceipt = receipt
                if (!(yield* ensureLoaded)) return
                for (const channelId of [...rooms.keys()]) yield* reconcile(channelId)
                for (const state of listed)
                    if (generators.has(state.channelId!))
                        yield* fork(joinGenerator(state), "A temporary voice room could not be created")
            }),
        // An unavailable notice received before an applied snapshot is stale, since the snapshot came after the outage
        unavailable: (receipt: number) =>
            Effect.sync(() => {
                if (receipt < snapshotReceipt) return
                synced = false
                timers.clear()
                outageReceipt = Math.max(outageReceipt, receipt)
            }),
        channelDeleted: (channelId: string) =>
            rooms.has(channelId) || generators.has(channelId) ? forget(channelId) : Effect.void,
        ownedRoom: (userId: string) => [...rooms.values()].find((room) => room.ownerId === userId),
        /** The members in a channel now, or undefined until Fluxer's voice list makes the tracker current */
        occupants: (channelId: string) =>
            isSynced()
                ? [...connections.values()].filter((c) => c.channelId === channelId).map((c) => c.userId)
                : undefined,
        /** The temporary room a member is in now, null for none, or undefined until the tracker is current */
        memberRoom: (userId: string) => {
            if (!isSynced()) return undefined
            for (const connection of connections.values())
                if (connection.userId === userId && rooms.has(connection.channelId)) return connection.channelId
            return null
        },
        /** A room the backend gave a new owner. This process keeps its own room records, so it records the change here */
        setRoom: (room: VoiceRoom) => {
            keepRoom(room)
        },
        /** The room whose controls card this message is. Reads only memory */
        panelRoom: (messageId: string) => panels.get(messageId),
        postPanel,
        updateRoom,
        /** A room another feature created and recorded, such as a group room. It follows the room rules, after a first wait of graceMs */
        adopt: (room: VoiceRoom, graceMs: number) =>
            Effect.suspend(() => {
                rooms.set(room.channelId, room)
                firstGrace.set(room.channelId, graceMs)
                return reconcile(room.channelId).pipe(Effect.andThen(welcomePanel(room)))
            }),
        /** The backend's record of a room, or null when it has none, for a feature that lost the answer to recording it */
        recordedRoom: (channelId: string) =>
            store
                .query({ serverId, operation: { type: "state" } })
                .pipe(
                    Effect.flatMap((state) =>
                        state.type === "state"
                            ? Effect.succeed(state.rooms.find((room) => room.channelId === channelId) ?? null)
                            : Effect.fail(new VoiceStoreError({ operation: "query", status: null })),
                    ),
                ),
        setGenerator: (generator: VoiceGenerator) => {
            generators.set(generator.channelId, generator)
        },
        removeGenerator: (channelId: string) => {
            generators.delete(channelId)
        },
    }
    return runtime
}
