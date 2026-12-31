import assert from "node:assert/strict"
import test from "node:test"
import type { ModerationActor } from "@neonflux/contracts/shared"
import type {
    VoiceGenerator,
    VoiceJob,
    VoiceManageResult,
    VoiceMemberOperation,
    VoiceQueryResult,
    VoiceRoom,
    VoiceRoomsResult,
} from "@neonflux/contracts/voice"
import type {
    DashboardConfigurationJob,
    DashboardConfigurationNativeTarget,
    DashboardConfigurationOperationMap,
    DashboardConfigurationReadyJob,
} from "@neonflux/contracts/dashboard"
import {
    ChannelType,
    Permissions,
    type BotEventContext,
    type Client,
    type GuildVoiceState,
    type RtcRegion,
    type VoiceStateSnapshot,
} from "@neontechspace/fluxerly/effect"
import { createFixtures, createModelFixtures, createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Deferred, Effect, Exit, Fiber, Logger, Redacted } from "effect"
import { TestClock } from "effect/testing"
import { createBotOptions } from "../src/bot.ts"
import { processDashboardConfigurationPass } from "../src/dashboard-configuration.ts"
import { parseServerScope } from "@neonflux/contracts/service"
import { VoiceStoreError, type VoiceStore } from "../src/voice-store.ts"
import { defaultJailSettings } from "@neonflux/contracts/jail"
import { forgetJail, rememberJail } from "../src/jail-memory.ts"
import {
    handleVoiceCommand,
    prepareVoiceDashboardJob,
    processVoiceMemberPass,
    VoiceDashboardError,
} from "../src/voice-management.ts"
import { voiceRoomPage } from "../src/voice-panel.ts"
import { createRoomChannel, createVoiceRuntime, noticeStayMs, renderRoomName, settleMs } from "../src/voice-worker.ts"
import { claimed, fakeClient, mockBackend, quietSignal } from "./backend-fake.ts"
import { shown } from "./shown.ts"

const token = Redacted.make("synthetic-voice-test-token")

test("voiceRoomPage omits the server ID in single mode, includes it in multi mode, and omits the link when no website is configured", () => {
    assert.equal(
        voiceRoomPage("https://dashboard.synthetic.invalid", "1576912625952882688"),
        "https://dashboard.synthetic.invalid/me/voice",
    )
    assert.equal(
        voiceRoomPage("https://dashboard.synthetic.invalid", "1576912625952882688", true),
        "https://dashboard.synthetic.invalid/servers/1576912625952882688/me/voice",
    )
    assert.equal(voiceRoomPage(undefined, "1576912625952882688"), undefined)
    assert.equal(voiceRoomPage(undefined, "1576912625952882688", true), undefined)
})
const generatorId = "5001",
    categoryId = "5002",
    ownerId = "6001",
    strangerId = "6002",
    adminId = "6003",
    serverOwnerId = "6009"
const generator = (fields: Partial<VoiceGenerator> = {}): VoiceGenerator => ({
    channelId: generatorId,
    categoryId,
    template: "{owner}'s room",
    userLimit: 4,
    region: null,
    panel: false,
    revision: 1,
    createdAt: 0,
    updatedAt: 0,
    ...fields,
})
const room = (channelId: string, owner = ownerId): VoiceRoom => ({
    channelId,
    ownerId: owner,
    generatorChannelId: generatorId,
    createdAt: 0,
})

/** The backend's voice rules in memory: Owners and Administrators are staff, one room per owner and the documented caps */
function memoryStore(initial: { generators?: VoiceGenerator[]; rooms?: VoiceRoom[] } = {}) {
    const generators = new Map((initial.generators ?? []).map((value) => [value.channelId, value])),
        rooms = new Map((initial.rooms ?? []).map((value) => [value.channelId, value]))
    const calls: { method: string; operation: unknown }[] = []
    const jobs: VoiceJob[] = [],
        finished = new Map<string, string | undefined>(),
        claims = new Map<string, readonly string[]>()
    let paused = false,
        finishFails = false
    const staff = (actor: ModerationActor) => actor.isOwner || actor.isAdministrator
    const fail = (status: number) => Effect.fail(new VoiceStoreError({ operation: "manage", status }))
    const store: VoiceStore = {
        query: (input) =>
            Effect.sync((): VoiceQueryResult => {
                calls.push({ method: "query", operation: input.operation })
                const op = input.operation
                if (op.type === "state")
                    return { type: "state", generators: [...generators.values()], rooms: [...rooms.values()] }
                const found = op.channelId
                    ? rooms.get(op.channelId)
                    : [...rooms.values()].find((value) => value.ownerId === op.actor.userId)
                return {
                    type: "authority",
                    staff: staff(op.actor),
                    room: found ?? null,
                    generators: [...generators.values()],
                    rooms: rooms.size,
                    ...(paused ? { paused: true as const } : {}),
                }
            }),
        manage: (input) =>
            Effect.suspend((): Effect.Effect<VoiceManageResult, VoiceStoreError> => {
                calls.push({ method: "manage", operation: input.operation })
                const op = input.operation
                if (!staff(input.actor)) return fail(403)
                if (op.type === "generator-add") {
                    if (generators.size >= 10) return fail(429)
                    const created = generator({
                        channelId: op.channelId,
                        categoryId: op.categoryId,
                        template: op.template,
                        userLimit: op.userLimit,
                        region: op.region,
                    })
                    generators.set(created.channelId, created)
                    return Effect.succeed({ type: "generator", generator: created })
                }
                const current = generators.get(op.channelId)
                if (!current) return fail(404)
                if (op.type === "generator-remove") {
                    generators.delete(op.channelId)
                    return Effect.succeed({ type: "removed", channelId: op.channelId })
                }
                const { channelName: _name, ...patch } = op.patch,
                    next = { ...current, ...patch, revision: current.revision + 1 }
                generators.set(op.channelId, next)
                return Effect.succeed({ type: "generator", generator: next })
            }),
        rooms: (input) =>
            Effect.sync((): VoiceRoomsResult => {
                calls.push({ method: "rooms", operation: input.operation })
                const op = input.operation
                if (op.type === "forget")
                    return {
                        type: "forgotten",
                        room: rooms.delete(op.channelId),
                        generator: generators.delete(op.channelId),
                    }
                if (op.type === "transfer") {
                    const current = rooms.get(op.channelId)
                    if (current?.ownerId !== op.expectedOwnerId) return { type: "not-transferred", reason: "changed" }
                    if ([...rooms.values()].some((value) => value.ownerId === op.ownerId))
                        return { type: "not-transferred", reason: "owner" }
                    const moved = { ...current, ownerId: op.ownerId }
                    rooms.set(op.channelId, moved)
                    return { type: "transferred", room: moved }
                }
                if (op.type === "update") {
                    const current = rooms.get(op.channelId)
                    if (!current) return { type: "updated", room: null }
                    const { type: _type, channelId: _channel, heldAllow, lockGrants, ...change } = op,
                        { heldAllow: _held, lockGrants: _grants, ...kept } = current
                    const held = heldAllow ?? current.heldAllow,
                        grants = lockGrants ?? current.lockGrants
                    const next = {
                        ...kept,
                        ...change,
                        ...(held && held !== "0" ? { heldAllow: held } : {}),
                        ...(grants?.length ? { lockGrants: grants } : {}),
                    }
                    rooms.set(op.channelId, next)
                    return { type: "updated", room: next }
                }
                if (!generators.has(op.generatorChannelId)) return { type: "refused", reason: "generator" }
                const existing = [...rooms.values()].find((value) => value.ownerId === op.ownerId)
                if (existing) return { type: "refused", reason: "owner", room: existing }
                if (rooms.size >= 50) return { type: "refused", reason: "room-limit" }
                const created = room(op.channelId, op.ownerId)
                rooms.set(created.channelId, created)
                return { type: "created", room: created }
            }),
        memberReady: () =>
            Effect.sync(() => {
                calls.push({ method: "memberReady", operation: null })
                return { jobs: jobs.splice(0, 4) }
            }),
        memberStart: (input) =>
            Effect.sync(() => {
                if (claims.has(input.jobId)) return { started: false }
                claims.set(input.jobId, input.roleIds)
                return { started: true }
            }),
        memberFinish: (input) =>
            Effect.suspend(() => {
                if (finishFails) return fail(503)
                finished.set(input.jobId, input.error)
                return Effect.succeed({
                    job: {
                        id: input.jobId,
                        actorId: ownerId,
                        operation: { type: "lookup" } as VoiceMemberOperation,
                        state: input.error ? ("failed" as const) : ("applied" as const),
                        createdAt: 0,
                        expiresAt: 120000,
                    },
                })
            }),
    }
    return {
        store,
        calls,
        generators,
        rooms,
        jobs,
        finished,
        claims,
        setPaused: (value: boolean) => {
            paused = value
        },
        setFinishFails: (value: boolean) => {
            finishFails = value
        },
    }
}

type Bot = Effect.Success<ReturnType<typeof createTestBot>>
const segment = (path: string, index: number) => path.split("/")[index]!
/** Fake Fluxer routes for rooms, members and permission reads. Every created channel is a voice channel */
function platform(bot: Bot) {
    const f = bot.fixtures,
        created: string[] = []
    // Fluxer's overwrites of each room, kept current by the bot's writes as the real service would
    const overwriteState = new Map<string, { id: string; type: number; allow: string; deny: string }[]>()
    const timedOut = new Set<string>()
    const botRole = f.role({ position: 20, permissions: Permissions.Administrator.toString() }),
        adminRole = f.role({ position: 10, permissions: Permissions.Administrator.toString() })
    bot.rest.respond("GET /guilds/:id", { body: f.guild({ owner_id: serverOwnerId }) })
    const roles = bot.rest.respond("GET /guilds/:id/roles", {
        body: [f.role({ id: f.ids.guild, permissions: "0" }), botRole, adminRole],
    })
    const member = bot.rest.respond("GET /guilds/:id/members/:id", (request) => {
        const userId = segment(request.path, 4)
        return {
            body: f.member({
                user: userId === f.ids.bot ? f.botUser() : f.user({ id: userId, username: `user${userId}` }),
                roles: userId === f.ids.bot ? [botRole.id] : userId === adminId ? [adminRole.id] : [],
                ...(timedOut.has(userId) ? { communication_disabled_until: "2099-01-01T00:00:00.000Z" } : {}),
            }),
        }
    })
    const read = bot.rest.respond("GET /channels/:id", (request) => ({
        body: f.channel({
            id: segment(request.path, 2),
            type: segment(request.path, 2) === categoryId ? 4 : 2,
            permission_overwrites: overwriteState.get(segment(request.path, 2)) ?? [],
            user_limit: limits.get(segment(request.path, 2)) ?? 0,
        }),
    }))
    const create = bot.rest.respond(`POST /guilds/${f.ids.guild}/channels`, (request) => {
        const body = request.body as { name: string; parent_id?: string | null },
            id = f.nextId()
        created.push(id)
        return { body: f.channel({ id, type: 2, name: body.name, parent_id: body.parent_id ?? null }) }
    })
    const limits = new Map<string, number>()
    const edit = bot.rest.respond("PATCH /channels/:id", (request) => {
        const body = request.body as {
            permission_overwrites?: { id: string; type: number; allow: string; deny: string }[]
            user_limit?: number
        }
        if (body.permission_overwrites) overwriteState.set(segment(request.path, 2), body.permission_overwrites)
        if (body.user_limit !== undefined) limits.set(segment(request.path, 2), body.user_limit)
        return { body: f.channel({ id: segment(request.path, 2), type: 2 }) }
    })
    const move = bot.rest.respond("PATCH /guilds/:id/members/:id", (request) => ({
        body: f.member({ user: f.user({ id: segment(request.path, 4) }) }),
    }))
    const remove = bot.rest.respond("DELETE /channels/:id", { status: 204 })
    const overwrite = bot.rest.respond("PUT /channels/:id/permissions/:id", (request) => {
        const body = request.body as { type: number; allow: string; deny: string },
            id = segment(request.path, 4),
            list = (overwriteState.get(segment(request.path, 2)) ?? []).filter((entry) => entry.id !== id)
        overwriteState.set(segment(request.path, 2), [...list, { id, ...body }])
        return { status: 204 }
    })
    const addReaction = bot.rest.respond("PUT /channels/:id/messages/:id/reactions/:id/@me", { status: 204 })
    const removeReaction = bot.rest.respond("DELETE /channels/:id/messages/:id/reactions/:id/:id", { status: 204 })
    const removeMessage = bot.rest.respond("DELETE /channels/:id/messages/:id", { status: 204 })
    const messages = bot.rest.respond("POST /channels/:id/messages", (request) => ({
        body: f.message({ channel_id: segment(request.path, 2), author: f.botUser() }),
    }))
    return {
        created,
        member,
        read,
        create,
        edit,
        move,
        remove,
        overwrite,
        messages,
        roles,
        botRole,
        adminRole,
        addReaction,
        removeReaction,
        removeMessage,
        overwriteState,
        timedOut,
    }
}
const voice = (bot: Bot, userId: string, channelId: string | null, connectionId: string) => ({
    guild_id: bot.fixtures.ids.guild,
    channel_id: channelId,
    user_id: userId,
    connection_id: connectionId,
    mute: false,
    deaf: false,
    self_mute: false,
    self_deaf: false,
    is_mobile: false,
    suppress: false,
})
const snapshot = (bot: Bot, states: ReturnType<typeof voice>[] = []) =>
    bot.emit("GUILD_CREATE", bot.fixtures.guildCreate({ voice_states: states }))
const say = (bot: Bot, userId: string, content: string) =>
    bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content, author: bot.fixtures.user({ id: userId }) }))
const replies = (native: ReturnType<typeof platform>) =>
    native.messages.requests().map((request) => shown(request.body))
/** The next move, which waits until the member's app had time to connect to the generator */
const settledMove = (native: ReturnType<typeof platform>, wait = settleMs) =>
    TestClock.adjust(wait).pipe(Effect.andThen(native.move.next()))
const deletes = (native: ReturnType<typeof platform>) =>
    native.remove.requests().map((request) => segment(request.path, 2))
function run(
    initial: Parameters<typeof memoryStore>[0],
    body: (
        bot: Bot,
        native: ReturnType<typeof platform>,
        memory: ReturnType<typeof memoryStore>,
    ) => Effect.Effect<void, unknown>,
) {
    const f = createFixtures(),
        memory = memoryStore(initial)
    return Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                    createBotOptions({ token, serverId: f.ids.guild }, { voice: memory.store }),
                )
                const native = platform(bot)
                yield* bot.ready()
                yield* body(bot, native, memory)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
}

test("joining a generator creates the owner's room, sets a fixed region after creation and moves them in", async () => {
    await run({ generators: [generator({ region: "eu-west" })] }, (bot, native, memory) =>
        Effect.gen(function* () {
            yield* snapshot(bot)
            yield* bot.emit("VOICE_STATE_UPDATE", voice(bot, ownerId, generatorId, "c1"))
            const moved = yield* settledMove(native)
            yield* bot.idle()
            const [roomId] = native.created
            assert.equal(native.created.length, 1)
            assert.deepEqual(native.create.requests()[0]!.body, {
                type: 2,
                name: `user${ownerId}'s room`,
                parent_id: categoryId,
                user_limit: 4,
            })
            // Fluxer ignores rtc_region on creation, so the region follows as an edit of the new room
            assert.deepEqual(
                native.edit.requests().map((request) => [segment(request.path, 2), request.body]),
                [[roomId, { rtc_region: "eu-west" }]],
            )
            assert.deepEqual(memory.rooms.get(roomId!), room(roomId!))
            assert.equal(moved.path, `/guilds/${bot.fixtures.ids.guild}/members/${ownerId}`)
            assert.deepEqual(moved.body, { channel_id: roomId, connection_id: "c1" })
        }),
    )
})

test("a voice state that carries the member names the room without reading the member again", async () => {
    await run({ generators: [generator()] }, (bot, native) =>
        Effect.gen(function* () {
            yield* snapshot(bot)
            const reads = native.member.requests().length
            const member = bot.fixtures.member({
                user: bot.fixtures.user({ id: ownerId, username: "unused" }),
                nick: "Nova",
            })
            yield* bot.emit("VOICE_STATE_UPDATE", { ...voice(bot, ownerId, generatorId, "c1"), member })
            yield* settledMove(native)
            yield* bot.idle()
            assert.equal((native.create.requests()[0]!.body as { name: string }).name, "Nova's room")
            assert.equal(native.member.requests().length, reads)
        }),
    )
})

test("a member owns one room at a time and a restart recovers ownership from the backend", async () => {
    await run({ generators: [generator()], rooms: [room("7001")] }, (bot, native, memory) =>
        Effect.gen(function* () {
            yield* snapshot(bot, [voice(bot, strangerId, "7001", "c0")])
            // The recorded owner rejoins the generator and is moved back into the room loaded at startup
            yield* bot.emit("VOICE_STATE_UPDATE", voice(bot, ownerId, generatorId, "c1"))
            assert.deepEqual((yield* settledMove(native)).body, { channel_id: "7001", connection_id: "c1" })
            // The answer to the move comes back before anything else happens
            yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 10)))
            yield* bot.emit("VOICE_STATE_UPDATE", voice(bot, ownerId, "7001", "c2"))
            yield* TestClock.adjust("10 seconds")
            yield* bot.emit("VOICE_STATE_UPDATE", voice(bot, ownerId, null, "c2"))
            yield* bot.emit("VOICE_STATE_UPDATE", voice(bot, ownerId, generatorId, "c3"))
            yield* bot.idle()
            assert.deepEqual((yield* settledMove(native)).body, {
                channel_id: "7001",
                connection_id: "c3",
            })
            yield* bot.idle()
            assert.equal(native.create.requests().length, 0)
            assert.equal(memory.calls.filter((call) => call.method === "rooms").length, 0)
            // Ownership survives the restart for owner controls as well
            yield* say(bot, ownerId, "!voice rename Study hall")
            yield* bot.idle()
            assert.deepEqual(
                native.edit.requests().map((request) => [segment(request.path, 2), request.body]),
                [["7001", { name: "Study hall" }]],
            )
            assert.deepEqual(replies(native), ["Room renamed to Study hall"])
        }),
    )
})

test("a member is moved once their app had time to connect, and is left alone when they went elsewhere", async () => {
    await run({ generators: [generator()], rooms: [room("7001")] }, (bot, native) =>
        Effect.gen(function* () {
            yield* snapshot(bot)
            const join = (connectionId: string, channelId: string | null = generatorId) =>
                bot
                    .emit("VOICE_STATE_UPDATE", voice(bot, ownerId, channelId, connectionId))
                    .pipe(Effect.andThen(bot.idle()))
            const moves = () => native.move.requests().length
            // Fluxer's app ignores a move that comes while it still connects
            yield* join("c1")
            yield* TestClock.adjust(settleMs - 1)
            yield* bot.idle()
            assert.equal(moves(), 0)
            assert.deepEqual((yield* settledMove(native, 1)).body, { channel_id: "7001", connection_id: "c1" })
            // Whoever picked another channel meanwhile stays there
            yield* join("c1", "7001")
            yield* join("c1")
            yield* join("c1", categoryId)
            yield* TestClock.adjust("1 minute")
            yield* bot.idle()
            assert.equal(moves(), 1)
        }),
    )
})

test("an empty room is deleted only after the full grace period and its record is cleared", async () => {
    await run({ generators: [generator()], rooms: [room("7001")] }, (bot, native, memory) =>
        Effect.gen(function* () {
            yield* snapshot(bot)
            yield* TestClock.adjust("44999 millis")
            yield* bot.idle()
            assert.deepEqual(deletes(native), [])
            yield* TestClock.adjust("1 millis")
            assert.equal(segment((yield* native.remove.next()).path, 2), "7001")
            yield* bot.idle()
            assert.equal(memory.rooms.has("7001"), false)
            assert.deepEqual(
                memory.calls.filter((call) => call.method === "rooms").map((call) => call.operation),
                [{ type: "forget", channelId: "7001" }],
            )
            // Generators are never deleted automatically
            assert.deepEqual(deletes(native), ["7001"])
        }),
    )
})

test("an empty room whose read or deletion failed is tried again, each time after a longer wait", async () => {
    await run({ generators: [generator()], rooms: [room("7001")] }, (bot, native, memory) =>
        Effect.gen(function* () {
            yield* snapshot(bot)
            const after = (wait: string) => TestClock.adjust(wait as "1 seconds").pipe(Effect.andThen(bot.idle()))
            const failing = { status: 403, body: { code: "MISSING_PERMISSIONS", message: "Missing Permissions" } }
            const reads = bot.rest.respond("GET /channels/7001", failing)
            yield* after("45 seconds")
            assert.equal(reads.requests().length, 1)
            // The read works again, and now the deletion is refused
            bot.rest.respond("GET /channels/7001", { body: bot.fixtures.channel({ id: "7001", type: 2 }) })
            const refused = bot.rest.respond("DELETE /channels/7001", failing)
            yield* after("89 seconds")
            assert.equal(refused.requests().length, 0)
            yield* after("1 seconds")
            assert.equal(refused.requests().length, 1)
            assert.equal(memory.rooms.has("7001"), true)
            const removed = bot.rest.respond("DELETE /channels/7001", { status: 204 })
            yield* after("179 seconds")
            assert.equal(removed.requests().length, 0)
            yield* after("1 seconds")
            assert.equal(removed.requests().length, 1)
            assert.equal(memory.rooms.has("7001"), false)
        }),
    )
})

test("a member who joins a full generator again and again reads why once in five minutes", async () => {
    const rooms = Array.from({ length: 50 }, (_, index) => room(String(7100 + index), String(8100 + index)))
    await run({ generators: [generator()], rooms }, (bot, native) =>
        Effect.gen(function* () {
            // Someone sits in every room, so none is free
            yield* snapshot(
                bot,
                rooms.map((value, index) => voice(bot, value.ownerId, value.channelId, `r${index}`)),
            )
            const join = Effect.gen(function* () {
                yield* bot.emit("VOICE_STATE_UPDATE", voice(bot, strangerId, generatorId, "c1"))
                yield* bot.idle()
                yield* bot.emit("VOICE_STATE_UPDATE", voice(bot, strangerId, null, "c1"))
                yield* bot.idle()
            })
            for (let index = 0; index < 4; index++) yield* join
            assert.equal(replies(native).length, 1)
            yield* TestClock.adjust("5 minutes")
            yield* join
            assert.equal(replies(native).length, 2)
        }),
    )
})

test("a room command says that the rooms cannot be read while the backend is away, and names one member as one", async () => {
    await run({ generators: [generator({ userLimit: 1 })], rooms: [room("7001")] }, (bot, native, memory) =>
        Effect.gen(function* () {
            const query = memory.store.query
            memory.store.query = () => Effect.fail(new VoiceStoreError({ operation: "query", status: null }))
            yield* say(bot, ownerId, "!voice lock")
            yield* bot.idle()
            assert.match(replies(native).at(-1)!, /cannot read the voice rooms/)
            memory.store.query = query
            yield* TestClock.adjust("1 minute")
            yield* say(bot, ownerId, "!voice limit 1")
            yield* bot.idle()
            assert.equal(replies(native).at(-1), "Room limit set to 1 member")
        }),
    )
})

test("a member who joins during the grace period keeps the room", async () => {
    await run({ generators: [generator()], rooms: [room("7001")] }, (bot, native) =>
        Effect.gen(function* () {
            yield* snapshot(bot)
            yield* TestClock.adjust("30 seconds")
            yield* bot.emit("VOICE_STATE_UPDATE", voice(bot, strangerId, "7001", "c1"))
            yield* bot.idle()
            yield* TestClock.adjust("5 minutes")
            yield* bot.idle()
            assert.deepEqual(deletes(native), [])
            // Leaving starts a fresh grace period
            yield* bot.emit("VOICE_STATE_UPDATE", voice(bot, strangerId, null, "c1"))
            yield* bot.idle()
            yield* TestClock.adjust("45 seconds")
            assert.equal(segment((yield* native.remove.next()).path, 2), "7001")
        }),
    )
})

test("the final recheck cancels a delete when someone joined while the room was being read", async () => {
    await run({ generators: [generator()], rooms: [room("7001")] }, (bot, native) =>
        Effect.gen(function* () {
            let release!: () => void
            const gate = new Promise<void>((resolve) => {
                release = resolve
            })
            const read = bot.rest.respond("GET /channels/7001", async () => {
                await gate
                return { body: bot.fixtures.channel({ id: "7001", type: 2 }) }
            })
            yield* snapshot(bot)
            yield* TestClock.adjust("45 seconds")
            yield* read.next()
            yield* bot.emit("VOICE_STATE_UPDATE", voice(bot, strangerId, "7001", "c1"))
            // Voice events run in order, so the next event's member read proves the join was tracked before the read completes
            yield* bot.emit("VOICE_STATE_UPDATE", voice(bot, adminId, generatorId, "c2"))
            yield* native.member.next()
            release()
            yield* bot.idle()
            assert.deepEqual(
                deletes(native).filter((id) => id === "7001"),
                [],
            )
        }),
    )
})

test("after a resume the empty room is still deleted without a new voice list", async () => {
    await run({ generators: [generator()], rooms: [room("7001")] }, (bot, native) =>
        Effect.gen(function* () {
            yield* snapshot(bot)
            yield* bot.disconnect()
            yield* TestClock.adjust("2 minutes")
            yield* bot.idle()
            assert.equal(bot.counters().reconnects, 1)
            assert.equal(bot.client.shards[0]?.sessionEpoch, 1)
            // The deletion is queued by now, so a regression that stops it fails the wait instead of hanging the test
            assert.equal(segment((yield* native.remove.next({ timeoutMs: 5000 })).path, 2), "7001")
        }),
    )
})

const voiceModels = createModelFixtures()

/** The runtime beside a fake client, to drive what the test gateway cannot: a shard that stays down and a new session */
function withFakeClient(
    body: (
        runtime: ReturnType<typeof createVoiceRuntime>,
        shards: { shardId: number; state: string; sessionEpoch: number }[],
        deleted: string[],
    ) => Effect.Effect<void, unknown, never>,
    read: () => Effect.Effect<unknown> = () => Effect.void,
) {
    const shards = [
            { shardId: 0, state: "Connected", sessionEpoch: 1 },
            { shardId: 1, state: "Connected", sessionEpoch: 1 },
        ],
        deleted: string[] = []
    const channel = voiceModels.channel({
        id: "7001",
        guildId: "1300000000000000001",
        type: ChannelType.Voice,
    })
    const client = {
        shards,
        shardIdForGuild: () => 0,
        voice: {
            getRegions: () => Effect.succeed([]),
            isGuildSynced: () => Effect.succeed(false),
            getGuildStates: () => Effect.succeed([]),
        },
        channels: {
            fetch: () => Effect.as(read(), channel),
            delete: (id: string) => Effect.sync(() => void deleted.push(id)),
        },
    } as unknown as Client
    const runtime = createVoiceRuntime(memoryStore({ rooms: [room("7001")] }).store, "1300000000000000001")
    const snapshot = { guildId: "1300000000000000001", voiceStates: [] } as unknown as VoiceStateSnapshot
    return Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* runtime.start(client)
                yield* runtime.snapshot(snapshot, 1, 1)
                yield* body(runtime, shards, deleted)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
}

test("a deletion that falls due while the server's shard is down waits for the connection and then runs", async () => {
    await withFakeClient((_, shards, deleted) =>
        Effect.gen(function* () {
            shards[0]!.state = "Recovering"
            yield* TestClock.adjust("45 seconds")
            yield* TestClock.adjust("2 minutes")
            assert.deepEqual(deleted, [])
            shards[0]!.state = "Connected"
            yield* TestClock.adjust("5 seconds")
            assert.deepEqual(deleted, ["7001"])
        }),
    )
})

for (const joined of [false, true])
    test(`a shard that goes down while the room is read blocks the deletion and ${joined ? "a join seen after the resume keeps the room" : "the room goes once it is back"}`, async () => {
        const entered = Deferred.makeUnsafe<void>(),
            release = Deferred.makeUnsafe<void>()
        let reads = 0
        await withFakeClient(
            (runtime, shards, deleted) =>
                Effect.gen(function* () {
                    yield* TestClock.adjust("45 seconds")
                    yield* Deferred.await(entered)
                    shards[0]!.state = "Recovering"
                    yield* Deferred.succeed(release, undefined)
                    yield* TestClock.adjust("2 minutes")
                    assert.deepEqual(deleted, [])
                    if (joined)
                        yield* runtime.voiceState(
                            voiceModels.voiceState({
                                guildId: "1300000000000000001",
                                userId: ownerId,
                                channelId: "7001",
                                connectionId: "c1",
                            }),
                            3,
                        )
                    shards[0]!.state = "Connected"
                    yield* TestClock.adjust("5 seconds")
                    assert.deepEqual(deleted, joined ? [] : ["7001"])
                }),
            () =>
                ++reads > 1
                    ? Effect.void
                    : Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
        )
    })

test("a new session of the server's shard pauses deletion until its voice list returns", async () => {
    await withFakeClient((runtime, shards, deleted) =>
        Effect.gen(function* () {
            shards[0]!.sessionEpoch = 2
            yield* TestClock.adjust("5 minutes")
            assert.deepEqual(deleted, [])
            yield* runtime.snapshot(
                { guildId: "1300000000000000001", voiceStates: [] } as unknown as VoiceStateSnapshot,
                2,
                2,
            )
            yield* TestClock.adjust("45 seconds")
            assert.deepEqual(deleted, ["7001"])
        }),
    )
})

test("a voice change received before the applied snapshot is ignored, and a leave received after an older snapshot stays", async () => {
    const state = (connectionId: string, channelId: string | null) =>
        voiceModels.voiceState({ guildId: "1300000000000000001", userId: ownerId, channelId, connectionId })
    await withFakeClient((runtime, _, deleted) =>
        Effect.gen(function* () {
            // The leave was received after this snapshot, which still lists the connection in the room
            yield* runtime.voiceState(state("c2", null), 7)
            yield* runtime.snapshot(
                {
                    guildId: "1300000000000000001",
                    voiceStates: [state("c2", "7001")],
                } as unknown as VoiceStateSnapshot,
                1,
                6,
            )
            // The join was received before that snapshot, so the snapshot's list already accounts for it
            yield* runtime.voiceState(state("c1", "7001"), 5)
            yield* TestClock.adjust("45 seconds")
            assert.deepEqual(deleted, ["7001"])
        }),
    )
})

test("a leave forgotten past the limit rejects an older snapshot instead of bringing its connection back", async () => {
    const state = (connectionId: string, channelId: string | null) =>
        voiceModels.voiceState({ guildId: "1300000000000000001", userId: ownerId, channelId, connectionId })
    await withFakeClient((runtime, _, deleted) =>
        Effect.gen(function* () {
            const lists = (connectionId: string) =>
                ({
                    guildId: "1300000000000000001",
                    voiceStates: [state(connectionId, "7001")],
                }) as unknown as VoiceStateSnapshot
            yield* runtime.snapshot(lists("c0"), 1, 2)
            // The connection leaves, and a thousand more leaves push its record out while an older snapshot still waits
            yield* runtime.voiceState(state("c0", null), 4)
            for (let leave = 1; leave <= 1000; leave++) yield* runtime.voiceState(state(`x${leave}`, null), 4 + leave)
            yield* runtime.snapshot(lists("c0"), 1, 3)
            yield* TestClock.adjust("45 seconds")
            assert.deepEqual(deleted, ["7001"])
        }),
    )
})

test("voice runtime hydrates SDK-synced guild voice states on start, uses cachedPrevious on leave and aborts deletion if sync drops", async () => {
    const guildId = "1300000000000000001"
    const shards = [{ shardId: 0, state: "Connected", sessionEpoch: 1 }]
    const deleted: string[] = []
    let guildSynced = true
    const occupant: GuildVoiceState = voiceModels.voiceState({
        guildId,
        userId: ownerId,
        channelId: "7001",
        connectionId: "sdk-c1",
    })
    const entered = Deferred.makeUnsafe<void>()
    const release = Deferred.makeUnsafe<void>()
    let reads = 0
    const channel = voiceModels.channel({ id: "7001", guildId, type: ChannelType.Voice })
    const client = {
        shards,
        shardIdForGuild: () => 0,
        voice: {
            getRegions: () => Effect.succeed([]),
            isGuildSynced: () => Effect.sync(() => guildSynced),
            getGuildStates: () => Effect.succeed([occupant]),
        },
        channels: {
            fetch: () =>
                ++reads === 1
                    ? Deferred.succeed(entered, undefined).pipe(
                          Effect.andThen(Deferred.await(release)),
                          Effect.as(channel),
                      )
                    : Effect.succeed(channel),
            delete: (id: string) => Effect.sync(() => void deleted.push(id)),
        },
    } as unknown as Client

    const runtime = createVoiceRuntime(memoryStore({ rooms: [room("7001")] }).store, guildId)
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                // Already synced via SDK cache before start: hydrates occupant without a separate snapshot event
                yield* runtime.start(client)
                yield* runtime.ready
                yield* TestClock.adjust("2 minutes")
                assert.deepEqual(deleted, [])

                // Participant leaves; deletion read starts, then SDK sync drops mid-read so deletion aborts
                yield* runtime.voiceState(
                    voiceModels.voiceState({ guildId, userId: ownerId, channelId: null, connectionId: "sdk-c1" }),
                    2,
                )
                yield* TestClock.adjust("45 seconds")
                yield* Deferred.await(entered)
                guildSynced = false
                yield* Deferred.succeed(release, undefined)
                yield* TestClock.adjust("2 minutes")
                assert.deepEqual(deleted, [])

                // Re-synced via snapshot, then a leave whose previous channel comes only from SDK PreviousSnapshots schedules deletion
                guildSynced = true
                yield* runtime.snapshot({ guildId, voiceStates: [] } as unknown as VoiceStateSnapshot, 1, 3)
                yield* runtime.voiceState(
                    voiceModels.voiceState({ guildId, userId: ownerId, channelId: null, connectionId: "cached-c2" }),
                    4,
                    voiceModels.voiceState({ guildId, userId: ownerId, channelId: "7001", connectionId: "cached-c2" }),
                )
                yield* TestClock.adjust("45 seconds")
                assert.deepEqual(deleted, ["7001"])
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test(
    "held voice snapshots of many starting servers are not dropped for the size of their GUILD_CREATE frames",
    { timeout: 120000 },
    async () => {
        const servers = Array.from({ length: 60 }, (_, index) => String(1300000000000000010n + BigInt(index)))
        const target = servers.at(-1)!
        const starting = gate()
        await receiptWorld(
            servers,
            target,
            ({ path }) => (path === "/sticky/list" ? starting.opened : undefined),
            ({ bot, remove, finished }) =>
                Effect.gen(function* () {
                    // About 6 MB of frames wait for their servers to start, more than the SDK's default 4 MiB queue limit. The frames
                    // arrive one at a time, as from the gateway, so each server's guildCreate handler finishes before the next frame
                    for (const id of servers) {
                        const created = finished("guildCreate")
                        yield* bot.emit("GUILD_CREATE", {
                            ...bot.fixtures.guildCreate({ guild: { id }, channels: [], voice_states: [] }),
                            padding: "x".repeat(100000),
                        })
                        yield* Effect.promise(() => created)
                    }
                    assert.equal(bot.counters().eventsDropped.overflow, 0)
                    starting.open()
                    yield* bot.idle({ timeoutMs: 60000 })
                    yield* TestClock.adjust("5 minutes")
                    yield* bot.idle({ timeoutMs: 60000 })
                    assert.equal(bot.counters().eventsDropped.overflow, 0)
                    assert.equal(remove.requests().length, 1)
                }),
        )
    },
)

test(
    "a server whose GUILD_CREATE frame is over 4 MiB keeps its guild and voice snapshot events",
    { timeout: 120000 },
    async () => {
        const target = "1300000000000000001"
        const starting = gate()
        await receiptWorld(
            [target],
            target,
            ({ path }) => (path === "/sticky/list" ? starting.opened : undefined),
            ({ bot, remove, finished }) =>
                Effect.gen(function* () {
                    const created = finished("guildCreate")
                    // The SDK counts each event of a frame at the whole frame, so each is bigger than its default queue limit
                    yield* bot.emit("GUILD_CREATE", {
                        ...bot.fixtures.guildCreate({ guild: { id: target }, channels: [], voice_states: [] }),
                        padding: "x".repeat(5000000),
                    })
                    assert.equal(bot.counters().eventsDropped.overflow, 0)
                    yield* Effect.promise(() => created)
                    starting.open()
                    yield* bot.idle({ timeoutMs: 60000 })
                    yield* TestClock.adjust("5 minutes")
                    yield* bot.idle({ timeoutMs: 60000 })
                    assert.equal(remove.requests().length, 1)
                }),
        )
    },
)

const refusal = () => Response.json({ error: "Backend unavailable" }, { status: 503 })

test(
    "a server joined while the registration queue is busy keeps its first voice snapshot, held until the server starts",
    { timeout: 60000 },
    async () => {
        const target = "1300000000000000001",
            other = "1300000000000000010"
        const otherJoining = gate(),
            otherJoin = gate()
        await receiptWorld(
            [],
            target,
            async ({ path, body }) => {
                if (path === "/service/installations/join" && (body as { serverId: string }).serverId === other) {
                    otherJoining.open()
                    await otherJoin.opened
                }
            },
            ({ bot, remove, create }) =>
                Effect.gen(function* () {
                    // Another server's registration holds the registry queue, and the target joins behind it
                    yield* create(other)
                    yield* Effect.promise(() => otherJoining.opened)
                    yield* create(target)
                    otherJoin.open()
                    yield* bot.idle({ timeoutMs: 30000 })
                    yield* TestClock.adjust("5 minutes")
                    yield* bot.idle({ timeoutMs: 30000 })
                    assert.equal(remove.requests().length, 1)
                }),
        )
    },
)

test(
    "a join that ends without a served runtime releases its held events, which are ignored",
    { timeout: 60000 },
    async () => {
        const target = "1300000000000000001",
            started = "1300000000000000010",
            other = "1300000000000000020"
        const otherJoining = gate(),
            otherJoin = gate(),
            queried = gate(),
            query = gate()
        await receiptWorld(
            [started],
            target,
            async ({ path, serverId, body }) => {
                if (path === "/voice/query" && serverId === started) {
                    queried.open()
                    await query.opened
                }
                if (path === "/service/installations/join") {
                    const joined = (body as { serverId: string }).serverId
                    if (joined === other) {
                        otherJoining.open()
                        await otherJoin.opened
                    }
                    if (joined === target) return refusal()
                }
            },
            ({ bot, remove, completed, create }) =>
                Effect.gen(function* () {
                    // Another registration holds the queue, so the target's refused join has not started and only its
                    // mark holds the snapshot
                    yield* create(other)
                    yield* Effect.promise(() => otherJoining.opened)
                    yield* create(target)
                    // The started server's snapshot, which arrived later, is being handled but cannot finish yet
                    yield* create(started)
                    yield* Effect.promise(() => queried.opened)
                    assert.equal(completed("voiceStateSnapshot"), 0)
                    query.open()
                    otherJoin.open()
                    // The refused registration releases the target's snapshot, and the router ignores a server that is
                    // not served
                    yield* bot.idle({ timeoutMs: 30000 })
                    assert.equal(completed("voiceStateSnapshot"), 3)
                    yield* TestClock.adjust("5 minutes")
                    assert.equal(remove.requests().length, 0)
                    assert.equal(bot.failures().length, 0)
                }),
        )
    },
)

test(
    "a join received again for a started server holds nothing, even while the registry queue is busy",
    { timeout: 60000 },
    async () => {
        const started = "1300000000000000010",
            other = "1300000000000000020"
        const otherJoining = gate(),
            otherJoin = gate()
        await receiptWorld(
            [started],
            started,
            async ({ path, body }) => {
                if (path === "/service/installations/join" && (body as { serverId: string }).serverId === other) {
                    otherJoining.open()
                    await otherJoin.opened
                }
            },
            ({ finished, create }) =>
                Effect.gen(function* () {
                    yield* create(other)
                    yield* Effect.promise(() => otherJoining.opened)
                    // The started server's guildCreate waits for the queue, but its snapshot is handled now. The other
                    // server's is held
                    const handled = finished("voiceStateSnapshot")
                    yield* create(started)
                    yield* Effect.promise(() => handled)
                    otherJoin.open()
                }),
        )
    },
)

test(
    "a join that the SDK drops from a full queue is still applied, and holds its server's events until it is",
    { timeout: 120000 },
    async () => {
        const other = "1300000000000000010"
        const otherJoining = gate(),
            otherJoin = gate(),
            handlersHeld = gate()
        // Beyond the 8 running handlers and the 2,000 queued ones, the SDK drops the oldest waiting joins
        const servers = Array.from({ length: 2100 }, (_, index) => String(1300000000000010000n + BigInt(index)))
        const joined = new Set<string>()
        await receiptWorld(
            [],
            other,
            async ({ path, body }) => {
                if (path !== "/service/installations/join") return
                const id = (body as { serverId: string }).serverId
                if (id === other) {
                    otherJoining.open()
                    await otherJoin.opened
                    return
                }
                // The other servers' registrations are refused, which ends their joins without starting a runtime
                joined.add(id)
                return refusal()
            },
            ({ bot, options, create }) =>
                Effect.gen(function* () {
                    // The registry queue stays busy with another join, so every later join waits for it
                    yield* create(other)
                    yield* Effect.promise(() => otherJoining.opened)
                    for (const id of servers) yield* create(id)
                    assert.equal(bot.counters().eventsDroppedByEvent.guildCreate! > 0, true)
                    const ready = (
                        options.events.voiceStateUpdate as unknown as {
                            partitionReady: (key: string) => Effect.Effect<void>
                        }
                    ).partitionReady
                    const held = yield* ready(servers.at(-1)!).pipe(Effect.forkChild({ startImmediately: true }))
                    assert.equal(held.pollUnsafe(), undefined)
                    otherJoin.open()
                    yield* Fiber.join(held)
                    // A counted join is decided only after its backend call, so once no server holds its events, every
                    // join has reached the backend, the dropped ones too. One that was never started is not held
                    yield* Effect.forEach(servers, (id) => ready(id), { discard: true })
                    assert.equal(joined.size, servers.length)
                    handlersHeld.open()
                }),
            (options) => {
                const events = options.events as unknown as Record<
                    string,
                    { handler: (context: never) => Effect.Effect<unknown, unknown> }
                >
                const join = events.guildCreate!.handler
                // The joining servers' handlers stay busy, so the SDK's queue fills. The other server's handler runs
                events.guildCreate!.handler = (context) =>
                    ((context as { event: { id: string } }).event.id === other
                        ? join(context)
                        : Effect.promise(() => handlersHeld.opened).pipe(Effect.andThen(join(context)))) as never
            },
        )
    },
)

test(
    "a server joined again while the SDK kept its key ready from before its removal still gets its first snapshot",
    { timeout: 60000 },
    async () => {
        const target = "1300000000000000001",
            other = "1300000000000000010"
        const queried = gate(),
            query = gate(),
            otherJoining = gate(),
            otherJoin = gate(),
            secondStarted = gate()
        let first = true,
            starts = 0
        await receiptWorld(
            [target],
            target,
            async ({ path, serverId, body }) => {
                if (path === "/voice/query" && serverId === target && first) {
                    first = false
                    queried.open()
                    await query.opened
                }
                if (path === "/service/installations/join" && (body as { serverId: string }).serverId === other) {
                    otherJoining.open()
                    await otherJoin.opened
                }
            },
            ({ bot, remove, finished, completed, create }) =>
                Effect.gen(function* () {
                    // The registered server's snapshot runs, so the SDK keeps its key ready, while the server is
                    // removed and announced again
                    yield* create(target)
                    yield* Effect.promise(() => queried.opened)
                    const left = finished("guildDelete")
                    yield* bot.emit("GUILD_DELETE", { id: target })
                    yield* Effect.promise(() => left)
                    yield* create(other)
                    yield* Effect.promise(() => otherJoining.opened)
                    yield* create(target)
                    query.open()
                    // The new snapshot has passed the SDK's readiness and waits in the router for the join, which is
                    // still blocked
                    yield* Effect.promise(() => secondStarted.opened)
                    assert.equal(completed("voiceStateSnapshot"), 1)
                    otherJoin.open()
                    yield* bot.idle({ timeoutMs: 30000 })
                    yield* TestClock.adjust("5 minutes")
                    yield* bot.idle({ timeoutMs: 30000 })
                    assert.equal(remove.requests().length, 1)
                }),
            (options) => {
                const events = options.events as unknown as Record<
                    string,
                    { handler: (context: never) => Effect.Effect<unknown, unknown> }
                >
                const original = events.voiceStateSnapshot!.handler
                events.voiceStateSnapshot!.handler = (context) =>
                    Effect.sync(() => {
                        if (++starts === 2) secondStarted.open()
                    }).pipe(Effect.andThen(original(context)))
            },
        )
    },
)

test(
    "a server announced again during a failing registration keeps the retry's first snapshot",
    { timeout: 60000 },
    async () => {
        const target = "1300000000000000001",
            other = "1300000000000000010"
        const firstJoining = gate(),
            firstJoin = gate(),
            otherJoining = gate(),
            otherJoin = gate()
        let attempts = 0
        await receiptWorld(
            [],
            target,
            async ({ path, body }) => {
                if (path !== "/service/installations/join") return
                const joined = (body as { serverId: string }).serverId
                if (joined === target && ++attempts === 1) {
                    firstJoining.open()
                    await firstJoin.opened
                    return refusal()
                }
                if (joined === other) {
                    otherJoining.open()
                    await otherJoin.opened
                }
            },
            ({ bot, remove, completed, create, finished, options }) =>
                Effect.gen(function* () {
                    // The first registration is pending when another server and then the same server are announced
                    yield* create(target)
                    yield* Effect.promise(() => firstJoining.opened)
                    yield* create(other)
                    yield* create(target)
                    // The first registration fails and the other server's holds the queue, so the retry has not
                    // registered the server yet
                    const firstFinished = finished("guildCreate")
                    firstJoin.open()
                    yield* Effect.promise(() => firstFinished)
                    yield* Effect.promise(() => otherJoining.opened)
                    // The first handler has settled its join. A fresh readiness call must still wait for the admitted
                    // retry
                    const held = yield* (
                        options.events.voiceStateSnapshot as unknown as {
                            partitionReady: (key: string) => Effect.Effect<void>
                        }
                    )
                        .partitionReady(target)
                        .pipe(Effect.forkChild({ startImmediately: true }))
                    assert.equal(held.pollUnsafe(), undefined)
                    assert.equal(attempts, 1)
                    assert.equal(completed("voiceStateSnapshot"), 0)
                    otherJoin.open()
                    yield* bot.idle({ timeoutMs: 30000 })
                    assert.equal(attempts, 2)
                    yield* TestClock.adjust("5 minutes")
                    assert.equal(remove.requests().length, 1)
                    assert.equal(bot.failures().length, 0)
                }),
        )
    },
)

test(
    "unavailable notices of servers still joining wait without a handler slot, and a running server's is delivered",
    { timeout: 60000 },
    async () => {
        const running = "1300000000000000010",
            other = "1300000000000000020"
        const otherJoining = gate(),
            otherJoin = gate()
        const joining = Array.from({ length: 8 }, (_, index) => String(1300000000000000100n + BigInt(index)))
        await receiptWorld(
            [running],
            running,
            async ({ path, body }) => {
                if (path === "/service/installations/join" && (body as { serverId: string }).serverId === other) {
                    otherJoining.open()
                    await otherJoin.opened
                }
            },
            ({ bot, completed, finished, options, create }) =>
                Effect.gen(function* () {
                    // A registration holds the queue, so eight announced servers have a pending join and no runtime
                    yield* create(other)
                    yield* Effect.promise(() => otherJoining.opened)
                    for (const id of joining) yield* create(id)
                    for (const id of joining) yield* bot.emit("GUILD_DELETE", { id, unavailable: true })
                    // The running server's notice is delivered, and the eight others are still held in the SDK's queue
                    const delivered = finished("guildDelete")
                    yield* bot.emit("GUILD_DELETE", { id: running, unavailable: true })
                    yield* Effect.promise(() => delivered)
                    assert.equal(completed("guildDelete"), 1)
                    const hook = (
                        options.events.guildDelete as unknown as {
                            partitionReady: (key: string) => Effect.Effect<void>
                        }
                    ).partitionReady
                    for (const id of joining) {
                        const held = yield* hook(id).pipe(Effect.forkChild({ startImmediately: true }))
                        assert.equal(held.pollUnsafe(), undefined)
                    }
                    // Once the registration ends they are delivered
                    otherJoin.open()
                    while (completed("guildDelete") < 9) {
                        const next = finished("guildDelete")
                        yield* Effect.promise(() => next)
                    }
                }),
        )
    },
)

test(
    "an outage notice for a server still joining reaches its runtime, so the older snapshot cannot sync it",
    { timeout: 60000 },
    async () => {
        const target = "1300000000000000001",
            other = "1300000000000000010"
        const otherJoining = gate(),
            otherJoin = gate()
        await receiptWorld(
            [],
            target,
            async ({ path, body }) => {
                if (path === "/service/installations/join" && (body as { serverId: string }).serverId === other) {
                    otherJoining.open()
                    await otherJoin.opened
                }
            },
            ({ bot, remove, options, create }) =>
                Effect.gen(function* () {
                    // The target joins behind a busy registration, and becomes unavailable before its join is decided
                    yield* create(other)
                    yield* Effect.promise(() => otherJoining.opened)
                    yield* create(target)
                    yield* bot.emit("GUILD_DELETE", { id: target, unavailable: true })
                    // The notice is held, not ignored: It reaches the runtime once the join is decided
                    const held = yield* (
                        options.events.guildDelete as unknown as {
                            partitionReady: (key: string) => Effect.Effect<void>
                        }
                    )
                        .partitionReady(target)
                        .pipe(Effect.forkChild({ startImmediately: true }))
                    assert.equal(held.pollUnsafe(), undefined)
                    otherJoin.open()
                    yield* bot.idle({ timeoutMs: 30000 })
                    yield* TestClock.adjust("5 minutes")
                    yield* bot.idle({ timeoutMs: 30000 })
                    assert.equal(remove.requests().length, 0)
                }),
        )
    },
)

test("the removal of a server whose join is still queued runs after that join", { timeout: 60000 }, async () => {
    const target = "1300000000000000001",
        blocker = "1300000000000000010"
    const blocking = gate(),
        release = gate(),
        left = gate()
    const calls: string[] = []
    await receiptWorld(
        [],
        target,
        async ({ path, body }) => {
            const id = (body as { serverId?: string } | undefined)?.serverId
            if ((path === "/service/installations/leave" || path === "/service/installations/join") && id === target)
                calls.push(path.split("/").at(-1)!)
            if (path === "/service/installations/leave" && id === target) left.open()
            if (path === "/service/installations/join" && id === blocker) {
                blocking.open()
                await release.opened
            }
        },
        ({ bot, create }) =>
            Effect.gen(function* () {
                yield* create(blocker)
                yield* Effect.promise(() => blocking.opened)
                yield* create(target)
                yield* bot.emit("GUILD_DELETE", { id: target })
                release.open()
                yield* Effect.promise(() => left.opened)
                assert.deepEqual(calls, ["join", "leave"])
                assert.equal(bot.failures().length, 0)
            }),
    )
})

test(
    "an outage notice of a server added again while its removal still runs reaches the new runtime",
    { timeout: 60000 },
    async () => {
        const target = "1300000000000000001",
            other = "1300000000000000010"
        const leaving = gate(),
            leave = gate(),
            noticeStarted = gate()
        let deleteStarts = 0
        await receiptWorld(
            [target],
            target,
            async ({ path, body }) => {
                const id = (body as { serverId?: string } | undefined)?.serverId
                if (path === "/service/installations/leave" && id === target) {
                    leaving.open()
                    await leave.opened
                }
                // The other server's registration holds the queue until the outage notice has started
                if (path === "/service/installations/join" && id === other) await noticeStarted.opened
            },
            ({ bot, remove, options, create }) =>
                Effect.gen(function* () {
                    yield* bot.idle({ timeoutMs: 30000 })
                    // The removal runs and its backend call is held, so the server's guildDelete key stays busy and
                    // ready
                    yield* bot.emit("GUILD_DELETE", { id: target })
                    yield* Effect.promise(() => leaving.opened)
                    // Another server joins first, so its registration takes the queue after the removal, and the server
                    // is added again
                    yield* create(other)
                    yield* create(target)
                    yield* bot.emit("GUILD_DELETE", { id: target, unavailable: true })
                    leave.open()
                    // Once the notice has started, the re-add is still counted: A fresh hook for its snapshot still
                    // waits
                    yield* Effect.promise(() => noticeStarted.opened)
                    const held = yield* (
                        options.events.voiceStateSnapshot as unknown as {
                            partitionReady: (key: string) => Effect.Effect<void>
                        }
                    )
                        .partitionReady(target)
                        .pipe(Effect.forkChild({ startImmediately: true }))
                    assert.equal(held.pollUnsafe(), undefined)
                    yield* bot.idle({ timeoutMs: 30000 })
                    yield* TestClock.adjust("5 minutes")
                    yield* bot.idle({ timeoutMs: 30000 })
                    assert.equal(remove.requests().length, 0)
                }),
            (options) => {
                const events = options.events as unknown as Record<
                    string,
                    { handler: (context: never) => Effect.Effect<unknown, unknown> }
                >
                const original = events.guildDelete!.handler
                events.guildDelete!.handler = (context) =>
                    Effect.sync(() => {
                        if (++deleteStarts === 2) noticeStarted.open()
                    }).pipe(Effect.andThen(original(context)))
            },
        )
    },
)

test(
    "an outage notice received after a failing registration's retry waits for both, and the retry stays unsynced",
    { timeout: 60000 },
    async () => {
        const target = "1300000000000000001",
            other = "1300000000000000010"
        const firstJoining = gate(),
            firstJoin = gate(),
            otherJoining = gate(),
            otherJoin = gate()
        let attempts = 0
        await receiptWorld(
            [target],
            target,
            async ({ path, body }) => {
                const id = (body as { serverId?: string } | undefined)?.serverId
                if (path === "/service/installations/join" && id === target && ++attempts === 1) {
                    firstJoining.open()
                    await firstJoin.opened
                    return refusal()
                }
                if (path === "/service/installations/join" && id === other) {
                    otherJoining.open()
                    await otherJoin.opened
                }
            },
            ({ bot, remove, options, create }) =>
                Effect.gen(function* () {
                    yield* bot.idle({ timeoutMs: 30000 })
                    // The removal retires the runtime, and another server's registration holds the queue while the
                    // server is added twice, the second time because the first registration may fail
                    yield* bot.emit("GUILD_DELETE", { id: target })
                    yield* create(other)
                    yield* Effect.promise(() => otherJoining.opened)
                    yield* create(target)
                    yield* create(target)
                    // The notice is received after both announcements
                    yield* bot.emit("GUILD_DELETE", { id: target, unavailable: true })
                    const held = yield* (
                        options.events.guildDelete as unknown as {
                            partitionReady: (key: string) => Effect.Effect<void>
                        }
                    )
                        .partitionReady(target)
                        .pipe(Effect.forkChild({ startImmediately: true }))
                    assert.equal(held.pollUnsafe(), undefined)
                    otherJoin.open()
                    yield* Effect.promise(() => firstJoining.opened)
                    // The first registration is still undecided, and the notice still waits for it
                    assert.equal(held.pollUnsafe(), undefined)
                    firstJoin.open()
                    yield* Fiber.join(held)
                    assert.equal(attempts, 2)
                    yield* bot.idle({ timeoutMs: 30000 })
                    yield* TestClock.adjust("5 minutes")
                    yield* bot.idle({ timeoutMs: 30000 })
                    assert.equal(remove.requests().length, 0)
                    // A snapshot received after the outage syncs the retry and cleanup resumes
                    yield* create(target)
                    yield* bot.idle({ timeoutMs: 30000 })
                    yield* TestClock.adjust("5 minutes")
                    assert.equal(remove.requests().length, 1)
                }),
        )
    },
)

test(
    "a second removal received after a rejoin waits for the rejoin, so the backend sees them in receipt order",
    { timeout: 60000 },
    async () => {
        const target = "1300000000000000001"
        const leaving = gate(),
            leave = gate(),
            done = gate()
        const calls: string[] = []
        let leaves = 0
        await receiptWorld(
            [target],
            target,
            async ({ path, body }) => {
                const id = (body as { serverId?: string } | undefined)?.serverId
                if (id !== target || !(path.endsWith("/join") || path.endsWith("/leave"))) return
                calls.push(path.split("/").at(-1)!)
                if (path.endsWith("/leave") && ++leaves === 1) {
                    leaving.open()
                    await leave.opened
                }
                if (calls.length === 3) done.open()
            },
            ({ bot, create }) =>
                Effect.gen(function* () {
                    yield* bot.idle({ timeoutMs: 30000 })
                    // The first removal is running and holds the registry queue when the server is added again and
                    // removed again
                    yield* bot.emit("GUILD_DELETE", { id: target })
                    yield* Effect.promise(() => leaving.opened)
                    yield* create(target)
                    yield* bot.emit("GUILD_DELETE", { id: target })
                    leave.open()
                    yield* Effect.promise(() => done.opened)
                    assert.deepEqual(calls, ["leave", "join", "leave"])
                }),
        )
    },
)

test("a notice received before a server's join does not wait for it, and one received after does", async () => {
    const target = "1300000000000000001"
    const client = fakeClient(async ({ path, body }) => {
        if (path === "/service/scope") return { mode: "multi" }
        if (path === "/service/installations/list") return { serverIds: [], nextCursor: null }
        if (path === "/service/installations/join") return refusal()
        if (path === "/service/installations/leave")
            return { serverId: (body as { serverId: string }).serverId, active: false }
        return Response.json({ error: "Backend unavailable" }, { status: 503 })
    }, quietSignal)
    const options = createBotOptions({
        token,
        scope: parseServerScope({ NEONFLUX_SERVER_MODE: "multi" }),
        backend: { url: "https://synthetic.invalid", secret: Redacted.make("synthetic-secret"), client },
    })
    const events = options.events as unknown as Record<
        string,
        { partition: (event: object) => string; handler: (context: never) => Effect.Effect<unknown, unknown> }
    >
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(options)
                bot.rest.respond("GET /users/@me/guilds", () => ({ body: [] }))
                yield* bot.ready()
                // An outage of another server is received first, so the receipts below start above zero
                yield* bot.emit("GUILD_DELETE", { id: "1300000000000000099", unavailable: true })
                yield* bot.idle({ timeoutMs: 30000 })
                assert.equal(bot.client.lastReceipt > 0, true)
                const outage = (event: object, receipt: number) =>
                    events
                        .guildDelete!.handler({ event, client: bot.client, context: { receipt } } as never)
                        .pipe(Effect.forkChild({ startImmediately: true }))
                // The notice is received first, then the join, then another notice. The join's partition function
                // records the client's last receipt as its own, as when the SDK has just numbered it, so the notices
                // are numbered half a step before and after it
                const before = { id: target, unavailable: true },
                    after = { id: target, unavailable: true }
                const joined = bot.client.lastReceipt
                events.guildCreate!.partition({ id: target })
                const older = yield* outage(before, joined - 0.5)
                assert.notEqual(older.pollUnsafe(), undefined)
                const newer = yield* outage(after, joined + 0.5)
                assert.equal(newer.pollUnsafe(), undefined)
                yield* Fiber.join(newer)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test(
    "an event without a server ID in a joining server's channel waits for the join and is then delivered",
    { timeout: 60000 },
    async () => {
        const target = "1300000000000000001",
            other = "1300000000000000010"
        const otherJoining = gate(),
            otherJoin = gate()
        let admits = 0
        await receiptWorld(
            [],
            target,
            async ({ path, body, serverId }) => {
                if (path === "/metadata-logs/admit" && serverId === target) admits++
                if (path === "/service/installations/join" && (body as { serverId: string }).serverId === other) {
                    otherJoining.open()
                    await otherJoin.opened
                }
            },
            ({ bot, options, create }) =>
                Effect.gen(function* () {
                    // Another registration holds the queue, and the target's join waits behind it
                    yield* create(other)
                    yield* Effect.promise(() => otherJoining.opened)
                    yield* create(target)
                    // A deletion received after the join names only its channel, which a synchronous channel read
                    // places in the target
                    const events = options.events as unknown as Record<
                        string,
                        {
                            partition: (event: object) => string
                            handler: (context: never) => Effect.Effect<unknown, unknown>
                        }
                    >
                    const event = { id: "9002", channelId: "7001" }
                    const context = { receipt: bot.client.lastReceipt + 0.5 }
                    const client = Object.create(bot.client, {
                        rest: {
                            value: {
                                request: () =>
                                    Effect.succeed({ status: 200, body: { id: "7001", guild_id: target, type: 0 } }),
                            },
                        },
                    })
                    const waiting = yield* events
                        .messageDelete!.handler({ event, client, context } as never)
                        .pipe(Effect.forkChild({ startImmediately: true }))
                    assert.equal(waiting.pollUnsafe(), undefined)
                    assert.equal(admits, 0)
                    otherJoin.open()
                    yield* bot.idle({ timeoutMs: 30000 })
                    assert.equal(Exit.isSuccess(yield* Fiber.await(waiting)), true)
                    // The deletion reached the target's runtime, which asks the backend whether to log it
                    assert.equal(admits > 0, true)
                    assert.equal(bot.failures().length, 0)
                }),
        )
    },
)

test(
    "a server whose startup registration failed keeps its first snapshot for the retry that a later join makes",
    { timeout: 60000 },
    async () => {
        const target = "1300000000000000001",
            other = "1300000000000000010"
        const firstJoining = gate(),
            firstJoin = gate(),
            otherJoining = gate(),
            otherJoin = gate()
        let attempts = 0
        await receiptWorld(
            [],
            target,
            async ({ path, body }) => {
                if (path !== "/service/installations/join") return
                const joined = (body as { serverId: string }).serverId
                if (joined === target && ++attempts === 1) {
                    firstJoining.open()
                    await firstJoin.opened
                    return refusal()
                }
                if (joined === other) {
                    otherJoining.open()
                    await otherJoin.opened
                }
            },
            ({ bot, remove, completed, options, create }) =>
                Effect.gen(function* () {
                    // The server was added while the bot was offline, so startup registers it and that registration is
                    // pending
                    yield* Effect.promise(() => firstJoining.opened)
                    yield* create(other)
                    // The startup announcement of the server arrives while its registration is pending
                    yield* create(target)
                    firstJoin.open()
                    yield* Effect.promise(() => otherJoining.opened)
                    const held = yield* (
                        options.events.voiceStateSnapshot as unknown as {
                            partitionReady: (key: string) => Effect.Effect<void>
                        }
                    )
                        .partitionReady(target)
                        .pipe(Effect.forkChild({ startImmediately: true }))
                    assert.equal(held.pollUnsafe(), undefined)
                    assert.equal(completed("voiceStateSnapshot"), 0)
                    otherJoin.open()
                    yield* bot.idle({ timeoutMs: 30000 })
                    assert.equal(attempts, 2)
                    yield* TestClock.adjust("5 minutes")
                    assert.equal(remove.requests().length, 1)
                }),
            undefined,
            [target],
        )
    },
)

test("every refused join received after a removal is tried once, after the removal", async () => {
    const target = "1300000000000000001"
    const calls: string[] = [],
        tried = gate()
    const client = fakeClient(async ({ path, body }) => {
        if (path === "/service/scope") return { mode: "multi" }
        if (path === "/service/installations/list") return { serverIds: [target], nextCursor: null }
        if (path === "/service/installations/join" || path === "/service/installations/leave") {
            calls.push(path.split("/").at(-1)!)
            if (calls.length === 3) tried.open()
            if (path.endsWith("/join")) return refusal()
            return { serverId: (body as { serverId: string }).serverId, active: false }
        }
        return Response.json({ error: "Backend unavailable" }, { status: 503 })
    }, quietSignal)
    const options = createBotOptions({
        token,
        scope: parseServerScope({ NEONFLUX_SERVER_MODE: "multi" }),
        backend: { url: "https://synthetic.invalid", secret: Redacted.make("synthetic-secret"), client },
    })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(options)
                bot.rest.respond("GET /users/@me/guilds", (request) => ({
                    body: request.query.after ? [] : [bot.fixtures.guild({ id: target })],
                }))
                yield* bot.ready()
                yield* bot.idle({ timeoutMs: 30000 })
                // The server is served, so the removal is counted, and so are both announcements after it
                yield* bot.emit("GUILD_DELETE", { id: target })
                for (let announced = 0; announced < 2; announced++)
                    yield* bot.emit(
                        "GUILD_CREATE",
                        bot.fixtures.guildCreate({ guild: { id: target }, channels: [], voice_states: [] }),
                    )
                yield* Effect.promise(() => tried.opened)
                assert.deepEqual(calls, ["leave", "join", "join"])
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test(
    "the joins still waiting when the bot stops no longer hold their servers' events",
    { timeout: 60000 },
    async () => {
        const blocker = "1300000000000000010",
            target = "1300000000000000900"
        const blocking = gate()
        const client = fakeClient(async (call) => {
            if (call.path === "/service/scope") return { mode: "multi" }
            if (call.path === "/service/installations/list") return { serverIds: [], nextCursor: null }
            if (call.path === "/service/installations/join") {
                if ((call.body as { serverId: string }).serverId === blocker) {
                    blocking.open()
                    return new Promise(() => {})
                }
                return { serverId: (call.body as { serverId: string }).serverId, active: true }
            }
            return Response.json({ error: "Backend unavailable" }, { status: 503 })
        }, quietSignal)
        const options = createBotOptions({
            token,
            scope: parseServerScope({ NEONFLUX_SERVER_MODE: "multi" }),
            backend: { url: "https://synthetic.invalid", secret: Redacted.make("synthetic-secret"), client },
        })
        const readiness = (
            options.events.voiceStateSnapshot as unknown as { partitionReady: (key: string) => Effect.Effect<unknown> }
        ).partitionReady(target)
        const waiting = await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const bot = yield* createTestBot(options)
                    bot.rest.respond("GET /users/@me/guilds", () => ({ body: [] }))
                    yield* bot.ready()
                    const create = (id: string) =>
                        bot.emit(
                            "GUILD_CREATE",
                            bot.fixtures.guildCreate({ guild: { id }, channels: [], voice_states: [] }),
                        )
                    // A join that never ends holds the registry queue, so the target's join is received and waits
                    yield* create(blocker)
                    yield* Effect.promise(() => blocking.opened)
                    yield* create(target)
                    // The server's events wait on the join, which stops with the bot
                    const waiting = yield* readiness.pipe(Effect.forkDetach({ startImmediately: true }))
                    assert.equal(waiting.pollUnsafe(), undefined)
                    yield* bot.shutdown()
                    return waiting
                }),
            ).pipe(Effect.provide(TestClock.layer())),
        )
        // Once the bot's scope has closed, the wait that began before it ends
        assert.equal(Exit.isSuccess(await Effect.runPromise(Fiber.await(waiting))), true)
    },
)

test("another shard being down or starting a new session does not pause this server's deletion", async () => {
    await withFakeClient((_, shards, deleted) =>
        Effect.gen(function* () {
            shards[1]!.state = "Recovering"
            shards[1]!.sessionEpoch = 5
            yield* TestClock.adjust("45 seconds")
            assert.deepEqual(deleted, ["7001"])
        }),
    )
})

test("a community outage pauses deletion until its voice snapshot returns", async () => {
    await run({ generators: [generator()], rooms: [room("7001")] }, (bot, native) =>
        Effect.gen(function* () {
            yield* snapshot(bot)
            yield* bot.emit("GUILD_DELETE", { id: bot.fixtures.ids.guild, unavailable: true })
            yield* bot.idle()
            yield* TestClock.adjust("5 minutes")
            yield* bot.idle()
            assert.deepEqual(deletes(native), [])
            yield* snapshot(bot)
            yield* TestClock.adjust("45 seconds")
            assert.equal(segment((yield* native.remove.next()).path, 2), "7001")
        }),
    )
})

test("in multi mode an unavailable server pauses its room deletion until its voice snapshot returns", async () => {
    const serverId = "1300000000000000001",
        forgotten: string[] = []
    // Other features' startup reads fail, which must not stop voice rooms
    await receiptWorld(
        [serverId],
        serverId,
        ({ path, body }) => {
            const operation = (body as { operation?: { type: string; channelId: string } }).operation
            if (path === "/voice/rooms") forgotten.push(`${operation!.type} ${operation!.channelId}`)
            return undefined
        },
        ({ bot, remove, create }) =>
            Effect.gen(function* () {
                yield* create(serverId)
                yield* bot.idle()
                yield* bot.emit("GUILD_DELETE", { id: serverId, unavailable: true })
                yield* bot.idle()
                yield* TestClock.adjust("5 minutes")
                yield* bot.idle()
                assert.equal(remove.requests().length, 0)
                yield* create(serverId)
                yield* bot.idle()
                yield* TestClock.adjust("45 seconds")
                assert.equal(segment((yield* remove.next()).path, 2), "7001")
                yield* bot.idle()
                assert.deepEqual(forgotten, ["forget 7001"])
            }),
    )
})

test("a voice snapshot received before an unavailable notice cannot sync a server that was still starting", async () => {
    const serverId = "1300000000000000001",
        starting = gate()
    await receiptWorld(
        [serverId],
        serverId,
        // Startup stops at the sticky messages read until the test releases it
        ({ path }) => (path === "/sticky/list" ? starting.opened : undefined),
        ({ bot, remove, finished, create }) =>
            Effect.gen(function* () {
                // The snapshot waits for the starting server, and the notice that follows it runs at once
                const handled = finished("guildDelete")
                yield* create(serverId)
                yield* bot.emit("GUILD_DELETE", { id: serverId, unavailable: true })
                yield* Effect.promise(() => handled)
                starting.open()
                yield* bot.idle({ timeoutMs: 30000 })
                yield* TestClock.adjust("5 minutes")
                yield* bot.idle({ timeoutMs: 30000 })
                assert.equal(remove.requests().length, 0)
                // A snapshot received after the outage syncs the server and deletion resumes
                yield* create(serverId)
                yield* bot.idle({ timeoutMs: 30000 })
                yield* TestClock.adjust("45 seconds")
                assert.equal(segment((yield* remove.next()).path, 2), "7001")
            }),
    )
})

// Multi-mode servers whose startup, snapshot reads and removals the test holds. The target server has the room 7001 recorded
const gate = () => {
    let open!: () => void
    const opened = new Promise<void>((resolve) => {
        open = resolve
    })
    return { opened, open }
}
function receiptWorld(
    installed: readonly string[],
    target: string,
    hold: (call: { path: string; serverId?: string | undefined; body?: unknown }) => Promise<unknown> | undefined,
    body: (world: {
        bot: Bot
        remove: ReturnType<Bot["rest"]["respond"]>
        finished: (event: string) => Promise<void>
        completed: (event: string) => number
        options: ReturnType<typeof createBotOptions>
        create: (serverId: string) => ReturnType<Bot["emit"]>
    }) => Effect.Effect<void, unknown, never>,
    prepare?: (options: ReturnType<typeof createBotOptions>) => void,
    guilds: readonly string[] = installed,
) {
    const client = fakeClient(async (call) => {
        const { path } = call
        // A held call resolves to nothing, or to the answer that replaces the usual one
        const answer = await hold(call)
        if (answer !== undefined) return answer
        if (path === "/service/scope") return { mode: "multi" }
        if (path === "/service/installations/list") return { serverIds: installed, nextCursor: null }
        if (path === "/service/installations/join" || path === "/service/installations/leave")
            return { serverId: (call.body as { serverId: string }).serverId, active: path.endsWith("/join") }
        if (path === "/voice/query")
            return call.serverId === target
                ? { type: "state", generators: [generator()], rooms: [room("7001")] }
                : { type: "state", generators: [], rooms: [] }
        if (path === "/voice/rooms") return { type: "forgotten", room: true, generator: false }
        return Response.json({ error: "Backend unavailable" }, { status: 503 })
    }, quietSignal)
    const options = createBotOptions({
        token,
        scope: parseServerScope({ NEONFLUX_SERVER_MODE: "multi" }),
        backend: { url: "https://synthetic.invalid", secret: Redacted.make("synthetic-secret"), client },
    })
    prepare?.(options)
    // Each call to finished returns a promise for the next completed handler of that event
    const waiting = new Map<string, (() => void)[]>()
    const finished = (event: string) =>
        new Promise<void>((resolve) => waiting.set(event, [...(waiting.get(event) ?? []), resolve]))
    const counts = new Map<string, number>()
    const completed = (event: string) => counts.get(event) ?? 0
    return Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({
                    ...options,
                    observe: (observation) => {
                        options.observe(observation)
                        if (observation.type === "handler") {
                            counts.set(observation.event, completed(observation.event) + 1)
                            for (const resolve of waiting.get(observation.event)?.splice(0) ?? []) resolve()
                        }
                    },
                })
                bot.rest.respond("GET /users/@me/guilds", (request) => ({
                    body: request.query.after ? [] : guilds.map((id) => bot.fixtures.guild({ id })),
                }))
                bot.rest.respond("GET /channels/:id", (request) => ({
                    body: bot.fixtures.channel({ id: segment(request.path, 2), guild_id: target, type: 2 }),
                }))
                const remove = bot.rest.respond("DELETE /channels/:id", { status: 204 })
                yield* bot.ready()
                yield* body({
                    bot,
                    remove,
                    finished,
                    completed,
                    options,
                    create: (serverId) =>
                        bot.emit(
                            "GUILD_CREATE",
                            bot.fixtures.guildCreate({ guild: { id: serverId }, channels: [], voice_states: [] }),
                        ),
                })
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
}
const busyServers = Array.from({ length: 8 }, (_, index) => String(1300000000000000010n + BigInt(index)))

test(
    "a voice update received after a held snapshot is not erased when the snapshot runs second",
    { timeout: 60000 },
    async () => {
        const target = "1300000000000000001"
        const startTarget = gate(),
            targetStarting = gate(),
            busyRead = gate(),
            eightBusy = gate()
        let reads = 0
        await receiptWorld(
            [target, ...busyServers],
            target,
            ({ path, serverId }) => {
                if (path === "/sticky/list" && serverId === target) {
                    targetStarting.open()
                    return startTarget.opened
                }
                // Every other server's first snapshot waits on its voice read, which holds all eight snapshot slots
                if (path === "/voice/query" && serverId !== target) {
                    if (++reads === busyServers.length) eightBusy.open()
                    return busyRead.opened
                }
            },
            ({ bot, remove, finished, create }) =>
                Effect.gen(function* () {
                    for (const id of busyServers) yield* create(id)
                    yield* Effect.promise(() => eightBusy.opened)
                    yield* Effect.promise(() => targetStarting.opened)
                    // The starting server receives its snapshot with nobody in voice, then a member joins its room
                    yield* create(target)
                    const updated = finished("voiceStateUpdate")
                    yield* bot.emit("VOICE_STATE_UPDATE", {
                        guild_id: target,
                        channel_id: "7001",
                        user_id: "6002",
                        connection_id: "c9",
                        mute: false,
                        deaf: false,
                        self_mute: false,
                        self_deaf: false,
                        is_mobile: false,
                        suppress: false,
                    })
                    // The update runs first, because the snapshot slots stay busy until the voice reads are released
                    startTarget.open()
                    yield* Effect.promise(() => updated)
                    busyRead.open()
                    yield* bot.idle({ timeoutMs: 30000 })
                    yield* TestClock.adjust("5 minutes")
                    yield* bot.idle({ timeoutMs: 30000 })
                    assert.equal(remove.requests().length, 0)
                }),
        )
    },
)

test(
    "a voice snapshot that waits for a server joined again cannot sync it after the unavailable notice",
    { timeout: 60000 },
    async () => {
        const target = "1300000000000000001"
        const startAgain = gate(),
            startingAgain = gate(),
            busyRead = gate(),
            eightBusy = gate()
        let reads = 0,
            again = false
        await receiptWorld(
            [target, ...busyServers],
            target,
            ({ path, serverId }) => {
                if (path === "/sticky/list" && serverId === target && again) {
                    startingAgain.open()
                    return startAgain.opened
                }
                if (path === "/voice/query" && serverId !== target) {
                    if (++reads === busyServers.length) eightBusy.open()
                    return busyRead.opened
                }
            },
            ({ bot, remove, finished, create }) =>
                Effect.gen(function* () {
                    for (const id of busyServers) yield* create(id)
                    yield* Effect.promise(() => eightBusy.opened)
                    // This snapshot waits for a free slot, and its server then leaves and joins again while it waits
                    yield* create(target)
                    const left = finished("guildDelete")
                    yield* bot.emit("GUILD_DELETE", { id: target })
                    yield* Effect.promise(() => left)
                    again = true
                    yield* create(target)
                    yield* Effect.promise(() => startingAgain.opened)
                    const notice = finished("guildDelete")
                    yield* bot.emit("GUILD_DELETE", { id: target, unavailable: true })
                    yield* Effect.promise(() => notice)
                    busyRead.open()
                    startAgain.open()
                    yield* bot.idle({ timeoutMs: 30000 })
                    yield* TestClock.adjust("5 minutes")
                    yield* bot.idle({ timeoutMs: 30000 })
                    assert.equal(remove.requests().length, 0)
                    // A snapshot received after the outage syncs the server and deletion resumes
                    yield* create(target)
                    yield* bot.idle({ timeoutMs: 30000 })
                    yield* TestClock.adjust("45 seconds")
                    assert.equal(segment((yield* remove.next()).path, 2), "7001")
                }),
        )
    },
)

test(
    "an unavailable notice that waits for a slot cannot undo the snapshot that followed it",
    { timeout: 60000 },
    async () => {
        const target = "1300000000000000001"
        const leaving = gate()
        await receiptWorld(
            [target, ...busyServers],
            target,
            ({ path }) => (path === "/service/installations/leave" ? leaving.opened : undefined),
            ({ bot, remove, finished, create }) =>
                Effect.gen(function* () {
                    // Eight removals hold every guildDelete slot while the backend does not answer
                    for (const id of busyServers) yield* bot.emit("GUILD_DELETE", { id })
                    yield* bot.emit("GUILD_DELETE", { id: target, unavailable: true })
                    // The snapshot of the server's return is applied while the notice still waits
                    const applied = finished("voiceStateSnapshot")
                    yield* create(target)
                    yield* Effect.promise(() => applied)
                    leaving.open()
                    yield* bot.idle({ timeoutMs: 30000 })
                    yield* TestClock.adjust("45 seconds")
                    assert.equal(segment((yield* remove.next()).path, 2), "7001")
                }),
        )
    },
)

test("an externally deleted room or generator clears its record and is never deleted again", async () => {
    await run({ generators: [generator()], rooms: [room("7001")] }, (bot, native, memory) =>
        Effect.gen(function* () {
            yield* snapshot(bot)
            yield* bot.emit("CHANNEL_DELETE", bot.fixtures.channel({ id: "7001", type: 2 }))
            yield* bot.emit("CHANNEL_DELETE", bot.fixtures.channel({ id: generatorId, type: 2 }))
            yield* bot.idle()
            assert.equal(memory.rooms.size, 0)
            assert.equal(memory.generators.size, 0)
            assert.deepEqual(
                memory.calls.filter((call) => call.method === "rooms").map((call) => call.operation),
                [
                    { type: "forget", channelId: "7001" },
                    { type: "forget", channelId: generatorId },
                ],
            )
            yield* TestClock.adjust("5 minutes")
            yield* bot.idle()
            assert.deepEqual(deletes(native), [])
            yield* bot.emit("VOICE_STATE_UPDATE", voice(bot, ownerId, generatorId, "c1"))
            yield* bot.idle()
            assert.equal(native.create.requests().length, 0)
        }),
    )
})

test("owners control their room, staff can control any room and other members are refused", async () => {
    await run({ generators: [generator()], rooms: [room("7001")] }, (bot, native) =>
        Effect.gen(function* () {
            yield* snapshot(bot, [voice(bot, ownerId, "7001", "c1")])
            for (const content of [
                "!voice limit 3",
                "!voice hide",
                `!voice allow <@${strangerId}>`,
                `!voice block <@${strangerId}>`,
                `!voice block <@${ownerId}>`,
                "!voice show",
            ]) {
                yield* say(bot, ownerId, content)
                yield* bot.idle()
            }
            yield* say(bot, strangerId, "!voice rename <#7001> Taken")
            yield* say(bot, strangerId, "!voice limit 2")
            yield* say(bot, adminId, "!voice limit <#7001> 5")
            yield* say(bot, strangerId, "!voice generator list")
            yield* bot.idle()
            const guild = bot.fixtures.ids.guild,
                view = String(Permissions.ViewChannel),
                access = String(Permissions.ViewChannel | Permissions.Connect)
            assert.deepEqual(
                native.edit.requests().map((request) => request.body),
                [{ user_limit: 3 }, { user_limit: 5 }],
            )
            assert.deepEqual(
                native.overwrite
                    .requests()
                    .map((request) => [
                        segment(request.path, 4),
                        (request.body as { allow: string }).allow,
                        (request.body as { deny: string }).deny,
                    ]),
                [
                    [bot.fixtures.ids.bot, access, "0"],
                    [ownerId, access, "0"],
                    [guild, "0", view],
                    [strangerId, access, "0"],
                    [strangerId, "0", access],
                    [guild, "0", "0"],
                ],
            )
            assert.deepEqual(replies(native), [
                "Room limit set to 3 members",
                "Room hidden from everyone without explicit access",
                `<@${strangerId}> can see and join this room`,
                `<@${strangerId}> can no longer see or join this room. Members already inside stay connected`,
                "The room owner and NeonFlux cannot be blocked",
                "Room visible again",
                "Only the room owner or the server owner, an Administrator or a moderation staff role with Manage channels can change this room",
                "You do not own a temporary voice room. Join a generator to create one",
                "Room limit set to 5 members",
                "Only the server owner, an Administrator or a moderation staff role with Manage channels can manage voice generators",
            ])
        }),
    )
})

test("a member in a room whose owner left claims it and controls it at once, and the claim waits for the voice list", async () => {
    await run({ generators: [generator()], rooms: [room("7001")] }, (bot, native, memory) =>
        Effect.gen(function* () {
            const claim = (userId: string) => say(bot, userId, "!voice claim").pipe(Effect.andThen(bot.idle()))
            yield* claim(strangerId)
            yield* snapshot(bot, [voice(bot, ownerId, "7001", "c1"), voice(bot, strangerId, "7001", "c2")])
            yield* claim(strangerId)
            yield* claim(adminId)
            yield* claim(ownerId)
            yield* bot.emit("VOICE_STATE_UPDATE", voice(bot, ownerId, null, "c1"))
            yield* claim(strangerId)
            assert.equal(memory.rooms.get("7001")?.ownerId, strangerId)
            // The runtime knows the new owner, so the room answers to them right away and no longer to the old owner
            yield* say(bot, strangerId, "!voice rename Study hall")
            yield* say(bot, ownerId, "!voice limit 2")
            yield* claim(strangerId)
            yield* bot.idle()
            assert.deepEqual(
                native.edit.requests().map((request) => [segment(request.path, 2), request.body]),
                [["7001", { name: "Study hall" }]],
            )
            assert.deepEqual(replies(native), [
                "NeonFlux is still reading who is in voice. Try again in a minute",
                "The owner is still in this room",
                "Join the voice room you want to claim first",
                "You already own this room",
                "You own this room now",
                "Room renamed to Study hall",
                "You do not own a temporary voice room. Join a generator to create one",
                "You already own this room",
            ])
        }),
    )
})

test("the server owner, Administrators and people with Manage roles claim a room while its owner is in it, nobody else does", async () => {
    const helperId = "6020",
        channelHelperId = "6021"
    await run({ generators: [generator()], rooms: [room("7001"), room("7002", "6030")] }, (bot, native, memory) =>
        Effect.gen(function* () {
            const f = bot.fixtures,
                managesRoles = f.role({ position: 5, permissions: Permissions.ManageRoles.toString() })
            native.roles.remove()
            bot.rest.respond("GET /guilds/:id/roles", {
                body: [f.role({ id: f.ids.guild, permissions: "0" }), native.botRole, native.adminRole, managesRoles],
            })
            bot.rest.respond(`GET /guilds/:id/members/${helperId}`, {
                body: f.member({ user: f.user({ id: helperId }), roles: [managesRoles.id] }),
            })
            // Manage roles in the room alone, such as its own permissions give, is no right over the rooms of others
            native.overwriteState.set("7001", [
                { id: channelHelperId, type: 1, allow: String(Permissions.ManageRoles), deny: "0" },
            ])
            const people = [ownerId, strangerId, channelHelperId, helperId, adminId, serverOwnerId]
            yield* snapshot(
                bot,
                people.map((userId, index) => voice(bot, userId, "7001", `c${index}`)),
            )
            const owners: (string | undefined)[] = []
            for (const userId of [strangerId, channelHelperId, helperId, adminId, serverOwnerId]) {
                yield* say(bot, userId, "!voice claim")
                yield* bot.idle()
                owners.push(memory.rooms.get("7001")?.ownerId)
            }
            assert.deepEqual(owners, [ownerId, ownerId, helperId, adminId, serverOwnerId])
            assert.deepEqual(replies(native), [
                "The owner is still in this room",
                "The owner is still in this room",
                "You own this room now",
                "You own this room now",
                "You own this room now",
            ])
            // The claim still takes only the room they are in
            yield* bot.emit("VOICE_STATE_UPDATE", voice(bot, adminId, null, "c4"))
            yield* say(bot, adminId, "!voice claim")
            yield* bot.idle()
            assert.equal(replies(native).at(-1), "Join the voice room you want to claim first")
            assert.equal(memory.rooms.get("7001")?.ownerId, serverOwnerId)
        }),
    )
})

test("an owner gives their room to a member in it, never to someone outside, a bot or another room's owner", async () => {
    await run({ generators: [generator()], rooms: [room("7001"), room("7002", adminId)] }, (bot, native, memory) =>
        Effect.gen(function* () {
            const f = bot.fixtures,
                hidden = String(Permissions.ViewChannel),
                access = String(Permissions.ViewChannel | Permissions.Connect)
            // The room is hidden, so the new owner gets the access hide gives
            bot.rest.respond("GET /channels/7001", {
                body: f.channel({
                    id: "7001",
                    type: 2,
                    permission_overwrites: [{ id: f.ids.guild, type: 0, allow: "0", deny: hidden }],
                }),
            })
            yield* snapshot(bot, [
                voice(bot, ownerId, "7001", "c1"),
                voice(bot, f.ids.bot, "7001", "c2"),
                voice(bot, adminId, "7001", "c3"),
                voice(bot, strangerId, "7001", "c4"),
            ])
            for (const userId of ["6010", f.ids.bot, adminId, strangerId]) {
                yield* say(bot, ownerId, `!voice transfer <@${userId}>`)
                yield* bot.idle()
            }
            assert.equal(memory.rooms.get("7001")?.ownerId, strangerId)
            assert.deepEqual(
                native.overwrite
                    .requests()
                    .map((request) => [
                        segment(request.path, 2),
                        segment(request.path, 4),
                        (request.body as { allow: string }).allow,
                    ]),
                [["7001", strangerId, access]],
            )
            assert.deepEqual(replies(native), [
                "They must be in your room",
                "A bot cannot own a temporary voice room",
                "They already own a temporary voice room",
                `<@${strangerId}> owns this room now`,
            ])
        }),
    )
})

test("a room change the bot lacks a permission for names the permission to grant in that room", async () => {
    await run({ generators: [generator()], rooms: [room("7001")] }, (bot, native) =>
        Effect.gen(function* () {
            const f = bot.fixtures
            yield* snapshot(bot, [voice(bot, ownerId, "7001", "c1")])
            native.roles.remove()
            bot.rest.respond("GET /guilds/:id/roles", {
                body: [
                    f.role({ id: f.ids.guild, permissions: "0" }),
                    f.role({
                        id: native.botRole.id,
                        position: 20,
                        permissions: String(Permissions.ViewChannel | Permissions.Connect | Permissions.ManageChannels),
                    }),
                    native.adminRole,
                ],
            })
            yield* say(bot, ownerId, "!voice hide")
            yield* bot.idle()
            assert.deepEqual(replies(native), ["Grant Manage roles to the NeonFlux role and allow it in <#7001>"])
            assert.equal(native.overwrite.requests().length, 0)
        }),
    )
})

test("staff create, configure and remove generators, capped at ten per server", async () => {
    await run(
        { generators: Array.from({ length: 9 }, (_, index) => generator({ channelId: String(5100 + index) })) },
        (bot, native, memory) =>
            Effect.gen(function* () {
                yield* say(bot, adminId, `!voice generator add "Join to create" ${categoryId}`)
                yield* bot.idle()
                const [created] = native.created
                assert.deepEqual(native.create.requests()[0]!.body, {
                    type: 2,
                    name: "Join to create",
                    parent_id: categoryId,
                })
                assert.deepEqual(
                    memory.generators.get(created!),
                    generator({ channelId: created!, template: "{owner}'s room", userLimit: null, region: null }),
                )
                yield* say(bot, adminId, `!voice generator add "One more"`)
                yield* say(bot, adminId, `!voice generator set <#${created}> region us-east`)
                yield* say(bot, adminId, `!voice generator set <#${created}> name "Gaming"`)
                yield* bot.idle()
                assert.equal(native.create.requests().length, 1)
                assert.equal(memory.generators.get(created!)?.region, "us-east")
                assert.deepEqual(
                    native.edit.requests().map((request) => [segment(request.path, 2), request.body]),
                    [[created, { name: "Gaming" }]],
                )
                yield* say(bot, adminId, `!voice generator remove <#${created}>`)
                yield* bot.idle()
                assert.equal(memory.generators.has(created!), false)
                assert.deepEqual(deletes(native), [])
                const text = replies(native)
                // The follow-up command names the new generator by its mention, never by a raw ID
                assert.equal(
                    text[0],
                    `Room generator ready\nMembers who join <#${created}> get a room of their own\nRoom name: {owner}'s room\nChange the name, limit, region or category: \`!voice generator set\``,
                )
                assert.ok(!text[0]!.replaceAll(`<#${created}>`, "").includes(created!))
                assert.equal(text[1], "A server can have at most 10 generators")
                // Each change answers with one line that names the setting and its new value
                assert.deepEqual(text.slice(2, 4), [
                    `Rooms from <#${created}> now use region us-east`,
                    `Generator <#${created}> renamed to Gaming`,
                ])
                assert.match(text.at(-1)!, /^Generator removed/)
            }),
    )
})

test("dashboard generator requests do their native work first, undo a refused add and refresh the running bot", async (t) => {
    const executions: Record<string, unknown>[] = [],
        failures: unknown[] = []
    let jobs: DashboardConfigurationReadyJob[] = [],
        outcome: DashboardConfigurationJob["state"] = "applied",
        outdated = true
    mockBackend(t, (call) => {
        const { path } = call,
            body = call.body as Record<string, unknown>
        if (path === "/dashboard-configuration/ready") return { jobs }
        if (path === "/dashboard-configuration/fail") {
            failures.push(body)
            return null
        }
        if (path === "/dashboard-configuration/claim")
            return claimed(jobs[0]!, undefined, outdated ? "conflict" : "queued")
        assert.equal(path, "/dashboard-configuration/execute")
        executions.push(body)
        const { native: _native, ...stored } = jobs[0]!
        return { job: { ...stored, state: outcome } }
    })
    await run({ generators: [generator()] }, (bot, native, memory) =>
        Effect.gen(function* () {
            const f = bot.fixtures,
                config = {
                    token,
                    serverId: f.ids.guild,
                    backend: { url: "https://synthetic.invalid", secret: Redacted.make("synthetic-backend-secret") },
                }
            const pass = () =>
                processDashboardConfigurationPass(
                    config,
                    bot.client as unknown as Parameters<typeof processDashboardConfigurationPass>[1],
                )
            bot.rest.respond("GET /users/@me", { body: f.botUser({ system: false }) })
            bot.rest.respond(`GET /users/${adminId}`, { body: f.user({ id: adminId, bot: false, system: false }) })
            const job = (
                operation: DashboardConfigurationOperationMap["voice"],
                target: DashboardConfigurationNativeTarget,
            ): DashboardConfigurationReadyJob => ({
                family: "voice",
                operation,
                native: target,
                id: "synthetic_voice_job",
                actorId: adminId,
                expectedConfigRevision: 0,
                state: "queued",
                createdAt: 0,
                expiresAt: 120000,
            })
            const add = {
                type: "generator-add" as const,
                channelName: "Lobby",
                categoryId,
                template: "{owner} hangout",
                userLimit: 3,
                region: null,
            }
            jobs = [job(add, { channelIds: [categoryId] })]
            memory.generators.set("5100", generator({ channelId: "5100" }))
            // A request the backend finds outdated at its claim creates no channel and is not executed
            yield* pass()
            assert.deepEqual([native.create.requests().length, executions.length], [0, 0])
            outdated = false
            yield* pass()
            const [created] = native.created
            assert.deepEqual(native.create.requests()[0]!.body, { type: 2, name: "Lobby", parent_id: categoryId })
            assert.deepEqual(executions[0]!.context, { originServerId: f.ids.guild, channelId: created })
            assert.deepEqual(deletes(native), [])
            // The running runtime reloads generators the dashboard changed, so joins to them create rooms at once
            yield* snapshot(bot)
            yield* bot.emit("VOICE_STATE_UPDATE", voice(bot, ownerId, "5100", "c1"))
            yield* settledMove(native)
            outcome = "conflict"
            yield* pass()
            assert.deepEqual(deletes(native), [native.created[2]])
            outcome = "applied"
            jobs = [
                job(
                    {
                        type: "generator-set",
                        channelId: generatorId,
                        expectedRevision: 1,
                        patch: { channelName: "Gaming", userLimit: 8 },
                    },
                    { channelIds: [generatorId] },
                ),
            ]
            yield* pass()
            assert.deepEqual(
                native.edit.requests().map((request) => [segment(request.path, 2), request.body]),
                [[generatorId, { name: "Gaming" }]],
            )
            assert.equal(executions.length, 3)
            assert.deepEqual(failures, [])
            assert.equal("context" in executions[2]!, false)
        }),
    )
})

test("a full server refuses new rooms with a notice in the generator chat", async () => {
    await run(
        {
            generators: [generator()],
            rooms: Array.from({ length: 50 }, (_, index) => room(String(8000 + index), String(9000 + index))),
        },
        (bot, native, memory) =>
            Effect.gen(function* () {
                yield* snapshot(
                    bot,
                    Array.from({ length: 50 }, (_, index) =>
                        voice(bot, String(9000 + index), String(8000 + index), `o${index}`),
                    ),
                )
                yield* bot.emit("VOICE_STATE_UPDATE", voice(bot, ownerId, generatorId, "c1"))
                const notice = yield* native.messages.next()
                yield* bot.idle()
                assert.equal(notice.path, `/channels/${generatorId}/messages`)
                assert.equal(
                    (notice.body as { content: string }).content,
                    `<@${ownerId}> This server has reached its limit of 50 temporary voice rooms`,
                )
                assert.equal(native.create.requests().length, 0)
                assert.equal(memory.rooms.size, 50)
            }),
    )
})

for (const [who, status, code, advice] of [
    // Fluxer answers a move of a member ranked at or above the bot with Missing Permissions
    [
        "ranked above the bot",
        403,
        "MISSING_PERMISSIONS",
        ". Fluxer did not let NeonFlux move you there, so join it yourself within 45 seconds",
    ],
    [
        "with an app too old for the room",
        400,
        "VOICE_MOVE_TARGET_UNSUPPORTED",
        ", but your Fluxer app cannot join it yet. Update the app, then try again",
    ],
] as const)
    test(`a member ${who}, whom Fluxer refuses to move, is told where their room is`, async () => {
        await run({ generators: [generator()] }, (bot, native) =>
            Effect.gen(function* () {
                bot.rest.respond("PATCH /guilds/:id/members/:id", {
                    status,
                    body: { code, message: "Refused" },
                })
                yield* snapshot(bot)
                yield* bot.emit("VOICE_STATE_UPDATE", voice(bot, ownerId, generatorId, "c1"))
                yield* TestClock.adjust(settleMs)
                while (!native.messages.requests().some((sent) => sent.path === `/channels/${generatorId}/messages`))
                    yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 1)))
                const notice = native.messages
                    .requests()
                    .find((sent) => sent.path === `/channels/${generatorId}/messages`)!
                yield* bot.idle()
                const [roomId] = native.created
                assert.equal(
                    (notice.body as { content: string }).content,
                    `<@${ownerId}> Your room is <#${roomId}>${advice}`,
                )
                assert.equal(native.created.length, 1)
            }),
        )
    })

/** The notes in the generator's chat so far, once there are at least `many` */
const notesOf = (native: ReturnType<typeof platform>, many: number) =>
    Effect.gen(function* () {
        const all = () => native.messages.requests().filter((sent) => sent.path === `/channels/${generatorId}/messages`)
        while (all().length < many) yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 1)))
        return all().map((sent) => (sent.body as { content: string }).content)
    })
const dropped = (native: ReturnType<typeof platform>) =>
    native.removeMessage.requests().filter((gone) => gone.path.startsWith(`/channels/${generatorId}/messages/`)).length

test("the server owner, whom Fluxer lets nobody move, gets the way to their room at once, and the note goes when they are there", async () => {
    await run({ generators: [generator()] }, (bot, native) =>
        Effect.gen(function* () {
            yield* snapshot(bot)
            yield* bot.emit("GUILD_UPDATE", bot.fixtures.guild({ owner_id: serverOwnerId }))
            yield* bot.emit("VOICE_STATE_UPDATE", voice(bot, serverOwnerId, generatorId, "c1"))
            // No clock moves here, so nothing waited for a move that cannot work
            const [note] = yield* notesOf(native, 1)
            yield* bot.idle()
            const [roomId] = native.created
            assert.equal(
                note,
                `<@${serverOwnerId}> Your room is <#${roomId}>. Fluxer lets nobody move the owner of a server, so join it yourself within 45 seconds`,
            )
            assert.equal(native.move.requests().length, 0)
            assert.equal(dropped(native), 0)
            yield* bot.emit("VOICE_STATE_UPDATE", voice(bot, serverOwnerId, roomId!, "c1"))
            yield* bot.idle()
            assert.equal(dropped(native), 1)
            // Whoever comes back to the generator needs the way again, and the old note does not come up a second time
            yield* bot.emit("VOICE_STATE_UPDATE", voice(bot, serverOwnerId, generatorId, "c1"))
            assert.equal((yield* notesOf(native, 2))[1], note)
            yield* TestClock.adjust(noticeStayMs)
            yield* bot.idle()
            assert.equal(dropped(native), 2)
        }),
    )
})

test("a member whose app drops out right after a move gets the way to their room, and the next join is moved again", async () => {
    await run({ generators: [generator()], rooms: [room("7001")] }, (bot, native) =>
        Effect.gen(function* () {
            yield* snapshot(bot)
            const join = (connectionId: string, channelId: string | null = generatorId) =>
                bot
                    .emit("VOICE_STATE_UPDATE", voice(bot, ownerId, channelId, connectionId))
                    .pipe(Effect.andThen(bot.idle()))
            const pass = (wait: "2 seconds" | "5 seconds" | "44 seconds" | "1 second") =>
                TestClock.adjust(wait).pipe(Effect.andThen(bot.idle()))
            const moves = () => native.move.requests().length
            yield* join("c1")
            yield* settledMove(native)
            yield* join("c1", "7001")
            yield* pass("5 seconds")
            yield* join("c1", null)
            yield* pass("2 seconds")
            assert.match((yield* notesOf(native, 1))[0]!, new RegExp(`^<@${ownerId}> .*<#7001>.*45 seconds$`))
            // The room stays open for as long as the note promised
            yield* pass("44 seconds")
            assert.deepEqual(deletes(native), [])
            yield* join("c2")
            assert.deepEqual((yield* settledMove(native)).body, { channel_id: "7001", connection_id: "c2" })
            yield* join("c2", "7001")
            assert.equal(dropped(native), 1)
            // Going back to the generator leaves the room first, which is no drop, and they are moved again
            yield* pass("5 seconds")
            yield* join("c2", null)
            yield* pass("1 second")
            yield* join("c3")
            assert.deepEqual((yield* settledMove(native)).body, { channel_id: "7001", connection_id: "c3" })
            yield* pass("5 seconds")
            assert.equal((yield* notesOf(native, 1)).length, 1)
            assert.equal(moves(), 3)
        }),
    )
})

test("a note nobody acts on is gone after a minute, and joining the generator again does not repeat one that stands", async () => {
    await run(
        {
            generators: [generator()],
            rooms: Array.from({ length: 50 }, (_, index) => room(String(8000 + index), String(9000 + index))),
        },
        (bot, native) =>
            Effect.gen(function* () {
                yield* snapshot(
                    bot,
                    Array.from({ length: 50 }, (_, index) =>
                        voice(bot, String(9000 + index), String(8000 + index), `o${index}`),
                    ),
                )
                yield* bot.emit("VOICE_STATE_UPDATE", voice(bot, ownerId, generatorId, "c1"))
                yield* notesOf(native, 1)
                yield* bot.emit("VOICE_STATE_UPDATE", voice(bot, ownerId, null, "c1"))
                yield* bot.emit("VOICE_STATE_UPDATE", voice(bot, ownerId, generatorId, "c1"))
                yield* bot.idle()
                assert.equal((yield* notesOf(native, 1)).length, 1)
                assert.equal(dropped(native), 0)
                yield* TestClock.adjust(noticeStayMs)
                yield* bot.idle()
                assert.equal(dropped(native), 1)
            }),
    )
})

test("a room name is cut without splitting an emoji and survives a lone surrogate in the owner's name", () => {
    assert.equal(renderRoomName("{owner}", `${"a".repeat(99)}😀`), "a".repeat(99))
    assert.equal(renderRoomName("{owner}'s room", "a\ud800b"), "a\ufffdb's room")
})

const panelReaction = (bot: Bot, userId: string, messageId: string, emoji: string, channelId = "7001") =>
    bot.emit("MESSAGE_REACTION_ADD", {
        guild_id: bot.fixtures.ids.guild,
        channel_id: channelId,
        message_id: messageId,
        user_id: userId,
        emoji: { name: emoji },
    })
const entryOf = (native: ReturnType<typeof platform>, id: string, channelId = "7001") =>
    native.overwriteState.get(channelId)?.find((entry) => entry.id === id)
const connect = String(Permissions.Connect),
    access = String(Permissions.ViewChannel | Permissions.Connect)
const lockEmoji = "\u{1F512}",
    hideEmoji = "\u{1F648}",
    upEmoji = "\u{1F53C}",
    downEmoji = "\u{1F53D}",
    claimEmoji = "\u{1F451}"

test("a lock stops new members, keeps the owner, the bot and members inside, and show or hide do not change it", async () => {
    await run({ generators: [generator()], rooms: [room("7001")] }, (bot, native, memory) =>
        Effect.gen(function* () {
            const guild = bot.fixtures.ids.guild
            yield* say(bot, ownerId, "!voice lock")
            yield* bot.idle()
            yield* snapshot(bot, [voice(bot, ownerId, "7001", "c1"), voice(bot, strangerId, "7001", "c2")])
            yield* say(bot, ownerId, `!voice block <@${adminId}>`)
            yield* bot.idle()
            yield* say(bot, ownerId, "!voice lock")
            yield* bot.idle()
            assert.equal(entryOf(native, guild)!.deny, connect)
            assert.equal(entryOf(native, ownerId)!.allow, access)
            assert.equal(entryOf(native, bot.fixtures.ids.bot)!.allow, access)
            assert.equal(entryOf(native, strangerId)!.allow, connect)
            // A blocked member stays blocked, so a lock never gives back what block took
            assert.equal(entryOf(native, adminId)!.allow, "0")
            // A single edit replaces the list, so a large room costs one request
            assert.equal(native.edit.requests().length, 1)
            assert.equal(memory.rooms.get("7001")!.view?.locked, true)
            yield* say(bot, ownerId, "!voice hide")
            yield* bot.idle()
            yield* say(bot, ownerId, "!voice show")
            yield* bot.idle()
            assert.equal(entryOf(native, guild)!.deny, connect, "show keeps the lock")
            yield* say(bot, ownerId, `!voice allow <@${serverOwnerId}>`)
            yield* bot.idle()
            yield* say(bot, ownerId, "!voice unlock")
            yield* bot.idle()
            assert.equal(entryOf(native, guild)!.deny, "0")
            assert.equal(entryOf(native, strangerId), undefined, "a member who could only rejoin loses that overwrite")
            assert.equal(entryOf(native, serverOwnerId)!.allow, access, "an allowed member keeps theirs")
            assert.equal(entryOf(native, adminId)!.deny, access, "a blocked member stays blocked")
            assert.equal(memory.rooms.get("7001")!.view?.locked, false)
            assert.deepEqual(replies(native), [
                "NeonFlux is still reading who is in voice. Try again in a minute",
                `<@${adminId}> can no longer see or join this room. Members already inside stay connected`,
                "Room locked. Only you, members inside and members you allow can join",
                "Room hidden from everyone without explicit access",
                "Room visible again",
                `<@${serverOwnerId}> can see and join this room`,
                "Room unlocked. Members can join again",
            ])
            yield* say(bot, adminId, "!voice lock <#7001>")
            yield* bot.idle()
            assert.equal(
                replies(native).at(-1),
                "Room locked. Only its owner, members inside and members the owner allows can join",
            )
        }),
    )
})

test("a new owner of a locked room gets access, and a stranger cannot lock it", async () => {
    await run({ generators: [generator()], rooms: [room("7001")] }, (bot, native) =>
        Effect.gen(function* () {
            yield* snapshot(bot, [voice(bot, ownerId, "7001", "c1"), voice(bot, strangerId, "7001", "c2")])
            yield* say(bot, strangerId, "!voice lock <#7001>")
            yield* bot.idle()
            assert.equal(native.edit.requests().length, 0)
            yield* say(bot, ownerId, "!voice lock")
            yield* bot.idle()
            yield* say(bot, ownerId, `!voice transfer <@${strangerId}>`)
            yield* bot.idle()
            assert.equal(entryOf(native, strangerId)!.allow, access)
        }),
    )
})

test("a room owner sets the room's region with the generator's validation, and Fluxer's refusal is named", async () => {
    await run({ generators: [generator()], rooms: [room("7001")] }, (bot, native, memory) =>
        Effect.gen(function* () {
            // Without rtc_regions from READY, getRegions() is empty and Fluxer's HTTP 400 remains the fallback
            assert.deepEqual(yield* bot.client.voice.getRegions(), [])
            yield* say(bot, ownerId, "!voice region eu-west")
            yield* say(bot, ownerId, "!voice region auto")
            yield* say(bot, ownerId, "!voice region not*valid")
            yield* bot.idle()
            assert.deepEqual(
                native.edit.requests().map((request) => request.body),
                [{ rtc_region: "eu-west" }, { rtc_region: null }],
            )
            assert.equal(memory.rooms.get("7001")!.view?.region, null)
            bot.rest.respond("PATCH /channels/:id", {
                status: 400,
                body: { code: "INVALID_FORM_BODY", message: "Invalid region" },
            })
            yield* say(bot, ownerId, "!voice region nowhere")
            yield* bot.idle()
            assert.deepEqual(replies(native), [
                "Room region set to eu-west",
                "Room region set to automatic",
                "Regions are auto or a region ID of 1 to 64 letters, digits, dots, underscores or hyphens",
                "Fluxer does not offer that region. Check the region ID, or use auto",
            ])
        }),
    )
})

test("READY voice regions reject unknown regions before HTTP writes for rooms, generators, dashboard jobs and new rooms", async () => {
    await run(
        {
            generators: [generator(), generator({ channelId: "5099", region: "retired-region" })],
            rooms: [room("7001")],
        },
        (bot, native, memory) =>
            Effect.gen(function* () {
                const regions: readonly RtcRegion[] = [
                    { id: "eu-west", name: "Europe West", emoji: "🇪🇺" },
                    { id: "us-east", name: "US East", emoji: "🇺🇸" },
                ]
                const regionClient = Object.create(bot.client, {
                    voice: {
                        value: Object.create(bot.client.voice, {
                            getRegions: { value: () => Effect.succeed(regions) },
                        }),
                    },
                }) as unknown as Client
                const runtime = createVoiceRuntime(memory.store, bot.fixtures.ids.guild)
                const config = { token, serverId: bot.fixtures.ids.guild }
                const sent: string[] = []
                let nextMsg = 9100
                const runCommand = (authorId: string, command: Parameters<typeof handleVoiceCommand>[3]) =>
                    handleVoiceCommand(memory.store, runtime, config, command, {
                        client: regionClient,
                        message: {
                            id: String(++nextMsg),
                            guildId: bot.fixtures.ids.guild,
                            author: { id: authorId },
                            createdAt: "2026-10-01T00:00:00Z",
                        },
                        reply: (body: { content?: string }) =>
                            Effect.sync(() => {
                                if (body.content) sent.push(body.content)
                                return { id: String(++nextMsg) }
                            }),
                    } as unknown as BotEventContext<"messageCreate">)
                // Unknown room region is refused locally without calling PATCH /channels/:id
                yield* runCommand(ownerId, { type: "region", region: "nowhere" })
                yield* runCommand(ownerId, { type: "region", region: "eu-west" })
                yield* runCommand(ownerId, { type: "region", region: null })
                assert.deepEqual(
                    native.edit.requests().map((request) => [segment(request.path, 2), request.body]),
                    [
                        ["7001", { rtc_region: "eu-west" }],
                        ["7001", { rtc_region: null }],
                    ],
                )
                // Unknown generator region is refused up front without saving to the store
                yield* runCommand(adminId, {
                    type: "generator-set",
                    channelId: generatorId,
                    patch: { region: "nowhere" },
                })
                assert.equal(memory.generators.get(generatorId)?.region, null)
                yield* runCommand(adminId, {
                    type: "generator-set",
                    channelId: generatorId,
                    patch: { region: "us-east" },
                })
                assert.equal(memory.generators.get(generatorId)?.region, "us-east")
                assert.deepEqual(sent, [
                    "Fluxer does not offer that region. Available regions: eu-west, us-east, or use auto",
                    "Room region set to eu-west",
                    "Room region set to automatic",
                    "Fluxer does not offer that region. Available regions: eu-west, us-east, or use auto",
                    `Rooms from <#${generatorId}> now use region us-east`,
                ])
                // Dashboard generator add and set reject unknown regions before any channel create or edit
                const makeJob = (
                    operation: DashboardConfigurationOperationMap["voice"],
                ): DashboardConfigurationReadyJob => ({
                    id: "job_region",
                    actorId: adminId,
                    family: "voice",
                    expectedConfigRevision: 1,
                    operation,
                    state: "queued",
                    createdAt: 0,
                    expiresAt: 120000,
                    native: {},
                })
                const badAdd = yield* Effect.exit(
                    prepareVoiceDashboardJob(
                        regionClient,
                        bot.fixtures.ids.guild,
                        makeJob({
                            type: "generator-add",
                            channelName: "Lobby",
                            categoryId: null,
                            template: "{owner}'s room",
                            userLimit: null,
                            region: "nowhere",
                        }),
                    ),
                )
                assert.ok(Exit.isFailure(badAdd))
                const badAddFail = badAdd.cause.reasons.find((reason) => reason._tag === "Fail")
                assert.ok(
                    badAddFail?._tag === "Fail" &&
                        badAddFail.error instanceof VoiceDashboardError &&
                        badAddFail.error.problem.includes("eu-west, us-east"),
                )
                assert.equal(native.create.requests().length, 0)
                const editsBefore = native.edit.requests().length
                const badSet = yield* Effect.exit(
                    prepareVoiceDashboardJob(
                        regionClient,
                        bot.fixtures.ids.guild,
                        makeJob({
                            type: "generator-set",
                            channelId: generatorId,
                            expectedRevision: 1,
                            patch: { channelName: "Renamed", region: "nowhere" },
                        }),
                    ),
                )
                assert.ok(Exit.isFailure(badSet))
                const badSetFail = badSet.cause.reasons.find((reason) => reason._tag === "Fail")
                assert.ok(
                    badSetFail?._tag === "Fail" &&
                        badSetFail.error instanceof VoiceDashboardError &&
                        badSetFail.error.problem.includes("eu-west, us-east"),
                )
                assert.equal(native.edit.requests().length, editsBefore)
                const goodSet = yield* prepareVoiceDashboardJob(
                    regionClient,
                    bot.fixtures.ids.guild,
                    makeJob({
                        type: "generator-set",
                        channelId: generatorId,
                        expectedRevision: 1,
                        patch: { region: "us-east" },
                    }),
                )
                assert.ok(goodSet !== undefined)
                // Creating a room from a generator whose stored region is not offered skips the doomed edit and warns
                const warnings: string[] = []
                const capture = Logger.layer([
                    Logger.make(({ message }) => {
                        warnings.push(String(message))
                    }),
                ])
                yield* createRoomChannel(
                    regionClient,
                    bot.fixtures.ids.guild,
                    generator({ channelId: "5099", region: "retired-region" }),
                    "Retired Room",
                ).pipe(Effect.provide(capture))
                assert.equal(native.created.length, 1)
                assert.equal(native.edit.requests().length, editsBefore)
                assert.ok(warnings.some((line) => line.includes("not offered by Fluxer")))
                // A valid offered region still applies via the post-create edit
                const createdValid = yield* createRoomChannel(
                    regionClient,
                    bot.fixtures.ids.guild,
                    generator({ region: "eu-west" }),
                    "Valid Room",
                )
                assert.deepEqual(
                    native.edit
                        .requests()
                        .slice(editsBefore)
                        .map((request) => [segment(request.path, 2), request.body]),
                    [[createdValid.id, { rtc_region: "eu-west" }]],
                )
            }),
    )
})

test("a new room gets a controls card with five reactions, unless its generator turned it off", async () => {
    await run({ generators: [generator({ panel: true })] }, (bot, native, memory) =>
        Effect.gen(function* () {
            yield* snapshot(bot)
            yield* bot.emit("VOICE_STATE_UPDATE", voice(bot, ownerId, generatorId, "c1"))
            yield* bot.idle()
            const roomId = native.created[0]!,
                card = native.messages.requests().find((request) => segment(request.path, 2) === roomId)!
            assert.equal((card.body as { embeds: { title: string }[] }).embeds[0]!.title, "Room controls")
            assert.equal(native.addReaction.requests().length, 5)
            assert.ok(memory.rooms.get(roomId)!.panelMessageId)
            // Staff turn the card off, and the next room gets none
            yield* say(bot, adminId, "!voice generator set <#5001> panel off")
            yield* bot.idle()
            assert.equal(memory.generators.get(generatorId)!.panel, false)
            yield* bot.emit("VOICE_STATE_UPDATE", voice(bot, adminId, generatorId, "c3"))
            yield* bot.idle()
            assert.equal(native.addReaction.requests().length, 5)
        }),
    )
})

test("panel reactions apply the command's rule, the reaction goes either way and a refusal leaves one short note", async () => {
    const owned = { ...room("7001"), panelMessageId: "8001" }
    await run({ generators: [generator()], rooms: [owned] }, (bot, native, memory) =>
        Effect.gen(function* () {
            yield* snapshot(bot, [voice(bot, ownerId, "7001", "c1"), voice(bot, strangerId, "7001", "c2")])
            const guild = bot.fixtures.ids.guild
            const react = (userId: string, emoji: string) =>
                panelReaction(bot, userId, "8001", emoji).pipe(Effect.andThen(bot.idle()))
            const before = native.messages.requests().length
            // A member who owns nothing is refused in every control, with one note however often they try
            for (const emoji of [lockEmoji, hideEmoji, upEmoji, downEmoji]) yield* react(strangerId, emoji)
            assert.equal(native.edit.requests().length, 0)
            assert.equal(native.overwrite.requests().length, 0)
            assert.equal(native.removeReaction.requests().length, 4)
            // The owner toggles the lock and visibility from the card
            yield* react(ownerId, lockEmoji)
            assert.equal(entryOf(native, guild)!.deny, connect)
            yield* react(ownerId, lockEmoji)
            assert.equal(entryOf(native, guild)!.deny, "0")
            yield* react(ownerId, hideEmoji)
            assert.equal(entryOf(native, guild)!.deny, String(Permissions.ViewChannel))
            yield* react(ownerId, hideEmoji)
            assert.equal(entryOf(native, guild)!.deny, "0")
            // The limit starts at the members inside, steps by one and a step never removes it
            yield* react(ownerId, downEmoji)
            yield* react(ownerId, upEmoji)
            yield* react(ownerId, downEmoji)
            yield* react(ownerId, downEmoji)
            yield* react(ownerId, downEmoji)
            assert.deepEqual(
                native.edit
                    .requests()
                    .map((request) => (request.body as { user_limit?: number }).user_limit)
                    .filter((limit) => limit !== undefined),
                [2, 3, 2, 1, 1],
            )
            // Staff follow the room-command rule
            yield* react(adminId, upEmoji)
            assert.equal((native.edit.requests().at(-1)!.body as { user_limit: number }).user_limit, 2)
            // A claim needs the member in this room and its owner gone
            yield* react(strangerId, claimEmoji)
            assert.equal(memory.rooms.get("7001")!.ownerId, ownerId)
            yield* bot.emit("VOICE_STATE_UPDATE", voice(bot, ownerId, null, "c1"))
            yield* react(adminId, claimEmoji)
            assert.equal(memory.rooms.get("7001")!.ownerId, ownerId)
            yield* react(strangerId, claimEmoji)
            assert.equal(memory.rooms.get("7001")!.ownerId, strangerId)
            // Only refused reactions are answered, once a member while their note is there, and the notes go again
            assert.deepEqual(
                native.messages
                    .requests()
                    .slice(before)
                    .map(
                        (request) => (request.body as { allowed_mentions: { users: string[] } }).allowed_mentions.users,
                    ),
                [[strangerId], [adminId]],
            )
            yield* TestClock.adjust("15 seconds")
            yield* bot.idle()
            assert.equal(native.removeMessage.requests().length, 2)
            assert.equal(bot.failures().length, 0)
        }),
    )
})

test("DEFCON pauses panel reactions as it pauses the commands", async () => {
    await run(
        { generators: [generator()], rooms: [{ ...room("7001"), panelMessageId: "8001" }] },
        (bot, native, memory) =>
            Effect.gen(function* () {
                yield* snapshot(bot, [voice(bot, ownerId, "7001", "c1")])
                memory.setPaused(true)
                yield* panelReaction(bot, ownerId, "8001", lockEmoji)
                yield* bot.idle()
                assert.equal(native.edit.requests().length, 0)
                assert.equal(native.removeReaction.requests().length, 1)
            }),
    )
})

test("a reaction on any other message reads nothing, also before the rooms load and after a restart once they do", async () => {
    await run(
        { generators: [generator()], rooms: [{ ...room("7001"), panelMessageId: "8001" }] },
        (bot, native, memory) =>
            Effect.gen(function* () {
                const quiet = () => [bot.requests().length, memory.calls.length]
                const start = quiet()
                // Nothing is loaded until a voice event, so the card's first reaction after a restart costs nothing either
                yield* panelReaction(bot, ownerId, "8001", lockEmoji)
                yield* panelReaction(bot, ownerId, "9999", lockEmoji)
                yield* bot.idle()
                assert.deepEqual(quiet(), start)
                yield* snapshot(bot, [voice(bot, ownerId, "7001", "c1")])
                yield* bot.idle()
                const loaded = quiet()
                yield* panelReaction(bot, ownerId, "9999", lockEmoji)
                yield* bot.idle()
                assert.deepEqual(quiet(), loaded)
                // Rooms loaded from the backend bring their cards along
                yield* panelReaction(bot, ownerId, "8001", lockEmoji)
                yield* bot.idle()
                assert.equal(entryOf(native, bot.fixtures.ids.guild)!.deny, connect)
                // A reaction that is none of the card's is left alone
                const removed = native.removeReaction.requests().length
                yield* panelReaction(bot, ownerId, "8001", "\u{1F44D}")
                yield* bot.idle()
                assert.equal(native.removeReaction.requests().length, removed)
            }),
    )
})

test("!voice panel posts the card again and removes the old one, and the old card stops working", async () => {
    await run(
        { generators: [generator()], rooms: [{ ...room("7001"), panelMessageId: "8001" }] },
        (bot, native, memory) =>
            Effect.gen(function* () {
                yield* snapshot(bot, [voice(bot, ownerId, "7001", "c1")])
                yield* say(bot, strangerId, "!voice panel <#7001>")
                yield* bot.idle()
                assert.equal(native.addReaction.requests().length, 0)
                yield* say(bot, ownerId, "!voice panel")
                yield* bot.idle()
                assert.equal(native.addReaction.requests().length, 5)
                assert.notEqual(memory.rooms.get("7001")!.panelMessageId, "8001")
                assert.equal(segment(native.removeMessage.requests()[0]!.path, 4), "8001")
                yield* panelReaction(bot, ownerId, "8001", lockEmoji)
                yield* bot.idle()
                assert.equal(native.edit.requests().length, 0)
            }),
    )
})

test("website requests recheck the room and the member fresh, and a refusal reaches the member's page", async () => {
    const job = (id: string, actorId: string, operation: VoiceMemberOperation): VoiceJob => ({
        id,
        actorId,
        operation,
        state: "queued",
        createdAt: 0,
        expiresAt: 120000,
    })
    await run({ generators: [generator()], rooms: [room("7001")] }, (bot, native, memory) =>
        Effect.gen(function* () {
            yield* snapshot(bot, [voice(bot, ownerId, "7001", "c1"), voice(bot, strangerId, "7001", "c2")])
            const client = bot.client as unknown as Client,
                runtime = createVoiceRuntime(memory.store, bot.fixtures.ids.guild)
            yield* runtime.start(client)
            yield* runtime.snapshot(
                {
                    guildId: bot.fixtures.ids.guild,
                    voiceStates: [
                        { userId: ownerId, channelId: "7001", connectionId: "c1" },
                        { userId: strangerId, channelId: "7001", connectionId: "c2" },
                    ],
                } as unknown as VoiceStateSnapshot,
                bot.client.shards[0]?.sessionEpoch ?? 0,
                1,
            )
            memory.jobs.push(
                job("1", ownerId, { type: "lookup" }),
                job("2", ownerId, { type: "lock", roomId: "7001" }),
                job("3", strangerId, { type: "rename", roomId: "7001", name: "Mine now" }),
                job("4", ownerId, { type: "rename", roomId: "7001", name: "Study hall" }),
            )
            yield* processVoiceMemberPass(memory.store, runtime, bot.fixtures.ids.guild, client)
            memory.jobs.push(
                job("5", ownerId, { type: "limit", roomId: "7001", limit: 4 }),
                job("6", ownerId, { type: "region", roomId: "7001", region: "eu-west" }),
                job("7", ownerId, { type: "block", roomId: "7001", userId: ownerId }),
                job("8", ownerId, { type: "transfer", roomId: "7001", userId: adminId }),
            )
            yield* processVoiceMemberPass(memory.store, runtime, bot.fixtures.ids.guild, client)
            memory.jobs.push(job("9", ownerId, { type: "transfer", roomId: "7001", userId: strangerId }))
            yield* processVoiceMemberPass(memory.store, runtime, bot.fixtures.ids.guild, client)
            assert.deepEqual(Object.fromEntries(memory.finished), {
                "1": undefined,
                "2": undefined,
                "3": "Only the room owner or the server owner, an Administrator or a moderation staff role with Manage channels can change this room",
                "4": undefined,
                "5": undefined,
                "6": undefined,
                "7": "The room owner and NeonFlux cannot be blocked",
                "8": "They must be in your room",
                "9": undefined,
            })
            assert.equal(entryOf(native, bot.fixtures.ids.guild)!.deny, connect)
            assert.equal(memory.rooms.get("7001")!.ownerId, strangerId)
            assert.deepEqual(
                { ...memory.rooms.get("7001")!.view, observedAt: 0 },
                {
                    name: bot.fixtures.channel({ id: "7001" }).name,
                    userLimit: 4,
                    hidden: false,
                    locked: true,
                    region: "eu-west",
                    observedAt: 0,
                },
            )
            assert.equal(native.messages.requests().length, 0, "the website path posts nothing in chat")
        }).pipe(Effect.scoped),
    )
})

test("website changes made in a row share the server's reads, and only a new name reads the member's roles for the backend", async () => {
    const job = (id: string, operation: VoiceMemberOperation): VoiceJob => ({
        id,
        actorId: ownerId,
        operation,
        state: "queued",
        createdAt: 0,
        expiresAt: 120000,
    })
    await run({ generators: [generator()], rooms: [room("7001")] }, (bot, native, memory) =>
        Effect.gen(function* () {
            const guild = bot.fixtures.ids.guild,
                client = bot.client as unknown as Client,
                runtime = createVoiceRuntime(memory.store, guild)
            yield* snapshot(bot, [voice(bot, ownerId, "7001", "c1")])
            yield* runtime.start(client)
            const roles = () => native.roles.requests().length,
                members = () => native.member.requests().filter(({ path }) => segment(path, 4) === ownerId).length
            memory.jobs.push(job("1", { type: "hide", roomId: "7001" }))
            yield* processVoiceMemberPass(memory.store, runtime, guild, client)
            const [readRoles, readMember] = [roles(), members()]
            memory.jobs.push(
                job("2", { type: "show", roomId: "7001" }),
                job("3", { type: "rename", roomId: "7001", name: "Study hall" }),
            )
            yield* processVoiceMemberPass(memory.store, runtime, guild, client)
            assert.deepEqual([...memory.finished.values()], [undefined, undefined, undefined])
            assert.equal(roles(), readRoles, "changes right after each other use one read of the server")
            // The member is read fresh for each change, and once more for a new name
            assert.equal(members(), readMember * 4)
            assert.deepEqual([memory.claims.get("1"), memory.claims.get("2")], [[], []])
            assert.deepEqual(memory.claims.get("3"), [guild])
        }).pipe(Effect.scoped),
    )
})

test("a room change Fluxer cannot confirm says so and is not repeated", async () => {
    await run({ generators: [generator()], rooms: [room("7001")] }, (bot, native) =>
        Effect.gen(function* () {
            yield* snapshot(bot, [voice(bot, ownerId, "7001", "c1")])
            const failing = bot.rest.respond("PATCH /channels/:id", { status: 500, body: {} })
            yield* say(bot, ownerId, "!voice lock")
            yield* bot.idle()
            assert.equal(failing.requests().length, 1)
            assert.deepEqual(replies(native), [
                "NeonFlux could not confirm this room change, and it may have applied. Check the room before trying again",
            ])
        }),
    )
})

test("a lock or hide gives back an explicit allow for everyone, and a room without one gets none", async () => {
    for (const held of [true, false])
        await run({ generators: [generator()], rooms: [room("7001")] }, (bot, native, memory) =>
            Effect.gen(function* () {
                const guild = bot.fixtures.ids.guild
                yield* snapshot(bot, [voice(bot, ownerId, "7001", "c1")])
                const allow = held ? String(Permissions.Connect | Permissions.ViewChannel) : "0"
                native.overwriteState.set("7001", [{ id: guild, type: 0, allow, deny: "0" }])
                const send = (content: string) => say(bot, ownerId, content).pipe(Effect.andThen(bot.idle()))
                yield* send("!voice lock")
                assert.equal(entryOf(native, guild)!.deny, connect)
                assert.equal(entryOf(native, guild)!.allow, held ? String(Permissions.ViewChannel) : "0")
                assert.equal(memory.rooms.get("7001")!.heldAllow, held ? connect : undefined)
                yield* send("!voice hide")
                assert.equal(entryOf(native, guild)!.allow, "0")
                assert.equal(memory.rooms.get("7001")!.heldAllow, held ? access : undefined)
                yield* send("!voice show")
                assert.equal(entryOf(native, guild)!.allow, held ? String(Permissions.ViewChannel) : "0")
                assert.equal(memory.rooms.get("7001")!.heldAllow, held ? connect : undefined)
                assert.equal(entryOf(native, guild)!.deny, connect, "show keeps the lock")
                yield* send("!voice unlock")
                assert.deepEqual([entryOf(native, guild)!.allow, entryOf(native, guild)!.deny], [allow, "0"])
                assert.equal(memory.rooms.get("7001")!.heldAllow, undefined)
                // A second round starts clean, so nothing comes back twice
                yield* send("!voice unlock")
                assert.deepEqual([entryOf(native, guild)!.allow, entryOf(native, guild)!.deny], [allow, "0"])
            }),
        )
})

test("another bot in the room cannot claim it from the card", async () => {
    const otherBot = "6030"
    await run(
        { generators: [generator()], rooms: [{ ...room("7001"), panelMessageId: "8001" }] },
        (bot, native, memory) =>
            Effect.gen(function* () {
                bot.rest.respond(`GET /guilds/:id/members/${otherBot}`, {
                    body: bot.fixtures.member({ user: bot.fixtures.user({ id: otherBot, bot: true }), roles: [] }),
                })
                yield* snapshot(bot, [voice(bot, otherBot, "7001", "c2")])
                yield* panelReaction(bot, otherBot, "8001", claimEmoji)
                yield* bot.idle()
                assert.equal(memory.rooms.get("7001")!.ownerId, ownerId)
                assert.equal(native.removeReaction.requests().length, 1)
            }),
    )
})

test("website requests and panel reactions refuse a timed-out member, and a request that could not be reported is never repeated", async () => {
    const job = (id: string, actorId: string, operation: VoiceMemberOperation): VoiceJob => ({
        id,
        actorId,
        operation,
        state: "queued",
        createdAt: 0,
        expiresAt: 120000,
    })
    await run(
        { generators: [generator()], rooms: [{ ...room("7001"), panelMessageId: "8001" }] },
        (bot, native, memory) =>
            Effect.gen(function* () {
                yield* snapshot(bot, [voice(bot, ownerId, "7001", "c1"), voice(bot, strangerId, "7001", "c2")])
                const client = bot.client as unknown as Client,
                    runtime = createVoiceRuntime(memory.store, bot.fixtures.ids.guild)
                yield* runtime.start(client)
                yield* runtime.snapshot(
                    {
                        guildId: bot.fixtures.ids.guild,
                        voiceStates: [
                            { userId: ownerId, channelId: "7001", connectionId: "c1" },
                            { userId: strangerId, channelId: "7001", connectionId: "c2" },
                        ],
                    } as unknown as VoiceStateSnapshot,
                    bot.client.shards[0]?.sessionEpoch ?? 0,
                    1,
                )
                const pass = processVoiceMemberPass(memory.store, runtime, bot.fixtures.ids.guild, client)
                native.timedOut.add(ownerId)
                memory.jobs.push(
                    job("1", ownerId, { type: "rename", roomId: "7001", name: "Blocked" }),
                    job("2", ownerId, { type: "transfer", roomId: "7001", userId: strangerId }),
                )
                yield* pass
                yield* panelReaction(bot, ownerId, "8001", upEmoji)
                yield* bot.idle()
                const refusal = "You cannot change a voice room while you are timed out"
                assert.deepEqual(Object.fromEntries(memory.finished), { "1": refusal, "2": refusal })
                assert.equal(native.edit.requests().length, 0)
                assert.equal(memory.rooms.get("7001")!.ownerId, ownerId)
                native.timedOut.delete(ownerId)
                // The change lands and its report fails. The next pass finds the same request and does not act again
                memory.setFinishFails(true)
                memory.jobs.push(job("3", ownerId, { type: "rename", roomId: "7001", name: "Study hall" }))
                yield* pass
                memory.setFinishFails(false)
                memory.jobs.push(job("3", ownerId, { type: "rename", roomId: "7001", name: "Study hall" }))
                yield* pass
                assert.equal(native.edit.requests().length, 1)
                assert.equal(memory.finished.has("3"), false)
                // The member's fresh roles reach the backend's automod check
                assert.deepEqual(memory.claims.get("3"), [bot.fixtures.ids.guild])
            }).pipe(Effect.scoped),
    )
})

test("unlock takes back only the Connect the lock gave, and leaves grants that were there before", async () => {
    const guild = createFixtures().ids.guild
    const earlierConnect = "6040",
        viewer = "6041",
        allowedLater = "6042"
    await run({ generators: [generator()], rooms: [room("7001")] }, (bot, native, memory) =>
        Effect.gen(function* () {
            yield* snapshot(bot, [
                voice(bot, ownerId, "7001", "c1"),
                voice(bot, strangerId, "7001", "c2"),
                voice(bot, earlierConnect, "7001", "c3"),
                voice(bot, viewer, "7001", "c4"),
                voice(bot, allowedLater, "7001", "c5"),
            ])
            const view = String(Permissions.ViewChannel)
            native.overwriteState.set("7001", [
                // A grant someone gave by hand, and one for a member who has left
                { id: earlierConnect, type: 1, allow: connect, deny: "0" },
                { id: "6043", type: 1, allow: connect, deny: "0" },
                { id: viewer, type: 1, allow: view, deny: "0" },
            ])
            const send = (content: string) => say(bot, ownerId, content).pipe(Effect.andThen(bot.idle()))
            yield* send("!voice lock")
            assert.deepEqual(memory.rooms.get("7001")!.lockGrants, [strangerId, viewer, allowedLater])
            assert.equal(entryOf(native, strangerId)!.allow, connect)
            assert.equal(entryOf(native, viewer)!.allow, access)
            yield* send(`!voice allow <@${allowedLater}>`)
            assert.deepEqual(memory.rooms.get("7001")!.lockGrants, [strangerId, viewer])
            yield* send("!voice unlock")
            assert.equal(entryOf(native, guild)!.deny, "0")
            assert.equal(entryOf(native, strangerId), undefined, "the lock's own grant goes")
            assert.equal(entryOf(native, viewer)!.allow, view, "the lock's Connect goes and the rest stays")
            assert.equal(entryOf(native, earlierConnect)!.allow, connect, "a grant from before stays")
            assert.equal(entryOf(native, "6043")!.allow, connect, "so does one of a member who left")
            assert.equal(entryOf(native, allowedLater)!.allow, access, "an allowed member keeps access")
            assert.equal(memory.rooms.get("7001")!.lockGrants, undefined)
        }),
    )
})

test("a jailed member cannot change a room, be let in, take a room or get access from a lock", async () => {
    const guild = createFixtures().ids.guild,
        job = (id: string, actorId: string, operation: VoiceMemberOperation): VoiceJob => ({
            id,
            actorId,
            operation,
            state: "queued",
            createdAt: 0,
            expiresAt: 120000,
        })
    const jailedOwner = "6050",
        jailedGuest = "6051"
    // The guest's jail has an unknown outcome, which the command gate treats as jailed too
    rememberJail(guild, defaultJailSettings(), [jailedOwner], [jailedOwner, jailedGuest])
    try {
        await run(
            {
                generators: [generator()],
                rooms: [{ ...room("7001", jailedOwner), panelMessageId: "8001" }, room("7002", ownerId)],
            },
            (bot, native, memory) =>
                Effect.gen(function* () {
                    const states = [
                        { userId: jailedOwner, channelId: "7001", connectionId: "c1" },
                        { userId: strangerId, channelId: "7002", connectionId: "c2" },
                        { userId: ownerId, channelId: "7002", connectionId: "c3" },
                        { userId: jailedGuest, channelId: "7002", connectionId: "c4" },
                    ]
                    yield* snapshot(bot, [
                        voice(bot, jailedOwner, "7001", "c1"),
                        voice(bot, strangerId, "7002", "c2"),
                        voice(bot, ownerId, "7002", "c3"),
                        voice(bot, jailedGuest, "7002", "c4"),
                    ])
                    const client = bot.client as unknown as Client,
                        runtime = createVoiceRuntime(memory.store, guild)
                    yield* runtime.start(client)
                    yield* runtime.snapshot(
                        { guildId: guild, voiceStates: states } as unknown as VoiceStateSnapshot,
                        bot.client.shards[0]?.sessionEpoch ?? 0,
                        1,
                    )
                    memory.jobs.push(
                        job("1", jailedOwner, { type: "rename", roomId: "7001", name: "Any text at all" }),
                        job("2", jailedOwner, { type: "transfer", roomId: "7001", userId: strangerId }),
                    )
                    yield* processVoiceMemberPass(memory.store, runtime, guild, client)
                    yield* panelReaction(bot, jailedOwner, "8001", lockEmoji)
                    yield* bot.idle()
                    const refusal = "You cannot change a voice room while you are jailed"
                    assert.deepEqual(Object.fromEntries(memory.finished), { "1": refusal, "2": refusal })
                    assert.equal(native.edit.requests().length, 0)
                    assert.equal(memory.rooms.get("7001")!.ownerId, jailedOwner)
                    const send = (content: string) => say(bot, ownerId, content).pipe(Effect.andThen(bot.idle()))
                    yield* send(`!voice allow <@${jailedGuest}>`)
                    yield* send(`!voice transfer <@${jailedGuest}>`)
                    assert.equal(entryOf(native, jailedGuest, "7002"), undefined)
                    assert.equal(memory.rooms.get("7002")!.ownerId, ownerId)
                    assert.deepEqual(replies(native), [
                        "A jailed member cannot be let into a voice room",
                        "A jailed member cannot own a temporary voice room",
                    ])
                    yield* send("!voice lock")
                    assert.equal(entryOf(native, jailedGuest, "7002"), undefined)
                    assert.equal(entryOf(native, strangerId, "7002")!.allow, connect)
                }).pipe(Effect.scoped),
        )
    } finally {
        forgetJail(guild)
    }
})

test("!voice generator attach and !voice generator add #channel attach existing voice channels without creating or deleting channels", async () => {
    await run({ generators: [generator()], rooms: [room("7001", ownerId)] }, (bot, native, memory) =>
        Effect.gen(function* () {
            const existingId = "5050",
                secondId = "5051",
                textId = "5052",
                otherGuildVoiceId = "5053"
            bot.rest.respond("GET /channels/5050", {
                body: bot.fixtures.channel({ id: existingId, type: 2, name: "Lobby", parent_id: categoryId }),
            })
            bot.rest.respond("GET /channels/5051", {
                body: bot.fixtures.channel({ id: secondId, type: 2, name: "Lounge", parent_id: categoryId }),
            })
            bot.rest.respond("GET /channels/5052", {
                body: bot.fixtures.channel({ id: textId, type: 0, name: "general" }),
            })
            bot.rest.respond("GET /channels/5053", {
                body: bot.fixtures.channel({
                    id: otherGuildVoiceId,
                    guild_id: "999999999999999999",
                    type: 2,
                    name: "Elsewhere",
                }),
            })
            const send = (content: string) => say(bot, serverOwnerId, content).pipe(Effect.andThen(bot.idle()))
            // Attach inherits existing parentId as default category and creates no channel
            yield* send(`!voice generator attach <#${existingId}>`)
            assert.equal(native.create.requests().length, 0)
            assert.equal(native.remove.requests().length, 0)
            assert.equal(memory.generators.get(existingId)?.categoryId, categoryId)
            assert.match(
                replies(native).at(-1)!,
                new RegExp(`^Room generator ready\nMembers who join <#${existingId}> get`),
            )
            // !voice generator add <#id> none attaches with null category override
            yield* send(`!voice generator add <#${secondId}> none`)
            assert.equal(native.create.requests().length, 0)
            assert.equal(memory.generators.get(secondId)?.categoryId, null)
            // Refuses already-a-generator, live temporary room, non-voice channel and other-server channel
            yield* send(`!voice generator attach <#${generatorId}>`)
            assert.match(replies(native).at(-1)!, /already a generator/)
            yield* send("!voice generator attach <#7001>")
            assert.match(replies(native).at(-1)!, /live temporary voice room/)
            yield* send(`!voice generator attach <#${textId}>`)
            assert.equal(replies(native).at(-1), "Choose a voice channel of this server")
            yield* send(`!voice generator attach <#${otherGuildVoiceId}>`)
            assert.equal(replies(native).at(-1), "Choose a voice channel of this server")
            assert.equal(native.create.requests().length, 0)
            assert.equal(native.remove.requests().length, 0)
        }),
    )
})

test("attaching an existing voice channel never deletes it when saving fails, in chat or from the dashboard", async () => {
    const failId = "5060",
        textId = "5061"
    await run({ generators: [], rooms: [] }, (bot, native, memory) =>
        Effect.gen(function* () {
            bot.rest.respond(`GET /channels/${failId}`, {
                body: bot.fixtures.channel({ id: failId, type: 2, name: "Keep me", parent_id: null }),
            })
            bot.rest.respond(`GET /channels/${textId}`, {
                body: bot.fixtures.channel({ id: textId, type: 0, name: "text" }),
            })
            // Force store.manage to fail on save
            const originalManage = memory.store.manage
            memory.store.manage = () => Effect.fail(new VoiceStoreError({ operation: "manage", status: 500 }))
            yield* say(bot, serverOwnerId, `!voice generator attach <#${failId}>`).pipe(Effect.andThen(bot.idle()))
            assert.equal(native.create.requests().length, 0)
            assert.equal(native.remove.requests().length, 0)
            assert.match(replies(native).at(-1)!, /unavailable right now/)
            memory.store.manage = originalManage
            // Dashboard prepareVoiceDashboardJob attaches existing voice channel with no-op undo and refuses non-voice
            const attachJob = (existingChannelId: string): DashboardConfigurationReadyJob => ({
                id: "job_attach",
                actorId: serverOwnerId,
                family: "voice",
                expectedConfigRevision: 1,
                operation: {
                    type: "generator-add",
                    existingChannelId,
                    channelName: "Keep me",
                    categoryId: null,
                    template: "{owner}'s room",
                    userLimit: null,
                    region: null,
                },
                state: "queued",
                createdAt: 0,
                expiresAt: 120000,
                native: {},
            })
            const prepared = yield* prepareVoiceDashboardJob(
                bot.client as unknown as Client,
                bot.fixtures.ids.guild,
                attachJob(failId),
            )
            assert.deepEqual(prepared?.context, { originServerId: bot.fixtures.ids.guild, channelId: failId })
            yield* prepared!.undo
            assert.equal(native.create.requests().length, 0)
            assert.equal(native.remove.requests().length, 0)
            const bad = yield* Effect.exit(
                prepareVoiceDashboardJob(bot.client as unknown as Client, bot.fixtures.ids.guild, attachJob(textId)),
            )
            assert.ok(Exit.isFailure(bad))
            const failure = bad.cause.reasons.find((reason) => reason._tag === "Fail")
            assert.ok(failure?._tag === "Fail" && failure.error instanceof VoiceDashboardError)
        }),
    )
})
