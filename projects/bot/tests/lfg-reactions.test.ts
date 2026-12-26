import assert from "node:assert/strict"
import test from "node:test"
import type {
    LfgGroup,
    LfgManageRequest,
    LfgManageResult,
    LfgOperation,
    LfgQueryResult,
    LfgSettings,
} from "@neonflux/contracts/lfg"
import type { VoiceGenerator, VoiceRoom } from "@neonflux/contracts/voice"
import { Permissions, type Client } from "@neontechspace/fluxerly/effect"
import { createFixtures, createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Effect, Redacted, type Scope, type Types } from "effect"
import { TestClock } from "effect/testing"
import { createBotOptions } from "../src/bot.ts"
import { forgetJail, holdJailed, rememberJail } from "../src/jail-memory.ts"
import { handleLfgCardReaction, lfgCardIndex, lfgJoinEmoji } from "../src/lfg-reactions.ts"
import type { LfgStore } from "../src/lfg-store.ts"
import { startLfgWorker } from "../src/lfg-worker.ts"
import type { VoiceStore } from "../src/voice-store.ts"
import { voiceRuntimes } from "../src/voice-worker.ts"

const token = Redacted.make("synthetic-lfg-reaction-token")
const nowMs = Date.parse("2026-06-01T12:00:00.000Z")
const joinedAt = "2026-01-01T00:00:00.000Z"
const generatorId = "5001",
    categoryId = "5002",
    lfgChannelId = "5003",
    otherChannelId = "5004",
    hostId = "6001",
    aliceId = "6002",
    bobId = "6003",
    timedOutId = "6004",
    otherBotId = "6005",
    hiddenId = "6006",
    serverOwnerId = "6009"

const generator: VoiceGenerator = {
    channelId: generatorId,
    categoryId,
    template: "{owner}'s room",
    userLimit: null,
    region: null,
    revision: 1,
    createdAt: 0,
    updatedAt: 0,
}
const settings: LfgSettings = {
    enabled: true,
    channelId: lfgChannelId,
    generatorChannelId: generatorId,
    expiryMinutes: 60,
    maxSize: 10,
    memberGroups: 1,
    serverGroups: 20,
}

function lfgMemory(options: { refuseIneligible?: Set<string> } = {}) {
    const groups = new Map<number, Types.Mutable<LfgGroup>>(),
        queries: string[] = [],
        manageCalls: LfgManageRequest[] = [],
        operations: LfgOperation[] = [],
        rooms: VoiceRoom[] = []
    let next = 1
    const copy = (group: LfgGroup) => ({ ...group, memberIds: [...group.memberIds] })
    const store: LfgStore = {
        query: (input) =>
            Effect.sync((): LfgQueryResult => {
                queries.push(input.operation.type)
                return input.operation.type === "list"
                    ? {
                          type: "groups",
                          revision: 1,
                          settings: { ...settings },
                          groups: [...groups.values()].map(copy),
                      }
                    : {
                          type: "start",
                          group: groups.has(input.operation.groupNo)
                              ? copy(groups.get(input.operation.groupNo)!)
                              : null,
                          generator: { ...generator },
                      }
            }),
        manage: (input) =>
            Effect.sync((): LfgManageResult => {
                manageCalls.push(input)
                const op = input.operation,
                    who = input.actor.userId
                operations.push(op)
                if (op.type === "settings")
                    return { type: "settings", revision: 2, settings: { ...settings, ...op.patch } }
                if (op.type === "create") {
                    const group: LfgGroup = {
                        groupNo: next++,
                        hostId: who,
                        activity: op.activity,
                        size: op.size,
                        ...(op.note ? { note: op.note } : {}),
                        ...(op.startsInMinutes ? { startsAt: nowMs + op.startsInMinutes * 60000 } : {}),
                        channelId: lfgChannelId,
                        messageId: null,
                        memberIds: [who],
                        expiresAt: nowMs + 3600000,
                        createdAt: nowMs,
                    }
                    groups.set(group.groupNo, group)
                    return { type: "group", group: copy(group) }
                }
                const group = groups.get(op.groupNo)
                if (!group) return { type: "refused", reason: "missing" }
                if (op.type === "card") group.messageId = op.messageId
                if (op.type === "join") {
                    if (options.refuseIneligible?.has(who)) return { type: "refused", reason: "ineligible" }
                    if (group.hostId === who || group.memberIds.includes(who))
                        return { type: "refused", reason: "joined" }
                    if (group.memberIds.length >= group.size) return { type: "refused", reason: "full" }
                    group.memberIds.push(who)
                }
                if (op.type === "leave") {
                    if (group.hostId === who) return { type: "refused", reason: "host" }
                    if (!group.memberIds.includes(who)) return { type: "refused", reason: "not-joined" }
                    group.memberIds = group.memberIds.filter((id) => id !== who)
                }
                if (op.type === "cancel") {
                    if (group.hostId !== who && !input.managerAuthorized)
                        return { type: "refused", reason: "permission" }
                    groups.delete(op.groupNo)
                    return { type: "closed", group: copy(group) }
                }
                if (op.type === "start") {
                    if (group.hostId !== who && !input.managerAuthorized && group.memberIds.length < group.size)
                        return { type: "refused", reason: "permission" }
                    const room = {
                        channelId: op.channelId,
                        ownerId: group.hostId,
                        generatorChannelId: generatorId,
                        createdAt: nowMs,
                    }
                    rooms.push(room)
                    groups.delete(op.groupNo)
                    return { type: "started", group: copy(group), room, created: true }
                }
                return { type: "group", group: copy(group) }
            }),
        work: () =>
            Effect.sync(() => {
                const due = [...groups.values()].map(copy)
                groups.clear()
                return { groups: due }
            }),
    }
    return { store, groups, queries, manageCalls, operations, rooms }
}

const voiceStore = (rooms: readonly VoiceRoom[]): VoiceStore => ({
    query: () => Effect.sync(() => ({ type: "state", generators: [generator], rooms: [...rooms] })),
    manage: () => Effect.die("unused"),
    rooms: (input) => Effect.succeed({ type: "forgotten", room: input.operation.type === "forget", generator: false }),
    memberReady: () => Effect.die("unused"),
    memberStart: () => Effect.die("unused"),
    memberFinish: () => Effect.die("unused"),
})

type Bot = Effect.Success<ReturnType<typeof createTestBot>>
const segment = (path: string, index: number) => path.split("/")[index]!

type PlatformOptions = {
    denySeed?: boolean
    /** Who holds ✅ on every message, beside the bot */
    reactors?: readonly string[]
    /** The bot's permissions, Administrator without them */
    botPermissions?: bigint
}
function platform(bot: Bot, options: PlatformOptions = {}) {
    const f = bot.fixtures
    const botRole = f.role({
        position: 20,
        permissions: (options.botPermissions ?? Permissions.Administrator).toString(),
    })
    const reactors = options.reactors ?? []
    bot.rest.respond("GET /channels/:id/messages/:id", (request) => ({
        body: f.message({
            id: segment(request.path, 4),
            channel_id: segment(request.path, 2),
            author: f.botUser(),
            reactions: [{ emoji: { id: null, name: lfgJoinEmoji }, count: reactors.length + 1, me: true }],
        }),
    }))
    bot.rest.respond((request) => request.method === "GET" && new URL(request.url).pathname.endsWith("/users"), {
        body: {
            items: [f.ids.bot, ...reactors]
                .sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1))
                .map((id) => f.user({ id, ...(id === f.ids.bot || id === otherBotId ? { bot: true } : {}) })),
            has_more: false,
            next_after: null,
        },
    })
    const everyoneRole = f.role({
        id: f.ids.guild,
        permissions: (Permissions.ViewChannel | Permissions.ReadMessageHistory).toString(),
    })
    const roles = [everyoneRole, botRole]
    bot.rest.respond("GET /guilds/:id", { body: f.guild({ owner_id: serverOwnerId }) })
    bot.rest.respond("GET /guilds/:id/roles", { body: roles })
    bot.rest.respond("GET /guilds/:id/members/:id", (request) => {
        const userId = segment(request.path, 4)
        return {
            body: f.member({
                user:
                    userId === f.ids.bot
                        ? f.botUser()
                        : f.user({ id: userId, ...(userId === otherBotId ? { bot: true } : {}) }),
                roles: userId === f.ids.bot ? [botRole.id] : [],
                joined_at: joinedAt,
                communication_disabled_until: userId === timedOutId ? new Date(nowMs + 60000).toISOString() : null,
            }),
        }
    })
    bot.rest.respond("GET /channels/:id", (request) => {
        const id = segment(request.path, 2)
        return {
            body: f.channel({
                id,
                type: id === lfgChannelId || id === otherChannelId || id === f.ids.channel ? 0 : 2,
                permission_overwrites:
                    id === lfgChannelId
                        ? [{ id: hiddenId, type: 1, allow: "0", deny: Permissions.ViewChannel.toString() }]
                        : [],
            }),
        }
    })
    const create = bot.rest.respond(`POST /guilds/${f.ids.guild}/channels`, (request) => ({
        body: f.channel({ id: "7001", type: 2, name: (request.body as { name: string }).name, parent_id: categoryId }),
    }))
    const remove = bot.rest.respond("DELETE /channels/:id/messages/:id", { status: 204 })
    const overwrite = bot.rest.respond("PUT /channels/:id/permissions/:id", { status: 204 })
    const messages = bot.rest.respond("POST /channels/:id/messages", (request) => ({
        body: f.message({ id: f.nextId(), channel_id: segment(request.path, 2), author: f.botUser() }),
    }))
    const edits = bot.rest.respond("PATCH /channels/:id/messages/:id", (request) => ({
        body: f.message({ id: segment(request.path, 4), channel_id: segment(request.path, 2), author: f.botUser() }),
    }))
    const seeds = bot.rest.respond(
        "PUT /channels/:id/messages/:id/reactions/:emoji/@me",
        options.denySeed
            ? { status: 403, body: { code: "MISSING_PERMISSIONS", message: "Missing AddReactions" } }
            : { status: 204 },
    )
    const reactionRemovals = bot.rest.respond("DELETE /channels/:id/messages/:id/reactions/:emoji/:userId", {
        status: 204,
    })
    const sent = (channelId: string) =>
        messages
            .requests()
            .filter((request) => segment(request.path, 2) === channelId)
            .map((request) => request.body as { content: string; allowed_mentions: unknown })
    return { create, remove, overwrite, messages, edits, seeds, reactionRemovals, sent, roles }
}

const say = (bot: Bot, userId: string, content: string) =>
    bot
        .emit("MESSAGE_CREATE", bot.fixtures.message({ content, author: bot.fixtures.user({ id: userId }) }))
        .pipe(Effect.andThen(bot.idle()))

function run(
    memory: ReturnType<typeof lfgMemory>,
    body: (
        bot: Bot,
        native: ReturnType<typeof platform>,
        react: (
            messageId: string,
            channelId: string,
            userId: string,
            added: boolean,
            emoji?: string,
        ) => Effect.Effect<void, unknown>,
    ) => Effect.Effect<void, unknown, Scope.Scope>,
    platformOptions: PlatformOptions = {},
) {
    const f = createFixtures()
    return Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(nowMs)
                const bot = yield* createTestBot(
                    createBotOptions(
                        { token, serverId: f.ids.guild },
                        { voice: voiceStore(memory.rooms), lfg: memory.store },
                    ),
                )
                const native = platform(bot, platformOptions)
                yield* bot.ready()
                yield* bot.emit("GUILD_CREATE", bot.fixtures.guildCreate({ roles: native.roles, voice_states: [] }))
                const rooms = voiceRuntimes.get(f.ids.guild)!
                const react = (
                    messageId: string,
                    channelId: string,
                    userId: string,
                    added: boolean,
                    emoji = lfgJoinEmoji,
                ) =>
                    handleLfgCardReaction(
                        memory.store,
                        rooms,
                        f.ids.guild,
                        bot.client as unknown as Client,
                        { id: messageId, channelId, guildId: f.ids.guild, userId, emoji: { name: emoji } },
                        added,
                    )
                yield* body(bot, native, react)
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
}

test("LFG card seeds ✅, reaction join updates card, removing ✅ leaves, and last reaction auto-starts voice room", async () => {
    const memory = lfgMemory()
    await run(memory, (bot, native, react) =>
        Effect.gen(function* () {
            yield* say(bot, hostId, '!lfg "Deep Rock" 3')
            const cardId = memory.groups.get(1)!.messageId!
            assert.ok(cardId)
            // Card seeded with ✅
            assert.equal(native.seeds.requests().length, 1)
            assert.equal(decodeURIComponent(segment(native.seeds.requests()[0]!.path, 6)), lfgJoinEmoji)

            // Alice reacts ✅ -> joins & card updates to 2 of 3
            yield* react(cardId, lfgChannelId, aliceId, true)
            assert.deepEqual(memory.groups.get(1)!.memberIds, [hostId, aliceId])
            assert.match((native.edits.requests().at(-1)!.body as { content: string }).content, /2 of 3/)
            // Member context was supplied for backend verification/timeout checks
            const joinCall = memory.manageCalls.find((call) => call.operation.type === "join")!
            assert.equal(joinCall.member?.userId, aliceId)
            assert.equal(joinCall.member?.canView, true)
            assert.equal(joinCall.member?.canReadHistory, true)

            // Alice removes ✅ -> leaves & card updates back to 1 of 3
            yield* react(cardId, lfgChannelId, aliceId, false)
            assert.deepEqual(memory.groups.get(1)!.memberIds, [hostId])
            assert.match((native.edits.requests().at(-1)!.body as { content: string }).content, /1 of 3/)

            // Alice and Bob react ✅ -> fills group (3 of 3) & triggers exact voice room start + mention flow
            yield* react(cardId, lfgChannelId, aliceId, true)
            yield* react(cardId, lfgChannelId, bobId, true)
            assert.equal(memory.groups.size, 0)
            assert.equal(native.create.requests().length, 1)
            assert.deepEqual(native.create.requests()[0]!.body, {
                type: 2,
                name: "Deep Rock",
                parent_id: categoryId,
                user_limit: 0,
            })
            assert.deepEqual(memory.rooms, [
                { channelId: "7001", ownerId: hostId, generatorChannelId: generatorId, createdAt: nowMs },
            ])
            const callout = native.sent(lfgChannelId).find((message) => message.content.includes("is ready"))
            assert.deepEqual(callout && [callout.content, callout.allowed_mentions], [
                `<@${hostId}> <@${aliceId}> <@${bobId}> Your group for Deep Rock is ready in <#7001>`,
                { parse: [], users: [hostId, aliceId, bobId], roles: [], replied_user: false },
            ])
            assert.match((native.edits.requests().at(-1)!.body as { content: string }).content, /Started in <#7001>$/)

            // Card was evicted from index when group started
            assert.equal(lfgCardIndex(bot.client as unknown as Client, bot.fixtures.ids.guild).get(cardId), undefined)
        }),
    )
})

test("the card ends with everyone who joined at the same moment, even when an earlier answer comes back late", async () => {
    const memory = lfgMemory(),
        { manage } = memory.store
    memory.store.manage = (input) =>
        manage(input).pipe(
            Effect.tap(() =>
                input.operation.type === "join" && input.actor.userId === aliceId
                    ? Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 30)))
                    : Effect.void,
            ),
        )
    await run(memory, (bot, native, react) =>
        Effect.gen(function* () {
            yield* say(bot, hostId, '!lfg "Deep Rock" 5')
            const cardId = memory.groups.get(1)!.messageId!
            yield* Effect.all([react(cardId, lfgChannelId, aliceId, true), react(cardId, lfgChannelId, bobId, true)], {
                concurrency: 2,
            })
            assert.deepEqual(memory.groups.get(1)!.memberIds, [hostId, aliceId, bobId])
            assert.match((native.edits.requests().at(-1)!.body as { content: string }).content, /3 of 5/)
        }),
    )
})

test("missing AddReactions never breaks LFG group posting", async () => {
    const memory = lfgMemory()
    await run(
        memory,
        (bot, native) =>
            Effect.gen(function* () {
                yield* say(bot, hostId, '!lfg "Deep Rock" 3')
                assert.equal(memory.groups.size, 1)
                assert.ok(memory.groups.get(1)!.messageId)
                assert.equal(native.seeds.requests().length, 1)
                assert.ok(
                    native
                        .sent(bot.fixtures.ids.channel)
                        .some((reply) => reply.content.startsWith("Group #1 posted in <#5003>")),
                )
            }),
        { denySeed: true },
    )
})

test("host, already-joined, ineligible and bot reactions are handled safely without kicking joined members", async () => {
    const memory = lfgMemory({ refuseIneligible: new Set([bobId]) })
    await run(memory, (bot, native, react) =>
        Effect.gen(function* () {
            yield* say(bot, hostId, '!lfg "Deep Rock" 4')
            const cardId = memory.groups.get(1)!.messageId!

            // Host clicks ✅ -> refused, host's ✅ quietly removed, resulting REMOVE makes zero backend calls
            const opsBeforeHost = memory.operations.length
            yield* react(cardId, lfgChannelId, hostId, true)
            assert.deepEqual(memory.groups.get(1)!.memberIds, [hostId])
            assert.equal(native.reactionRemovals.requests().length, 1)
            assert.equal(segment(native.reactionRemovals.requests()[0]!.path, 7), hostId)
            const opsAfterHostAdd = memory.operations.length
            assert.equal(opsAfterHostAdd, opsBeforeHost + 1)
            yield* react(cardId, lfgChannelId, hostId, false)
            assert.equal(memory.operations.length, opsAfterHostAdd)

            // Alice joins by command, then clicks ✅ -> refused & ✅ removed, suppressed REMOVE keeps Alice in group!
            yield* say(bot, aliceId, "!lfg join 1")
            assert.deepEqual(memory.groups.get(1)!.memberIds, [hostId, aliceId])
            const removalsBeforeAlice = native.reactionRemovals.requests().length
            yield* react(cardId, lfgChannelId, aliceId, true)
            assert.equal(native.reactionRemovals.requests().length, removalsBeforeAlice + 1)
            yield* react(cardId, lfgChannelId, aliceId, false)
            assert.deepEqual(memory.groups.get(1)!.memberIds, [hostId, aliceId])

            // Timed-out member, hidden member (no ViewChannel), jailed member, and backend-ineligible member (unverified)
            const removalsBeforeIneligible = native.reactionRemovals.requests().length
            yield* react(cardId, lfgChannelId, timedOutId, true)
            yield* react(cardId, lfgChannelId, hiddenId, true)
            yield* react(cardId, lfgChannelId, bobId, true)
            rememberJail(bot.fixtures.ids.guild, { enabled: true, channelId: null, roleId: null }, [], [])
            holdJailed(bot.fixtures.ids.guild, "6007")
            try {
                yield* react(cardId, lfgChannelId, "6007", true)
            } finally {
                forgetJail(bot.fixtures.ids.guild)
            }
            assert.deepEqual(memory.groups.get(1)!.memberIds, [hostId, aliceId])
            assert.equal(native.reactionRemovals.requests().length, removalsBeforeIneligible + 4)
            // Everyone refused reads why under the card, except someone who cannot see the channel
            const notes = () => native.sent(lfgChannelId).filter((message) => /^<@\d+> /.test(message.content))
            assert.deepEqual(
                notes().map((note) => (note.allowed_mentions as { users: string[] }).users),
                [[hostId], [aliceId], [timedOutId], [bobId], ["6007"]],
            )
            // A second try while the note is still there adds none, and the notes go after 15 seconds
            yield* react(cardId, lfgChannelId, bobId, true)
            assert.equal(notes().length, 5)
            yield* TestClock.adjust("15 seconds")
            yield* bot.idle()
            assert.equal(native.remove.requests().length, 5)

            // Self and other bots are ignored silently (no join, no reaction removal)
            const removalsBeforeBots = native.reactionRemovals.requests().length
            const opsBeforeBots = memory.operations.length
            yield* react(cardId, lfgChannelId, bot.fixtures.ids.bot, true)
            yield* react(cardId, lfgChannelId, otherBotId, true)
            assert.equal(native.reactionRemovals.requests().length, removalsBeforeBots)
            assert.equal(memory.operations.length, opsBeforeBots)
        }),
    )
})

test("unrelated messages and non-✅ emojis make zero backend calls, and cancel/expiry evict the index", async () => {
    const memory = lfgMemory()
    await run(memory, (bot, _native, react) =>
        Effect.gen(function* () {
            yield* say(bot, hostId, '!lfg "Deep Rock" 3')
            yield* say(bot, hostId, "!lfg list")
            const cardId = memory.groups.get(1)!.messageId!
            const queriesBefore = memory.queries.length
            const opsBefore = memory.operations.length

            // Non-✅ emoji on the card and anywhere else: zero backend calls
            yield* react(cardId, lfgChannelId, aliceId, true, "🔥")
            yield* react("999999", otherChannelId, aliceId, true, "👍")
            // ✅ on unrelated messages in other channels and in the LFG channel (after index is synced): zero backend calls
            yield* react("999991", otherChannelId, aliceId, true, lfgJoinEmoji)
            yield* react("999992", lfgChannelId, aliceId, true, lfgJoinEmoji)
            yield* react("999993", lfgChannelId, aliceId, false, lfgJoinEmoji)
            assert.equal(memory.queries.length, queriesBefore)
            assert.equal(memory.operations.length, opsBefore)

            // Cancelling removes card from index
            yield* say(bot, hostId, "!lfg cancel 1")
            assert.equal(lfgCardIndex(bot.client as unknown as Client, bot.fixtures.ids.guild).get(cardId), undefined)

            // Expiring via worker removes card from index
            yield* say(bot, hostId, '!lfg "Chess" 2')
            const secondCardId = memory.groups.get(2)!.messageId!
            assert.ok(lfgCardIndex(bot.client as unknown as Client, bot.fixtures.ids.guild).get(secondCardId))
            const worker = yield* startLfgWorker(memory.store, bot.fixtures.ids.guild, bot.client as unknown as Client)
            yield* worker.notify()
            yield* bot.idle()
            assert.equal(
                lfgCardIndex(bot.client as unknown as Client, bot.fixtures.ids.guild).get(secondCardId),
                undefined,
            )
        }),
    )
})

test("a start discovers an existing open group once and skips unrelated messages afterwards", async () => {
    const memory = lfgMemory()
    const existingCardId = "88001"
    memory.groups.set(1, {
        groupNo: 1,
        hostId,
        activity: "Deep Rock",
        size: 3,
        channelId: lfgChannelId,
        messageId: existingCardId,
        memberIds: [hostId],
        expiresAt: nowMs + 3600000,
        createdAt: nowMs,
    })
    await run(memory, (bot, _native, react) =>
        Effect.gen(function* () {
            // The open groups are read once at the start, and a ✅ joins group #1 without another read
            yield* bot.idle()
            yield* react(existingCardId, lfgChannelId, aliceId, true)
            assert.deepEqual(memory.queries, ["list"])
            assert.deepEqual(memory.groups.get(1)!.memberIds, [hostId, aliceId])

            // Subsequent reactions on unrelated messages make zero backend calls
            const opsBefore = memory.operations.length
            yield* react("88999", otherChannelId, bobId, true)
            yield* react("88998", lfgChannelId, bobId, true)
            assert.deepEqual(memory.queries, ["list"])
            assert.equal(memory.operations.length, opsBefore)
        }),
    )
})

test("a member who reacted while the bot was away is let in at the next start, but not where a refused reaction cannot be taken back", async () => {
    const open = () => {
        const memory = lfgMemory()
        memory.groups.set(1, {
            groupNo: 1,
            hostId,
            activity: "Deep Rock",
            size: 4,
            channelId: lfgChannelId,
            messageId: "88001",
            memberIds: [hostId, bobId],
            expiresAt: nowMs + 3600000,
            createdAt: nowMs,
        })
        return memory
    }
    // Bob joined by command and has no reaction, which changes nothing
    const reactors = [hostId, aliceId, otherBotId, timedOutId]
    const memory = open()
    await run(
        memory,
        (bot, native) =>
            Effect.gen(function* () {
                yield* bot.idle()
                assert.deepEqual(memory.groups.get(1)!.memberIds, [hostId, bobId, aliceId])
                assert.match((native.edits.requests().at(-1)!.body as { content: string }).content, /3 of 4/)
                assert.deepEqual(
                    native.reactionRemovals.requests().map((request) => segment(request.path, 7)),
                    [timedOutId],
                )
            }),
        { reactors },
    )
    const powerless = open()
    await run(powerless, (bot) => bot.idle(), {
        reactors,
        botPermissions: Permissions.ViewChannel | Permissions.ReadMessageHistory | Permissions.SendMessages,
    })
    assert.deepEqual(powerless.groups.get(1)!.memberIds, [hostId, bobId])
})

test("a group that fills by reaction but gets no room says why on its card and stays open", async () => {
    const memory = lfgMemory(),
        query = memory.store.query
    memory.store.query = (input) =>
        query(input).pipe(Effect.map((found) => (found.type === "start" ? { ...found, generator: null } : found)))
    await run(memory, (bot, native, react) =>
        Effect.gen(function* () {
            yield* say(bot, hostId, '!lfg "Deep Rock" 2')
            yield* react(memory.groups.get(1)!.messageId!, lfgChannelId, aliceId, true)
            assert.equal(memory.groups.size, 1)
            assert.equal(native.create.requests().length, 0)
            const text = (native.edits.requests().at(-1)!.body as { content: string }).content
            assert.match(text, /2 of 2/)
            assert.match(text, /!lfg config generator/)
            assert.match(text, /`!lfg start 1`/)
        }),
    )
})

test("a cleared ✅ comes back on the card of an open group and on nothing else", async () => {
    const memory = lfgMemory()
    await run(memory, (bot, native) =>
        Effect.gen(function* () {
            yield* say(bot, hostId, '!lfg "Deep Rock" 3')
            const cardId = memory.groups.get(1)!.messageId!,
                cleared = (id: string) =>
                    bot
                        .emit("MESSAGE_REACTION_REMOVE_ALL", {
                            message_id: id,
                            channel_id: lfgChannelId,
                            guild_id: bot.fixtures.ids.guild,
                        })
                        .pipe(Effect.andThen(bot.idle()))
            yield* cleared("999999")
            assert.equal(native.seeds.requests().length, 1)
            yield* cleared(cardId)
            assert.equal(native.seeds.requests().length, 2)
            assert.equal(segment(native.seeds.requests()[1]!.path, 4), cardId)
        }),
    )
})

test("leaving a group by command takes the member's ✅ off the card", async () => {
    const memory = lfgMemory()
    await run(memory, (bot, native, react) =>
        Effect.gen(function* () {
            yield* say(bot, hostId, '!lfg "Deep Rock" 3')
            yield* react(memory.groups.get(1)!.messageId!, lfgChannelId, aliceId, true)
            yield* say(bot, aliceId, "!lfg leave 1")
            assert.deepEqual(memory.groups.get(1)!.memberIds, [hostId])
            assert.deepEqual(
                native.reactionRemovals.requests().map((request) => segment(request.path, 7)),
                [aliceId],
            )
        }),
    )
})
