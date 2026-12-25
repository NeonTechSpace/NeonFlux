import assert from "node:assert/strict"
import test from "node:test"
import type { LevelingVoiceRequest, LevelingVoiceResult } from "@neonflux/contracts/leveling"
import type { BotOptions, Client } from "@neontechspace/fluxerly/effect"
import { createFixtures, createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Effect, Redacted } from "effect"
import { TestClock } from "effect/testing"
import { createBotOptions } from "../src/bot.ts"
import { parseLevelCommand } from "../src/level-command.ts"
import { LevelingStoreError, type LevelingStore } from "../src/level-store.ts"
import { reloadServerRuntime } from "../src/runtime-reload.ts"
import { startVoiceXp } from "../src/voice-xp.ts"
import { levelsBoundary } from "./level-fixture.ts"

const token = Redacted.make("synthetic-voice-xp-test-token"),
    room = "7001",
    otherRoom = "7002",
    afk = "7009",
    announcements = "7100",
    ana = "6001",
    ben = "6002",
    cleo = "6003",
    music = "6999",
    start = Date.parse("2026-12-01T12:00:00Z")
type Bot = Effect.Success<ReturnType<typeof createTestBot>>
type Flags = Partial<Record<"mute" | "deaf" | "self_mute" | "self_deaf" | "suppress", boolean>>
type InCall = readonly [userId: string, channelId: string, flags?: Flags]
const answered = (fields: Partial<LevelingVoiceResult> = {}): LevelingVoiceResult => ({
    enabled: true,
    awarded: 0,
    rewardQueued: false,
    levelUps: [],
    ...fields,
})
const voice = (bot: Bot, userId: string, channelId: string | null, flags: Flags = {}) => ({
    guild_id: bot.fixtures.ids.guild,
    channel_id: channelId,
    user_id: userId,
    connection_id: `c${userId}`,
    mute: false,
    deaf: false,
    self_mute: false,
    self_deaf: false,
    is_mobile: false,
    suppress: false,
    ...flags,
})
const created = (bot: Bot, states: readonly InCall[]) =>
    bot.emit(
        "GUILD_CREATE",
        bot.fixtures.guildCreate({
            guild: { afk_channel_id: afk },
            members: [ana, ben, cleo, music].map((userId) =>
                bot.fixtures.member({
                    user: bot.fixtures.user({ id: userId, username: `user${userId}`, bot: userId === music }),
                    roles: [],
                    joined_at: "2026-01-01T00:00:00.000Z",
                }),
            ),
            voice_states: states.map(([userId, channelId, flags]) => voice(bot, userId, channelId, flags)),
        }),
    )

interface Scene {
    readonly bot: Bot
    readonly requests: LevelingVoiceRequest[]
    /** Who was credited how many steps, request by request */
    readonly credited: () => Record<string, number>[]
    readonly minutes: (count: number) => Effect.Effect<void>
    readonly state: (userId: string, channelId: string | null, flags?: Flags) => Effect.Effect<void, unknown>
    readonly sent: () => { channelId: string; content: string; notifies: unknown }[]
    readonly rewards: () => number
    allowed: boolean
}
/** Voice XP alone, fed by gateway events with a manual clock */
function scene(
    states: readonly InCall[],
    work: (scene: Scene) => Effect.Effect<unknown, unknown>,
    answer: LevelingStore["voice"] = () => Effect.succeed(answered()),
) {
    return Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(start)
                const requests: LevelingVoiceRequest[] = []
                let xp: Effect.Success<ReturnType<typeof startVoiceXp>> | undefined,
                    rewards = 0
                const store = levelsBoundary({
                    voice: (input) => {
                        requests.push(structuredClone(input))
                        return answer(input)
                    },
                }).store
                const changed = { handler: () => xp?.changed ?? Effect.void }
                const options = {
                    token,
                    cache: { guilds: {}, members: {}, voiceStates: {} },
                    events: { voiceStateUpdate: changed, voiceStateSnapshot: changed },
                    setup: (client: Client) =>
                        startVoiceXp(
                            store,
                            createFixtures().ids.guild,
                            client,
                            Effect.sync(() => current.allowed),
                            Effect.sync(() => {
                                rewards++
                            }),
                        ).pipe(
                            Effect.tap((started) =>
                                Effect.sync(() => {
                                    xp = started
                                }),
                            ),
                            Effect.asVoid,
                        ),
                } satisfies BotOptions<unknown>
                const bot = yield* createTestBot(options)
                const messages = bot.rest.respond("POST /channels/:id/messages", (request) => ({
                    body: bot.fixtures.message({
                        channel_id: request.path.split("/")[2]!,
                        author: bot.fixtures.botUser(),
                    }),
                }))
                const current: Scene = {
                    bot,
                    requests,
                    credited: () =>
                        requests.map((request) =>
                            Object.fromEntries(request.members.map((member) => [member.userId, member.steps])),
                        ),
                    minutes: (count) =>
                        TestClock.adjust(`${count} minutes`).pipe(Effect.andThen(bot.idle()), Effect.orDie),
                    state: (userId, channelId, flags) =>
                        bot
                            .emit("VOICE_STATE_UPDATE", voice(bot, userId, channelId, flags))
                            .pipe(Effect.andThen(bot.idle())),
                    sent: () =>
                        messages.requests().map((request) => {
                            const body = request.body as { content: string; allowed_mentions: { users: unknown } }
                            return {
                                channelId: request.path.split("/")[2]!,
                                content: body.content,
                                notifies: body.allowed_mentions.users,
                            }
                        }),
                    rewards: () => rewards,
                    allowed: true,
                }
                yield* bot.ready()
                yield* created(bot, states)
                yield* bot.idle()
                yield* work(current)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
}

test("two people in a call earn one step each 5 minutes in one request per round", async () => {
    await scene(
        [
            [ana, room],
            [ben, room],
        ],
        (s) =>
            Effect.gen(function* () {
                yield* s.minutes(4)
                assert.equal(s.requests.length, 0)
                yield* s.minutes(1)
                assert.deepEqual(s.credited(), [{ [ana]: 1, [ben]: 1 }])
                const [request] = s.requests
                assert.equal(request!.endedAt, start + 5 * 60000)
                assert.deepEqual(request!.members[0], {
                    userId: ana,
                    joinedAt: "2026-01-01T00:00:00.000Z",
                    roleIds: [],
                    timeoutUntil: null,
                    channelId: room,
                    steps: 1,
                })
                yield* s.minutes(10)
                assert.equal(s.requests.length, 3)
                assert.equal(new Set(s.requests.map((value) => value.batchId)).size, 3)
            }),
    )
})

test("nobody counts alone, muted, deafened, kept from speaking, in the AFK channel or beside a bot", async () => {
    const away: Record<string, readonly InCall[]> = {
        alone: [[ana, room]],
        "in two calls": [
            [ana, room],
            [ben, otherRoom],
        ],
        "beside a bot": [
            [ana, room],
            [music, room],
        ],
        "in the AFK channel": [
            [ana, afk],
            [ben, afk],
        ],
    }
    for (const flag of ["mute", "deaf", "self_mute", "self_deaf", "suppress"] as const)
        away[flag] = [
            [ana, room],
            [ben, room, { [flag]: true }],
        ]
    for (const [name, states] of Object.entries(away))
        await scene(states, (s) =>
            Effect.gen(function* () {
                yield* s.minutes(30)
                assert.equal(s.requests.length, 0, name)
            }),
        )
})

test("time adds up across short breaks, and what is left of a step goes when the member leaves", async () => {
    await scene(
        [
            [ana, room],
            [ben, room],
        ],
        (s) =>
            Effect.gen(function* () {
                yield* s.minutes(3)
                yield* s.state(ben, room, { self_mute: true })
                // Ana is the only active person now, so neither counts
                yield* s.minutes(2)
                assert.equal(s.requests.length, 0)
                yield* s.state(ben, room)
                yield* s.minutes(5)
                // 3 minutes before the break and 5 after make one step, with 3 minutes left
                assert.deepEqual(s.credited(), [{ [ana]: 1, [ben]: 1 }])
                yield* s.state(cleo, room)
                yield* s.state(ben, null)
                yield* s.minutes(5)
                assert.deepEqual(s.credited()[1], { [ana]: 1, [cleo]: 1 })
                yield* s.minutes(1)
                yield* s.state(ben, room)
                yield* s.minutes(4)
                // Ben's 3 minutes from before went when they left, so 4 new ones are no step
                assert.deepEqual(s.credited()[2], { [ana]: 1, [cleo]: 1 })
            }),
    )
})

test("a call that ends stops the timer, and the next one starts it again", async () => {
    await scene(
        [
            [ana, room],
            [ben, room],
        ],
        (s) =>
            Effect.gen(function* () {
                yield* s.minutes(5)
                yield* s.state(ana, null)
                yield* s.state(ben, null)
                yield* s.minutes(600)
                assert.equal(s.requests.length, 1)
                yield* s.state(ana, otherRoom)
                yield* s.state(ben, otherRoom)
                yield* s.minutes(5)
                assert.equal(s.requests.length, 2)
                assert.equal(s.requests[1]!.members[0]!.channelId, otherRoom)
            }),
    )
})

test("a request whose answer was lost is sent once more with the same ID, before the new one", async () => {
    let failures = 1
    await scene(
        [
            [ana, room],
            [ben, room],
        ],
        (s) =>
            Effect.gen(function* () {
                yield* s.minutes(5)
                yield* s.minutes(5)
                const [first, repeated, next] = s.requests
                assert.equal(s.requests.length, 3)
                assert.deepEqual(repeated, first)
                assert.notEqual(next!.batchId, first!.batchId)
                failures = 3
                yield* s.minutes(5)
                yield* s.minutes(5)
                // The second try failed as well, so that request is given up, and only the newest waits
                yield* s.minutes(5)
                const ids = s.requests.slice(3).map((request) => request.batchId)
                assert.equal(ids[0], ids[1])
                assert.equal(ids[2], ids[3])
                assert.equal(new Set(ids).size, ids.length - 2)
            }),
        () =>
            Effect.suspend(() =>
                failures-- > 0
                    ? Effect.fail(new LevelingStoreError({ operation: "voice", status: null }))
                    : Effect.succeed(answered()),
            ),
    )
})

test("counting stops at the first answer that voice XP is off", async () => {
    await scene(
        [
            [ana, room],
            [ben, room],
        ],
        (s) =>
            Effect.gen(function* () {
                yield* s.minutes(60)
                yield* s.state(cleo, room)
                yield* s.minutes(60)
                assert.equal(s.requests.length, 1)
            }),
        () => Effect.succeed(answered({ enabled: false })),
    )
})

test("the bill guard drops what was counted while it paused optional work", async () => {
    await scene(
        [
            [ana, room],
            [ben, room],
        ],
        (s) =>
            Effect.gen(function* () {
                s.allowed = false
                yield* s.minutes(30)
                assert.equal(s.requests.length, 0)
                s.allowed = true
                yield* s.minutes(5)
                assert.deepEqual(s.credited(), [{ [ana]: 1, [ben]: 1 }])
            }),
    )
})

test("a level reached in a call is announced without a notification, and its reward roles are checked", async () => {
    await scene(
        [
            [ana, room],
            [ben, room],
        ],
        (s) =>
            Effect.gen(function* () {
                yield* s.minutes(5)
                assert.deepEqual(s.sent(), [
                    { channelId: announcements, content: `<@${ana}> reached level 3`, notifies: [] },
                ])
                assert.equal(s.rewards(), 1)
            }),
        () =>
            Effect.succeed(
                answered({
                    awarded: 2,
                    rewardQueued: true,
                    levelUps: [{ userId: ana, level: 3, channelId: announcements }],
                }),
            ),
    )
})

test("a running bot counts calls from its first voice snapshot and rechecks after a leveling change", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(start)
                let enabled = false
                const levels = levelsBoundary({ voice: () => Effect.succeed(answered({ enabled })) }),
                    serverId = createFixtures().ids.guild
                const bot = yield* createTestBot(createBotOptions({ token, serverId }, { leveling: levels.store }))
                yield* bot.ready()
                yield* created(bot, [
                    [ana, room],
                    [ben, room],
                ])
                yield* bot.idle()
                const sent = () => levels.calls.filter((call) => call.method === "voice").length
                yield* TestClock.adjust("30 minutes")
                assert.equal(sent(), 1)
                enabled = true
                yield* reloadServerRuntime(bot.client, serverId, "leveling")
                yield* bot.idle()
                yield* TestClock.adjust("10 minutes")
                yield* bot.idle()
                assert.equal(sent(), 3)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("!level voice takes an amount with an optional daily cap", () => {
    assert.deepEqual(parseLevelCommand(["voice", "10"]), { type: "voice", voice: { xp: 10, dailyXp: 480 } })
    assert.deepEqual(parseLevelCommand(["voice", "100"]), { type: "voice", voice: { xp: 100, dailyXp: 4800 } })
    assert.deepEqual(parseLevelCommand(["voice", "10", "200"]), { type: "voice", voice: { xp: 10, dailyXp: 200 } })
    assert.deepEqual(parseLevelCommand(["voice", "off"]), { type: "voice", voice: null })
    for (const args of [["voice"], ["voice", "0"], ["voice", "101"], ["voice", "10", "10001"], ["voice", "on"]])
        assert("error" in parseLevelCommand(args), args.join(" "))
})
