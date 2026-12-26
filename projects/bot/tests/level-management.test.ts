import assert from "node:assert/strict"
import test from "node:test"
import type { RolesReconcileRequest } from "@neonflux/contracts/roles"
import type {
    LevelingAudit,
    LevelingManageRequest,
    LevelingQueryRequest,
    LevelingSettings,
} from "@neonflux/contracts/leveling"
import { createFixtures, createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { createBotOptions } from "../src/bot.ts"
import { levelsBoundary, levelProfile } from "./level-fixture.ts"
import { answerMemberRequests } from "./member-chunks-fixture.ts"
import { platform, token } from "./moderation-fixture.ts"
import { rolesBoundary, uncertainClaim } from "./roles-fixture.ts"
import { nativeRoles } from "./roles-native-fixture.ts"
import { LevelingStoreError } from "../src/level-store.ts"

test("native rank and leaderboard commands use fresh member evidence and suppress all mentions", async () => {
    const f = createFixtures(),
        remote = levelsBoundary({
            query: (input) =>
                input.operation.type === "rank"
                    ? Effect.succeed({
                          type: "rank",
                          profile: levelProfile(input.operation.userId ?? input.actor.userId, 100000000),
                          rank: { type: "exact", position: 3102, tied: 298 },
                      })
                    : Effect.succeed({ type: "leaderboard", profiles: [levelProfile(f.ids.user, 1234)] }),
        })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { leveling: remote.store }),
                    ),
                    p = platform(bot)
                yield* bot.ready()
                yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: "!rank" }))
                const card = yield* p.replies.next()
                yield* bot.idle()
                const body = card.body as {
                    content: string
                    embeds: { fields: { value: string }[] }[]
                    allowed_mentions: { parse: string[]; users: string[]; roles: string[]; replied_user: boolean }
                }
                assert.equal(body.embeds[0]!.fields[2]!.value, "#3102, tied with 298 others")
                assert.doesNotMatch(JSON.stringify(body), /epoch|revision/i)
                assert.deepEqual(body.allowed_mentions, { parse: [], users: [], roles: [], replied_user: false })
                yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: "!leaderboard" }))
                yield* p.replies.next()
                yield* bot.idle()
                const reads = remote.calls.filter((c) => c.method === "query")
                assert.equal(reads.length, 2)
                for (const read of reads) {
                    const input = read.input as LevelingQueryRequest
                    assert.equal(input.member.userId, f.ids.user)
                    assert.equal(input.member.isBot, false)
                    assert.equal(input.member.joinedAt, "2026-01-01T00:00:00.000Z")
                    assert(input.observedAt > 0)
                }
                assert.equal(p.actor.requests().length, 2)
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

test("management remains owner/admin only and reset preview makes no backend change", async () => {
    const f = createFixtures(),
        remote = levelsBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { leveling: remote.store }),
                    ),
                    p = platform(bot, { actorOwner: false, actorPermissions: 0n })
                yield* bot.ready()
                yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: "!level module on" }))
                const denied = yield* p.replies.next()
                yield* bot.idle()
                assert.match((denied.body as { content: string }).content, /Only the server owner/)
                assert.equal(
                    remote.calls.some((c) => c.method === "manage"),
                    false,
                )
                p.actor.remove()
                bot.rest.respond(`GET /guilds/${f.ids.guild}/members/${f.ids.user}`, {
                    body: bot.fixtures.member({ roles: [p.actorRole.id], communication_disabled_until: null }),
                })
                p.guildRoute.remove()
                bot.rest.respond("GET /guilds/:id", { body: bot.fixtures.guild({ owner_id: f.ids.user }) })
                // The reason needs no quotes. A double quote in it is escaped, and an apostrophe inside a word is plain text
                yield* bot.emit(
                    "MESSAGE_CREATE",
                    bot.fixtures.message({
                        content: `!level reset member 123456789012345679 Member's \\"request\\" don't`,
                    }),
                )
                const preview = yield* p.replies.next()
                yield* bot.idle()
                const confirm = (preview.body as { content: string }).content.split("\nConfirm: `")[1]!.slice(0, -1)
                assert.equal(confirm, `!level reset member 123456789012345679 Member's \\"request\\" don't confirm`)
                assert.equal(
                    remote.calls.some((c) => c.method === "manage"),
                    false,
                )
                // The printed command confirms the same scope and reason
                yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: confirm }))
                yield* p.replies.next()
                yield* bot.idle()
                assert.deepEqual(
                    (remote.calls.find((c) => c.method === "manage")!.input as LevelingManageRequest).operation,
                    {
                        type: "reset-member",
                        userId: "123456789012345679",
                        confirm: "reset-member",
                        reason: `Member's "request" don't`,
                    },
                )
            }),
        ),
    )
})

test("the leaderboard and the audit list page with next from where the last reply ended", async () => {
    const f = createFixtures(),
        cursor = { xp: 1234, userId: "123456789012345679", scoreEpoch: 1 }
    let reset = false
    const remote = levelsBoundary({
        query: (input) => {
            const op = input.operation
            if (op.type === "leaderboard")
                return reset && op.cursor
                    ? Effect.fail(new LevelingStoreError({ operation: "query", status: 409 }))
                    : Effect.succeed({
                          type: "leaderboard",
                          profiles: op.cursor
                              ? [levelProfile("300", 1234), levelProfile("299", 100)]
                              : [levelProfile(f.ids.user, 2000), levelProfile("301", 1234)],
                          ...(op.cursor ? {} : { nextCursor: cursor }),
                      })
            return Effect.succeed({
                type: "audits",
                audits: [],
                ...(op.type === "audits" && op.beforeAuditNo === undefined ? { nextBeforeAuditNo: 7 } : {}),
            })
        },
    })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { leveling: remote.store }),
                    ),
                    p = platform(bot)
                yield* answerMemberRequests(bot)
                const say = (content: string) =>
                    Effect.gen(function* () {
                        yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content }))
                        const sent = yield* p.replies.next()
                        yield* bot.idle()
                        // A text reply as its content, and a card as its title, description and fields
                        const body = sent.body as {
                            content?: string
                            embeds?: {
                                title: string
                                description?: string
                                fields?: { name: string; value: string }[]
                            }[]
                        }
                        return body.content ?? JSON.stringify(body.embeds![0])
                    })
                yield* bot.ready()
                assert.deepEqual(JSON.parse(yield* say("!leaderboard")), {
                    color: 0x5560e6,
                    title: "XP leaderboard",
                    description: `**1.** <@${f.ids.user}>: Level 4, 2,000 XP\n**2.** <@301>: Level 3, 1,234 XP`,
                    fields: [{ name: "Next", value: "`!leaderboard next`" }],
                })
                // The next page counts on, and equal XP shares the place of the member the last page ended with
                const second = yield* say("!leaderboard next")
                assert.doesNotMatch(second, /Next/)
                assert.match(second, /\*\*2\.\*\* <@300>.*\*\*4\.\*\* <@299>/)
                assert.equal(
                    yield* say("!leaderboard next"),
                    "There is no next page to show. Send !leaderboard to start the list again",
                )
                const operations = (type: string) =>
                    remote.calls
                        .filter((c) => c.method === "query")
                        .map((c) => (c.input as LevelingQueryRequest).operation)
                        .filter((op) => op.type === type)
                assert.deepEqual(operations("leaderboard"), [{ type: "leaderboard" }, { type: "leaderboard", cursor }])
                // A server reset refuses the remembered position, which is then forgotten
                yield* say("!leaderboard")
                reset = true
                assert.match(yield* say("!leaderboard next"), /Leveling changed while this command ran/)
                assert.equal(
                    yield* say("!leaderboard next"),
                    "There is no next page to show. Send !leaderboard to start the list again",
                )
                assert.deepEqual(JSON.parse(yield* say("!level audit")), {
                    color: 0x5560e6,
                    title: "XP changes by staff",
                    description: "No XP changes by staff yet",
                    fields: [{ name: "Next", value: "`!level audit next`" }],
                })
                assert.doesNotMatch(yield* say("!level audit next"), /Next/)
                assert.equal(
                    yield* say("!level audit next"),
                    "There is no next page to show. Send !level audit to start the list again",
                )
                assert.deepEqual(operations("audits"), [{ type: "audits" }, { type: "audits", beforeAuditNo: 7 }])
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

type Body = {
    content?: string
    embeds?: {
        title: string
        description?: string
        fields?: { name: string; value: string }[]
        footer?: { text: string }
    }[]
}

test("a leaderboard never shows someone who left, and tells the backend so that ranks leave them out too", async () => {
    const f = createFixtures(),
        gone = ["501", "502"],
        away = new Set<string>()
    const remote = levelsBoundary({
        query: () =>
            Effect.sync(() => ({
                type: "leaderboard" as const,
                profiles: [levelProfile("502", 900), levelProfile("501", 500), levelProfile(f.ids.user, 100)].filter(
                    (profile) => !away.has(profile.userId),
                ),
            })),
        work: (input) =>
            Effect.sync(() => {
                if (input.operation.type === "presence") for (const id of input.operation.left) away.add(id)
                return { type: "progress" as const, recorded: true }
            }),
    })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { leveling: remote.store }),
                    ),
                    p = platform(bot)
                yield* answerMemberRequests(bot)
                for (const id of gone)
                    bot.rest.respond(`GET /guilds/:id/members/${id}`, {
                        status: 404,
                        body: { code: "UNKNOWN_MEMBER", message: "Unknown Member" },
                    })
                yield* bot.ready()
                yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: "!leaderboard" }))
                const sent = yield* p.replies.next()
                assert.equal(
                    (sent.body as { embeds: { description: string }[] }).embeds[0]!.description,
                    `**1.** <@${f.ids.user}>: Level 1, 100 XP`,
                )
                assert.deepEqual([...away].sort(), gone)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("an audit page shows each reason clipped to one short line", async () => {
    const f = createFixtures(),
        reason = `Requested by the member\n${"x".repeat(300)}`
    const audits = Array.from({ length: 10 }, (_, i): LevelingAudit => ({
        auditNo: 10 - i,
        actorId: f.ids.user,
        userId: "123456789012345679",
        beforeXp: 0,
        afterXp: 100,
        reason,
        createdAt: 1700000000000,
        type: "adjust",
        scoreEpoch: 1,
    }))
    const remote = levelsBoundary({ query: () => Effect.succeed({ type: "audits", audits }) })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { leveling: remote.store }),
                    ),
                    p = platform(bot)
                const say = (content: string) =>
                    Effect.gen(function* () {
                        yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content }))
                        const sent = yield* p.replies.next()
                        yield* bot.idle()
                        return sent.body as Body
                    })
                yield* bot.ready()
                const page = (yield* say("!level audit")).embeds![0]!,
                    lines = page.description!.split("\n")
                assert.equal(lines.length, 10)
                for (const line of lines) {
                    const clipped = line.split(". Reason: ")[1]!
                    assert(clipped.length <= 80)
                    assert(clipped.startsWith("Requested by the member xxx"))
                    assert(clipped.endsWith("…"))
                }
                assert.equal(page.fields, undefined)
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

test("the config shows counts and one hint, and each list pages at ten with next", async () => {
    const f = createFixtures(),
        remote = levelsBoundary()
    const ids = (from: bigint, count: number) => Array.from({ length: count }, (_, i) => String(from + BigInt(i)))
    const channels = ids(200000000000000000n, 500),
        roles = ids(300000000000000000n, 250),
        rewards = ids(400000000000000000n, 250)
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { leveling: remote.store }),
                    ),
                    p = platform(bot)
                const say = (content: string) =>
                    Effect.gen(function* () {
                        yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content }))
                        const sent = yield* p.replies.next()
                        yield* bot.idle()
                        return sent.body as Body
                    })
                yield* bot.ready()
                // Nothing to list, so no hint
                assert.deepEqual((yield* say("!level config")).embeds, [
                    {
                        color: 0x5560e6,
                        title: "Leveling",
                        fields: [
                            { name: "Status", value: "Off" },
                            { name: "Rate", value: "15 XP at most every 1 minute" },
                            { name: "Voice XP", value: "Off" },
                            { name: "XP channels", value: "Every channel" },
                            { name: "Excluded channels", value: "None" },
                            { name: "Excluded roles", value: "None" },
                            { name: "Role rewards", value: "None" },
                            { name: "Reward mode", value: "Stack" },
                            { name: "Level-up messages", value: "Off" },
                        ],
                    },
                ])
                // The largest config still shows its counts and one hint
                Object.assign(remote.settings, {
                    enabled: true,
                    onlyChannelIds: channels,
                    excludedChannelIds: channels,
                    excludedRoleIds: roles,
                    mappings: rewards.map((roleId, i) => ({ level: i + 1, roleId })),
                    levelUp: { channelId: channels[0], rewardsOnly: true },
                })
                assert.deepEqual((yield* say("!level config")).embeds, [
                    {
                        color: 0x5560e6,
                        title: "Leveling",
                        description: "Send `!level config only`, `channels`, `roles` or `rewards` to see one list",
                        fields: [
                            { name: "Status", value: "On" },
                            { name: "Rate", value: "15 XP at most every 1 minute" },
                            { name: "Voice XP", value: "Off" },
                            { name: "XP channels", value: "Only 500 channels" },
                            { name: "Excluded channels", value: "500 of 500" },
                            { name: "Excluded roles", value: "250 of 250" },
                            { name: "Role rewards", value: "250 of 250" },
                            { name: "Reward mode", value: "Stack" },
                            { name: "Level-up messages", value: `<#${channels[0]}>, reward levels only` },
                        ],
                    },
                ])
                for (let page = 0; page < 50; page++) {
                    const shown = (yield* say(`!level config channels${page ? " next" : ""}`)).embeds![0]!
                    assert.equal(shown.title, "Excluded channels")
                    assert.equal(
                        shown.description,
                        channels
                            .slice(page * 10, page * 10 + 10)
                            .map((id) => `<#${id}>`)
                            .join("\n"),
                    )
                    assert.deepEqual(
                        shown.fields,
                        page < 49 ? [{ name: "Next", value: "`!level config channels next`" }] : undefined,
                    )
                }
                assert.equal(
                    (yield* say("!level config channels next")).content,
                    "There is no next page to show. Send !level config channels to start the list again",
                )
                const only = (yield* say("!level config only")).embeds![0]!
                assert.deepEqual(
                    [only.title, only.description, only.fields],
                    [
                        "Only these channels earn XP",
                        channels
                            .slice(0, 10)
                            .map((id) => `<#${id}>`)
                            .join("\n"),
                        [{ name: "Next", value: "`!level config only next`" }],
                    ],
                )
                assert.equal(
                    (yield* say("!level config roles next")).content,
                    "There is no next page to show. Send !level config roles to start the list again",
                )
                const reward = (yield* say("!level config rewards")).embeds![0]!
                assert.deepEqual(reward, {
                    color: 0x5560e6,
                    title: "Role rewards",
                    description: rewards
                        .slice(0, 10)
                        .map((id, i) => `Level ${i + 1}: <@&${id}>`)
                        .join("\n"),
                    fields: [{ name: "Next", value: "`!level config rewards next`" }],
                    footer: { text: "Members keep every reward up to their level" },
                })
                // A list that shrank since the last page shows its last page
                Object.assign(remote.settings, {
                    excludedRoleIds: [],
                    mappings: rewards.slice(0, 3).map((roleId, i) => ({ level: i + 1, roleId })),
                })
                assert.equal(
                    (yield* say("!level config rewards next")).embeds![0]!.description,
                    rewards
                        .slice(0, 3)
                        .map((id, i) => `Level ${i + 1}: <@&${id}>`)
                        .join("\n"),
                )
                assert.deepEqual((yield* say("!level config roles")).embeds, [
                    { color: 0x5560e6, title: "Excluded roles", description: "Leveling counts members with any role" },
                ])
                // Replace mode shows in !level config and in the !level config rewards footer
                Object.assign(remote.settings, { rewardMode: "replace" })
                assert.equal(
                    (yield* say("!level config")).embeds![0]!.fields!.find((field) => field.name === "Reward mode")!
                        .value,
                    "Replace",
                )
                assert.equal(
                    (yield* say("!level config rewards")).embeds![0]!.footer!.text,
                    "Members keep only the highest reward up to their level",
                )
                assert(
                    remote.calls.every(
                        (c) => c.method === "query" && (c.input as LevelingQueryRequest).operation.type === "settings",
                    ),
                )
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

test("confirmed resets, corrections and settings bind source, scope, current revision and exact confirmation", async () => {
    const f = createFixtures(),
        remote = levelsBoundary({ manage: () => Effect.succeed({ duplicate: true }) })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { leveling: remote.store }),
                    ),
                    p = platform(bot)
                yield* bot.ready()
                const commands = [
                    "!level reset member 123456789012345679 Requested reset confirm",
                    "!level reset server Requested reset confirm",
                    "!level correct 123456789012345679 1500 Correction for lost XP",
                    "!level rate 15 60",
                ]
                for (const content of commands) {
                    yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content }))
                    yield* p.replies.next()
                    yield* bot.idle()
                }
                const calls = remote.calls
                    .filter((c) => c.method === "manage")
                    .map((c) => c.input as LevelingManageRequest)
                assert.equal(calls.length, 4)
                assert.deepEqual(calls[0]!.operation, {
                    type: "reset-member",
                    userId: "123456789012345679",
                    confirm: "reset-member",
                    reason: "Requested reset",
                })
                assert.deepEqual(calls[1]!.operation, {
                    type: "reset-server",
                    confirm: "reset-server",
                    reason: "Requested reset",
                })
                assert.deepEqual(calls[2]!.operation, {
                    type: "adjust",
                    userId: "123456789012345679",
                    xp: 1500,
                    reason: "Correction for lost XP",
                })
                // The bot reads the current settings revision itself.
                assert.deepEqual(calls[3]!.operation, {
                    type: "settings",
                    expectedRevision: remote.settings.revision,
                    patch: { xpPerMessage: 15, cooldownSeconds: 60 },
                })
                assert.equal(new Set(calls.map((c) => c.messageId)).size, 4)
                assert(calls.every((c) => c.createdAt > 0 && c.actor.isOwner))
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

test("a settings change answers with one line that names the setting and its new value", async () => {
    const f = createFixtures()
    let settings: LevelingSettings | undefined
    const remote = levelsBoundary({
        manage: (input) =>
            Effect.sync(() => {
                if (input.operation.type === "settings") Object.assign(settings!, input.operation.patch)
                return { duplicate: false as const, type: "settings" as const, settings: structuredClone(settings!) }
            }),
    })
    settings = remote.settings
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { leveling: remote.store }),
                    ),
                    p = platform(bot)
                // An announcement channel takes level-up messages as a text channel does
                const news = "1000000000000000081"
                bot.rest.respond(`GET /channels/${news}`, {
                    body: bot.fixtures.channel({ id: news, type: 5, guild_id: f.ids.guild }),
                })
                // Channel lists are checked for categories against one listing of the server's channels
                bot.rest.respond(`GET /guilds/${f.ids.guild}/channels`, {
                    body: [bot.fixtures.channel({ id: f.ids.channel, type: 0, guild_id: f.ids.guild })],
                })
                yield* bot.ready()
                const many = Array.from({ length: 50 }, (_, index) => String(123456789012345000n + BigInt(index))).join(
                    " ",
                )
                for (const content of [
                    "!level module on",
                    "!level rate 20 120",
                    `!level exclude channels <#${f.ids.channel}>`,
                    "!level exclude roles none",
                    `!level exclude roles ${many}`,
                    `!level only channels <#${f.ids.channel}>`,
                    `!level only channels ${many}`,
                    "!level only channels none",
                    "!level announce here",
                    `!level announce <#${f.ids.channel}> rewards`,
                    `!level announce <#${news}>`,
                    "!level announce off",
                    "!level rewards replace",
                    "!level rewards stack",
                ]) {
                    yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content }))
                    yield* p.replies.next()
                    yield* bot.idle()
                }
                assert.deepEqual(
                    p.replies.requests().map((r) => (r.body as { content: string }).content),
                    [
                        "Leveling is on",
                        "Members now earn 20 XP at most every 2 minutes",
                        `Leveling now skips messages in <#${f.ids.channel}>`,
                        "Leveling now counts members with any role",
                        "Leveling now skips members with 50 roles",
                        `Leveling now counts messages only in <#${f.ids.channel}>`,
                        "Leveling now counts messages only in 50 channels",
                        "Leveling now counts messages in every channel that is not excluded",
                        "Level-up messages now post where members level up",
                        `Level-up messages now post in <#${f.ids.channel}>, only for levels with a reward role`,
                        `Level-up messages now post in <#${news}>`,
                        "Level-up messages are off",
                        "Reward roles now replace earlier ones so members keep only the highest earned role",
                        "Reward roles now stack so members keep every reward up to their level",
                    ],
                )
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

test("a category in the channels that earn XP or skip it is refused, since no message is ever in one", async () => {
    const f = createFixtures(),
        remote = levelsBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { leveling: remote.store }),
                    ),
                    p = platform(bot)
                const category = "1000000000000000080"
                bot.rest.respond(`GET /guilds/${f.ids.guild}/channels`, {
                    body: [
                        bot.fixtures.channel({ id: f.ids.channel, type: 0, guild_id: f.ids.guild }),
                        bot.fixtures.channel({ id: category, type: 4, guild_id: f.ids.guild }),
                    ],
                })
                yield* bot.ready()
                for (const content of [
                    `!level only channels <#${f.ids.channel}> <#${category}>`,
                    `!level exclude channels <#${category}>`,
                ]) {
                    yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content }))
                    yield* p.replies.next()
                    yield* bot.idle()
                }
                assert.deepEqual(
                    p.replies.requests().map((r) => (r.body as { content: string }).content),
                    [
                        `A category holds no messages, so name the channels in it instead of <#${category}>`,
                        `A category holds no messages, so name the channels in it instead of <#${category}>`,
                    ],
                )
                assert.equal(remote.calls.filter((call) => call.method === "manage").length, 0)
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

test("a level-up channel from another server, one NeonFlux cannot read or one without messages is refused before any change", async () => {
    const f = createFixtures(),
        remote = levelsBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { leveling: remote.store }),
                    ),
                    p = platform(bot)
                const foreign = "1000000000000000077",
                    unknown = "1000000000000000078",
                    forum = "1000000000000000079",
                    category = "1000000000000000080"
                bot.rest.respond(`GET /channels/${foreign}`, {
                    body: bot.fixtures.channel({ id: foreign, guild_id: "1000000000000000099" }),
                })
                // Forum posts and categories cannot take a plain message, so level-up messages there would never post
                for (const [id, type] of [
                    [forum, 15],
                    [category, 4],
                ] as const)
                    bot.rest.respond(`GET /channels/${id}`, {
                        body: bot.fixtures.channel({ id, type, guild_id: f.ids.guild }),
                    })
                yield* bot.ready()
                for (const id of [foreign, unknown, forum, category]) {
                    yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: `!level announce <#${id}>` }))
                    yield* p.replies.next()
                    yield* bot.idle()
                }
                assert.deepEqual(
                    p.replies.requests().map((r) => (r.body as { content: string }).content),
                    Array(4).fill("Choose a text or announcement channel in this server for level-up messages"),
                )
                assert.equal(remote.calls.filter((c) => c.method === "manage").length, 0)
            }),
        ),
    )
})

test("mapping commands bind the current mapping revision and fresh safe-role authority", async () => {
    const f = createFixtures(),
        remote = levelsBoundary({ manage: () => Effect.succeed({ duplicate: true }) })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { leveling: remote.store }),
                    ),
                    p = nativeRoles(bot)
                yield* bot.ready()
                yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: `!level map 1 <@&${p.role.id}>` }))
                yield* p.send.next()
                yield* bot.idle()
                const calls = remote.calls
                    .filter((c) => c.method === "manage")
                    .map((c) => c.input as LevelingManageRequest)
                assert.equal(calls.length, 1)
                const operation = calls[0]!.operation
                assert.equal(operation.type, "mappings")
                if (operation.type === "mappings") {
                    assert.equal(operation.expectedMappingRevision, 1)
                    assert.deepEqual(operation.mappings, [{ level: 1, roleId: p.role.id }])
                    assert(operation.roles.some((r) => r.roleId === p.role.id && r.actorCanManage && r.botCanManage))
                }
                assert.equal(p.add.requests().length, 0)
            }),
        ),
    )
})

test("unmapping a level without a role reward says so and changes nothing", async () => {
    const f = createFixtures(),
        remote = levelsBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { leveling: remote.store }),
                    ),
                    p = nativeRoles(bot)
                yield* bot.ready()
                yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: "!level unmap 7" }))
                const reply = yield* p.send.next()
                yield* bot.idle()
                assert.equal((reply.body as { content: string }).content, "Level 7 has no role reward")
                assert.equal(
                    remote.calls.some((c) => c.method === "manage"),
                    false,
                )
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

test("mapping the everyone role says it cannot be assigned", async () => {
    const f = createFixtures(),
        remote = levelsBoundary({ manage: () => Effect.succeed({ duplicate: true }) })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { leveling: remote.store }),
                    ),
                    p = nativeRoles(bot)
                yield* bot.ready()
                yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: `!level map 1 <@&${f.ids.guild}>` }))
                const reply = yield* p.send.next()
                yield* bot.idle()
                assert.equal(
                    (reply.body as { content: string }).content,
                    "The everyone role cannot be assigned. Choose another role",
                )
                assert.equal(remote.calls.filter((c) => c.method === "manage").length, 0)
            }),
        ),
    )
})

test("reserved malformed leveling commands do not fall through and HTTP 409 gives actionable recovery", async () => {
    const f = createFixtures(),
        remote = levelsBoundary({
            manage: () => Effect.fail(new LevelingStoreError({ operation: "manage", status: 409 })),
        })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { leveling: remote.store }),
                    ),
                    p = platform(bot)
                yield* bot.ready()
                for (const content of ['!level rate "broken', "!rank 0", "!leaderboard garbage", "!level module on"]) {
                    yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content }))
                    yield* p.replies.next()
                    yield* bot.idle()
                }
                const replies = p.replies.requests().map((r) => (r.body as { content: string }).content)
                assert.equal(replies[0], "A double quote was opened but never closed. Use !level help for examples")
                assert.match(replies[1]!, /!rank/)
                assert.match(replies[2]!, /!leaderboard/)
                assert.match(replies[3]!, /Send the command again/)
                assert.equal(remote.calls.filter((c) => c.method === "manage").length, 1)
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

test("A member reconcile first records what Fluxer shows for an unconfirmed reward role, then queues the reward check", async () => {
    const f = createFixtures(),
        remote = levelsBoundary({
            manage: () => Effect.succeed({ duplicate: false, type: "reconcile", queued: true }),
        }),
        roles = rolesBoundary(),
        reconciled: RolesReconcileRequest[] = []
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                        createBotOptions(
                            { token, serverId: f.ids.guild },
                            { leveling: remote.store, roles: roles.store },
                        ),
                    ),
                    p = nativeRoles(bot)
                const claims = [
                    uncertainClaim(p.targetId, p.role.id, "temporary"),
                    uncertainClaim(p.targetId, p.targetRole.id, "level"),
                ]
                roles.store.query = (input) =>
                    Effect.succeed(
                        input.operation.type === "claim-list"
                            ? { type: "claims", claims }
                            : { type: "settings", settings: { ...roles.current } },
                    )
                roles.store.reconcile = (input) =>
                    Effect.sync(() => {
                        reconciled.push(input)
                        return { recorded: true, claim: { ...claims[1]!, status: "idle" as const } }
                    })
                yield* bot.ready()
                yield* bot.emit(
                    "MESSAGE_CREATE",
                    bot.fixtures.message({ content: `!level reconcile <@${p.targetId}>` }),
                )
                const reply = yield* p.send.next()
                yield* bot.idle()
                // Only the reward role's own claim is recorded, from a fresh read of the member
                assert.deepEqual(
                    reconciled.map((row) => [row.attemptId, row.observation.roleId, row.observation.present]),
                    [["synthetic_uncertain", p.targetRole.id, true]],
                )
                assert.equal(
                    (reply.body as { content: string }).content.startsWith(
                        `Recorded that <@&${p.targetRole.id}> is on`,
                    ),
                    true,
                )
                assert.equal(remote.calls.filter((c) => c.method === "manage").length, 1)
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

test("A member reconcile follows the claim list to its next page and says when another role change is left", async () => {
    const f = createFixtures(),
        remote = levelsBoundary({
            manage: () => Effect.succeed({ duplicate: false, type: "reconcile", queued: true }),
        }),
        roles = rolesBoundary(),
        reconciled: RolesReconcileRequest[] = [],
        cursors: (string | undefined)[] = []
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                        createBotOptions(
                            { token, serverId: f.ids.guild },
                            { leveling: remote.store, roles: roles.store },
                        ),
                    ),
                    p = nativeRoles(bot)
                roles.store.query = (input) =>
                    Effect.sync(() => {
                        if (input.operation.type !== "claim-list")
                            return { type: "settings", settings: { ...roles.current } }
                        cursors.push(input.operation.cursor)
                        return input.operation.cursor === undefined
                            ? {
                                  type: "claims",
                                  claims: [uncertainClaim(p.targetId, p.role.id, "temporary")],
                                  nextCursor: "page2",
                              }
                            : {
                                  type: "claims",
                                  claims: [
                                      uncertainClaim(p.targetId, p.targetRole.id, "level"),
                                      uncertainClaim(p.targetId, p.role.id, "level"),
                                  ],
                              }
                    })
                roles.store.reconcile = (input) =>
                    Effect.sync(() => {
                        reconciled.push(input)
                        return {
                            recorded: true,
                            claim: { ...uncertainClaim(p.targetId, p.targetRole.id, "level"), status: "idle" as const },
                        }
                    })
                yield* bot.ready()
                yield* bot.emit(
                    "MESSAGE_CREATE",
                    bot.fixtures.message({ content: `!level reconcile <@${p.targetId}>` }),
                )
                const reply = yield* p.send.next()
                yield* bot.idle()
                assert.deepEqual(cursors, [undefined, "page2"])
                assert.deepEqual(
                    reconciled.map((row) => row.observation.roleId),
                    [p.targetRole.id],
                )
                assert.match(
                    (reply.body as { content: string }).content,
                    /Another role change is still unconfirmed, so send the command again\./,
                )
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

test("A member reconcile whose observation the backend does not record does not claim it did", async () => {
    const f = createFixtures(),
        remote = levelsBoundary({
            manage: () => Effect.succeed({ duplicate: false, type: "reconcile", queued: true }),
        }),
        roles = rolesBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                        createBotOptions(
                            { token, serverId: f.ids.guild },
                            { leveling: remote.store, roles: roles.store },
                        ),
                    ),
                    p = nativeRoles(bot)
                const claims = [
                    uncertainClaim(p.targetId, p.targetRole.id, "level"),
                    uncertainClaim(p.targetId, p.role.id, "level"),
                ]
                roles.store.query = (input) =>
                    Effect.succeed(
                        input.operation.type === "claim-list"
                            ? { type: "claims", claims }
                            : { type: "settings", settings: { ...roles.current } },
                    )
                // The backend already used this command's source for an earlier observation
                roles.store.reconcile = () => Effect.succeed({ recorded: false, claim: claims[1]! })
                yield* bot.ready()
                yield* bot.emit(
                    "MESSAGE_CREATE",
                    bot.fixtures.message({ content: `!level reconcile <@${p.targetId}>` }),
                )
                const reply = (yield* p.send.next()).body as { content: string }
                yield* bot.idle()
                assert.match(
                    reply.content,
                    /^Nothing new was recorded for that role\. Send the command again as a new message/,
                )
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})
