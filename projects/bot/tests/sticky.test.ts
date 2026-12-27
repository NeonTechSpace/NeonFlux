import type { StickyManageResult, StickyMessage, StickyPostedResult } from "@neonflux/contracts/sticky"
import assert from "node:assert/strict"
import test from "node:test"
import type { DashboardConfigurationReadyJob } from "@neonflux/contracts/dashboard"
import { Permissions } from "@neontechspace/fluxerly/effect"
import { createFixtures, createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Effect, Redacted } from "effect"
import { TestClock } from "effect/testing"
import { createBotOptions } from "../src/bot.ts"
import { StickyStoreError, type StickyStore } from "../src/sticky-store.ts"
import { belowPost, createStickyRuntime } from "../src/sticky-worker.ts"
import { processDashboardConfigurationPass } from "../src/dashboard-configuration.ts"
import { mockBackend } from "./backend-fake.ts"

const token = Redacted.make("synthetic-sticky-test-token")
const channelId = "5001",
    memberId = "6001",
    adminId = "6003",
    // Commands go to another channel, so they are not member messages of the sticky channel
    commandChannel = "5009",
    serverOwnerId = "6009"
const sticky = (fields: Partial<StickyMessage> = {}): StickyMessage => ({
    channelId,
    content: "Read the pinned rules",
    intervalSeconds: 30,
    messageId: "900",
    revision: 1,
    updatedAt: 0,
    ...fields,
})

/** The backend's sticky rules in memory, including the check that keeps one of two racing copies */
function memoryStore(initial: StickyMessage[] = []) {
    const rows = new Map(initial.map((row) => [row.channelId, row])),
        calls: { method: string; input: unknown }[] = []
    let rejectNext = false
    const store: StickyStore = {
        list: (input) =>
            Effect.sync(() => {
                calls.push({ method: "list", input })
                return { stickies: [...rows.values()] }
            }),
        manage: (input) =>
            Effect.suspend((): Effect.Effect<StickyManageResult, StickyStoreError> => {
                calls.push({ method: "manage", input: input.operation })
                const op = input.operation,
                    row = rows.get(op.channelId)
                if (op.type === "remove") {
                    if (!row) return Effect.fail(new StickyStoreError({ operation: "manage", status: 404 }))
                    rows.delete(op.channelId)
                    return Effect.succeed({ type: "removed", sticky: row })
                }
                const { problem: _problem, ...kept } = row ?? {}
                const next = row
                    ? {
                          ...(kept as StickyMessage),
                          ...(op.content ? { content: op.content } : {}),
                          ...(op.intervalSeconds ? { intervalSeconds: op.intervalSeconds } : {}),
                          revision: row.revision + 1,
                      }
                    : sticky({ channelId: op.channelId, content: op.content!, messageId: null })
                rows.set(op.channelId, next)
                return Effect.succeed({ type: "saved", sticky: next })
            }),
        posted: (input) =>
            Effect.sync((): StickyPostedResult => {
                calls.push({ method: "posted", input })
                const row = rows.get(input.channelId)
                if (
                    rejectNext ||
                    !row ||
                    row.revision !== input.revision ||
                    row.messageId !== input.previousMessageId
                ) {
                    rejectNext = false
                    return { accepted: false, sticky: row ?? null }
                }
                const next: StickyMessage = {
                    ...row,
                    ...(input.problem ? { problem: input.problem } : { messageId: input.messageId! }),
                }
                rows.set(input.channelId, next)
                return { accepted: true, sticky: next }
            }),
    }
    return {
        store,
        calls,
        rows,
        rejectNextPost: () => {
            rejectNext = true
        },
    }
}

type Bot = Effect.Success<ReturnType<typeof createTestBot>>
const segment = (path: string, index: number) => path.split("/")[index]!
function platform(bot: Bot) {
    const f = bot.fixtures
    const botRole = f.role({ position: 20, permissions: Permissions.Administrator.toString() }),
        adminRole = f.role({ position: 10, permissions: Permissions.Administrator.toString() })
    bot.rest.respond("GET /guilds/:id", { body: f.guild({ owner_id: serverOwnerId }) })
    bot.rest.respond("GET /guilds/:id/roles", {
        body: [f.role({ id: f.ids.guild, permissions: "0" }), botRole, adminRole],
    })
    bot.rest.respond("GET /guilds/:id/members/:id", (request) => {
        const userId = segment(request.path, 4)
        return {
            body: f.member({
                user: userId === f.ids.bot ? f.botUser() : f.user({ id: userId }),
                roles: userId === f.ids.bot ? [botRole.id] : userId === adminId ? [adminRole.id] : [],
            }),
        }
    })
    bot.rest.respond("GET /channels/:id", (request) => ({ body: f.channel({ id: segment(request.path, 2), type: 0 }) }))
    let next = 1000,
        failSends = 0,
        history: unknown[] = []
    // A failed send stands for one whose answer was lost, so it may still have reached the channel
    const messages = bot.rest.respond("POST /channels/:id/messages", (request) =>
        failSends > 0
            ? (failSends--, { status: 503, body: { code: "SERVICE_UNAVAILABLE", message: "Service Unavailable" } })
            : {
                  body: f.message({
                      id: String(++next),
                      channel_id: segment(request.path, 2),
                      author: f.botUser(),
                      content: (request.body as { content: string }).content,
                  }),
              },
    )
    const remove = bot.rest.respond("DELETE /channels/:id/messages/:id", { status: 204 })
    const reads = bot.rest.respond("GET /channels/:id/messages", () => ({ body: history }))
    return {
        failNextSend: () => {
            failSends = 1
        },
        setHistory: (messages: unknown[]) => {
            history = messages
        },
        historyReads: () => reads.requests().map((request) => new URL(request.url).searchParams.get("limit")),
        posts: () =>
            messages.requests().filter(({ body }) => !(body as { message_reference?: unknown }).message_reference),
        copies: () =>
            messages
                .requests()
                .filter(
                    (request) =>
                        (request.body as { content: string }).content !== undefined &&
                        !(request.body as { message_reference?: unknown }).message_reference,
                )
                .map((request) => (request.body as { content: string }).content),
        replies: () =>
            messages
                .requests()
                .filter((request) => (request.body as { message_reference?: unknown }).message_reference)
                .map((request) => (request.body as { content: string }).content),
        deleted: () => remove.requests().map((request) => segment(request.path, 4)),
    }
}
const say = (bot: Bot, userId: string, content: string, channel = channelId, isBot = false) =>
    bot.emit(
        "MESSAGE_CREATE",
        bot.fixtures.message({
            channel_id: channel,
            content,
            author: isBot ? bot.fixtures.botUser() : bot.fixtures.user({ id: userId }),
        }),
    )
function run(
    initial: StickyMessage[],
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
                    createBotOptions({ token, serverId: f.ids.guild }, { sticky: memory.store }),
                )
                const native = platform(bot)
                yield* bot.ready()
                yield* bot.idle()
                yield* body(bot, native, memory)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
}

test("a member message reposts the sticky, records the new copy and deletes only the copy before it", async () => {
    await run([sticky()], (bot, native, memory) =>
        Effect.gen(function* () {
            assert.deepEqual(
                memory.calls.map((call) => call.method),
                ["list"],
            )
            // Messages in other channels and of bots never repost
            yield* say(bot, memberId, "elsewhere", "5002")
            yield* say(bot, memberId, "from the bot", channelId, true)
            yield* bot.idle()
            assert.deepEqual(native.copies(), [])
            assert.deepEqual(
                memory.calls.map((call) => call.method),
                ["list"],
            )
            yield* say(bot, memberId, "hello")
            yield* bot.idle()
            assert.deepEqual(native.copies(), ["Read the pinned rules"])
            assert.deepEqual(memory.calls.at(-1), {
                method: "posted",
                input: {
                    serverId: bot.fixtures.ids.guild,
                    channelId,
                    revision: 1,
                    previousMessageId: "900",
                    messageId: "1001",
                },
            })
            assert.deepEqual(native.deleted(), ["900"])
            assert.equal(memory.rows.get(channelId)!.messageId, "1001")
        }),
    )
})

test("a sticky that still is the newest message with its text stays where it is, and any other one moves", async () => {
    await run([sticky()], (bot, native, memory) =>
        Effect.gen(function* () {
            const f = bot.fixtures,
                newest = (id: string, content: string) =>
                    native.setHistory([f.message({ id, channel_id: channelId, author: f.botUser(), content })])
            // What came after it was deleted before the repost
            newest("900", "Read the pinned rules")
            yield* say(bot, memberId, "sent and deleted")
            yield* bot.idle()
            assert.deepEqual([native.copies(), native.deleted()], [[], []])
            assert.equal(memory.rows.get(channelId)!.messageId, "900")
            // The same text saved again
            yield* say(bot, adminId, `!sticky add <#${channelId}> Read the pinned rules`, "5002")
            yield* bot.idle()
            assert.deepEqual(native.copies(), [])
            // A new text shows at once
            yield* say(bot, adminId, `!sticky add <#${channelId}> Read them twice`, "5002")
            yield* bot.idle()
            assert.deepEqual([native.copies(), native.deleted()], [["Read them twice"], ["900"]])
            // Another message is the newest
            newest("2000", "hello")
            yield* TestClock.adjust("1 hour")
            yield* say(bot, memberId, "hello")
            yield* bot.idle()
            assert.deepEqual(native.copies(), ["Read them twice", "Read them twice"])
        }),
    )
})

test("the sticky moves once below several posts of NeonFlux, and a member's message never waits for them", async () => {
    await run([sticky()], (bot, native) =>
        Effect.gen(function* () {
            const { guild } = bot.fixtures.ids,
                // The repost answers outside of the test's clock
                answered = Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 30)))
            yield* belowPost(guild, channelId)
            yield* TestClock.adjust("10 seconds")
            yield* belowPost(guild, channelId)
            yield* belowPost(guild, "5002")
            yield* TestClock.adjust("19999 millis")
            yield* answered
            assert.deepEqual(native.copies(), [])
            yield* TestClock.adjust("1 millis")
            yield* answered
            assert.deepEqual(native.copies(), ["Read the pinned rules"])
            yield* TestClock.adjust("1 minute")
            yield* belowPost(guild, channelId)
            yield* say(bot, memberId, "hello")
            yield* bot.idle()
            yield* answered
            assert.equal(native.copies().length, 2)
        }),
    )
})

test("a busy channel gets at most one repost per interval, and the last message still gets one", async () => {
    await run([sticky()], (bot, native) =>
        Effect.gen(function* () {
            yield* say(bot, memberId, "first")
            yield* bot.idle()
            for (const text of ["two", "three", "four"]) yield* say(bot, memberId, text)
            yield* TestClock.adjust("29999 millis")
            yield* bot.idle()
            assert.equal(native.copies().length, 1)
            yield* TestClock.adjust("1 millis")
            yield* bot.idle()
            assert.equal(native.copies().length, 2)
            assert.deepEqual(native.deleted(), ["900", "1001"])
            // A quiet channel waits for its next message
            yield* TestClock.adjust("5 minutes")
            yield* bot.idle()
            assert.equal(native.copies().length, 2)
        }),
    )
})

test("a sticky Fluxer refuses for a reason that stays stops once, says why and starts again with a save", () =>
    run([sticky({})], (bot, native, memory) =>
        Effect.gen(function* () {
            const answers = { 403: "MISSING_PERMISSIONS", 404: "UNKNOWN_CHANNEL" } as const,
                // The notes are cards, and the save posts the text again
                notes = native.posts
            bot.rest.respond("GET /guilds/:id/channels", {
                body: [bot.fixtures.channel({ id: commandChannel, type: 0 })],
            })
            for (const [status, code] of Object.entries(answers)) {
                const before = notes().length
                const refused = bot.rest.respond(`POST /channels/${channelId}/messages`, {
                    status: Number(status),
                    body: { code, message: "Synthetic refusal" },
                })
                for (let i = 0; i < 4; i++) {
                    yield* say(bot, memberId, "hello")
                    yield* TestClock.adjust("1 minute")
                    yield* bot.idle()
                }
                assert.equal(refused.requests().length, 1, "Nothing tries the refused post again")
                assert.equal(memory.rows.get(channelId)!.problem, status === "403" ? "permission" : "channel")
                assert.equal(notes().length, before + 1)
                refused.remove()
                yield* say(bot, adminId, "!sticky list", commandChannel)
                yield* bot.idle()
                yield* say(bot, adminId, `!sticky interval ${channelId} 30`, commandChannel)
                yield* bot.idle()
                assert.equal(memory.rows.get(channelId)!.problem, undefined)
                assert.equal(notes().length, before + 2, "The save posts it again")
            }
        }),
    ))
test("a sticky text keeps its line breaks and no spaces around it", () =>
    run([], (bot, native, memory) =>
        Effect.gen(function* () {
            yield* say(bot, adminId, `!sticky add ${channelId} First rule\nSecond rule`, commandChannel)
            yield* bot.idle()
            assert.equal(memory.rows.get(channelId)!.content, "First rule\nSecond rule")
            yield* say(bot, adminId, `!sticky add ${channelId} "  Third rule "`, commandChannel)
            yield* bot.idle()
            assert.equal(memory.rows.get(channelId)!.content, "Third rule")
        }),
    ))
test("the list and a save say what is true while the backend or the bill guard holds stickies back", async () => {
    const f = createFixtures(),
        memory = memoryStore([sticky({})])
    let answers = false
    const store: StickyStore = {
        ...memory.store,
        list: (input) =>
            answers ? memory.store.list(input) : Effect.fail(new StickyStoreError({ operation: "list", status: 500 })),
    }
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: Redacted.value(token) }),
                    native = platform(bot),
                    runtime = createStickyRuntime(store, f.ids.guild, Effect.succeed(false))
                yield* runtime.start(bot.client)
                assert.equal(yield* runtime.listed(), undefined)
                answers = true
                assert.equal((yield* runtime.listed())!.length, 1)
                assert.equal(yield* runtime.saved(sticky({})), "paused")
                assert.deepEqual(native.copies(), [])
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})
test("a save while a repost waits drops that repost, and the next message waits one interval from the save", async () => {
    await run([sticky()], (bot, native) =>
        Effect.gen(function* () {
            yield* say(bot, memberId, "first")
            yield* bot.idle()
            yield* TestClock.adjust("10 seconds")
            yield* say(bot, memberId, "second")
            yield* bot.idle()
            yield* TestClock.adjust("10 seconds")
            yield* say(bot, adminId, `!sticky add <#${channelId}> "Read the new rules"`, commandChannel)
            yield* bot.idle()
            assert.equal(native.copies().length, 2)
            // The timer the second message started would have posted at 30 seconds
            yield* TestClock.adjust("15 seconds")
            yield* bot.idle()
            assert.equal(native.copies().length, 2)
            yield* say(bot, memberId, "third")
            yield* TestClock.adjust("14999 millis")
            yield* bot.idle()
            assert.equal(native.copies().length, 2)
            yield* TestClock.adjust("1 millis")
            yield* bot.idle()
            assert.deepEqual(native.copies().slice(1), ["Read the new rules", "Read the new rules"])
        }),
    )
})

test("a repost that loses the race deletes its own copy and never the recorded one", async () => {
    await run([sticky()], (bot, native, memory) =>
        Effect.gen(function* () {
            memory.rejectNextPost()
            yield* say(bot, memberId, "hello")
            yield* bot.idle()
            assert.deepEqual(native.deleted(), ["1001"])
            assert.equal(memory.rows.get(channelId)!.messageId, "900")
            // The next repost builds on the recorded copy
            yield* TestClock.adjust("30 seconds")
            yield* say(bot, memberId, "again")
            yield* bot.idle()
            assert.deepEqual(native.deleted(), ["1001", "900"])
            assert.equal(memory.rows.get(channelId)!.messageId, "1002")
        }),
    )
})

test("a copy whose send had an unknown outcome is found among the 50 newest messages and deleted before the next repost", async () => {
    await run([sticky()], (bot, native, memory) =>
        Effect.gen(function* () {
            const f = bot.fixtures,
                rules = "Read the pinned rules"
            native.failNextSend()
            yield* say(bot, memberId, "hello")
            yield* bot.idle()
            assert.deepEqual(
                [native.deleted(), memory.rows.get(channelId)!.messageId, native.historyReads()],
                [[], "900", ["1"]],
            )
            // Fluxer kept that copy as 1500. Members' messages and the bot's other messages are never touched
            native.setHistory([
                f.message({ id: "1500", channel_id: channelId, author: f.botUser(), content: rules }),
                f.message({ id: "1499", channel_id: channelId, author: f.user({ id: memberId }), content: rules }),
                f.message({ id: "1498", channel_id: channelId, author: f.botUser(), content: "Another reply" }),
                f.message({ id: "900", channel_id: channelId, author: f.botUser(), content: rules }),
            ])
            yield* TestClock.adjust("30 seconds")
            yield* say(bot, memberId, "again")
            yield* bot.idle()
            assert.deepEqual(
                [native.historyReads(), native.deleted()],
                [
                    ["1", "50"],
                    ["1500", "900"],
                ],
            )
            assert.equal(memory.rows.get(channelId)!.messageId, "1001")
            // A settled channel reads only its newest message
            yield* TestClock.adjust("30 seconds")
            yield* say(bot, memberId, "once more")
            yield* bot.idle()
            assert.deepEqual(
                [native.historyReads(), native.deleted()],
                [
                    ["1", "50", "1"],
                    ["1500", "900", "1001"],
                ],
            )
        }),
    )
})

test("a copy that could not be deleted is tried again with each repost until it is gone", async () => {
    await run([sticky()], (bot, _native, memory) =>
        Effect.gen(function* () {
            // The old copy is refused twice, then Fluxer says it is gone. Every other copy is deleted at once
            const answers = [403, 503, 404],
                attempts: string[] = []
            bot.rest.respond("DELETE /channels/:id/messages/:id", (request) => {
                const id = segment(request.path, 4)
                attempts.push(id)
                const status = id === "900" ? (answers.shift() ?? 204) : 204
                return status === 204
                    ? { status }
                    : {
                          status,
                          body: { code: status === 404 ? "UNKNOWN_MESSAGE" : "MISSING_ACCESS", message: "Synthetic" },
                      }
            })
            const add = (text: string) =>
                say(bot, adminId, `!sticky add <#${channelId}> "${text}"`, commandChannel).pipe(
                    Effect.andThen(bot.idle()),
                    Effect.map(() => memory.rows.get(channelId)!.messageId!),
                )
            yield* add("One")
            assert.deepEqual(attempts, ["900"])
            const second = yield* add("Two")
            assert.deepEqual(attempts, ["900", "900", "1001"])
            const third = yield* add("Three")
            assert.equal(attempts.slice(3, 5).join(), `900,${second}`)
            // A copy that is gone is not asked about again
            yield* say(bot, adminId, `!sticky remove <#${channelId}>`, commandChannel)
            yield* bot.idle()
            assert.equal(attempts.length, 6)
            assert.equal(attempts[5], third)
        }),
    )
})

test("a channel keeps at most ten copies it could not delete", async () => {
    await run([sticky({ messageId: null })], (bot, _native, memory) =>
        Effect.gen(function* () {
            let refuse = true
            const attempts: string[] = [],
                copies: string[] = []
            bot.rest.respond("DELETE /channels/:id/messages/:id", (request) => {
                attempts.push(segment(request.path, 4))
                return refuse
                    ? { status: 403, body: { code: "MISSING_ACCESS", message: "Synthetic" } }
                    : { status: 204 }
            })
            for (let index = 0; index < 13; index++) {
                yield* say(bot, adminId, `!sticky add <#${channelId}> "Copy ${index}"`, commandChannel)
                yield* bot.idle()
                copies.push(memory.rows.get(channelId)!.messageId!)
            }
            refuse = false
            attempts.length = 0
            yield* say(bot, adminId, `!sticky remove <#${channelId}>`, commandChannel)
            yield* bot.idle()
            // Thirteen copies, of which the ten newest earlier ones and the last are still deleted, so the two oldest
            // are given up
            assert.equal(copies.length, 13)
            assert.equal(attempts.length, 11)
            assert.deepEqual([...attempts].sort(), copies.slice(2).sort())
        }),
    )
})

test("removing a sticky says when a copy could not be deleted", async () => {
    await run([sticky()], (bot, native) =>
        Effect.gen(function* () {
            bot.rest.respond("DELETE /channels/:id/messages/:id", {
                status: 403,
                body: { code: "MISSING_ACCESS", message: "Synthetic" },
            })
            yield* say(bot, adminId, `!sticky remove <#${channelId}>`, commandChannel)
            yield* bot.idle()
            assert.match(
                native.replies().at(-1)!,
                /but a copy of it could not be deleted\. Delete that message by hand$/,
            )
        }),
    )
})

test("a sticky whose channel was deleted can still be removed in chat", async () => {
    await run([sticky()], (bot, native, memory) =>
        Effect.gen(function* () {
            bot.rest.respond("GET /channels/:id", (request) =>
                segment(request.path, 2) === channelId
                    ? { status: 404, body: { code: "UNKNOWN_CHANNEL", message: "Unknown Channel" } }
                    : { body: bot.fixtures.channel({ id: segment(request.path, 2), type: 0 }) },
            )
            yield* say(bot, adminId, `!sticky remove ${channelId}`, commandChannel)
            yield* bot.idle()
            assert.equal(memory.rows.size, 0)
            assert.match(native.replies().at(-1)!, /^Sticky message removed from /)
        }),
    )
})

test("managers add, change and remove stickies in chat, and other members are refused", async () => {
    await run([], (bot, native, memory) =>
        Effect.gen(function* () {
            yield* say(bot, memberId, `!sticky add <#${channelId}> "Welcome in"`, "5002")
            yield* bot.idle()
            assert.deepEqual(native.replies(), [
                "Only the server owner or members with Manage community can manage sticky messages",
            ])
            yield* say(bot, adminId, `!sticky add <#${channelId}> "Welcome in"`, "5002")
            yield* bot.idle()
            // A new sticky is posted at once
            assert.deepEqual(native.copies(), ["Welcome in"])
            assert.equal(memory.rows.get(channelId)!.messageId, "1002")
            yield* say(bot, adminId, `!sticky interval <#${channelId}> 120`, "5002")
            yield* bot.idle()
            assert.equal(memory.rows.get(channelId)!.intervalSeconds, 120)
            assert.deepEqual(native.deleted(), ["1002"])
            yield* say(bot, adminId, `!sticky remove <#${channelId}>`, "5002")
            yield* bot.idle()
            assert.equal(memory.rows.size, 0)
            assert.deepEqual(native.deleted(), ["1002", "1004"])
            // A removed sticky no longer reposts
            yield* say(bot, memberId, "hello")
            yield* bot.idle()
            assert.equal(native.copies().length, 2)
            assert.deepEqual(
                memory.calls.filter((call) => call.method === "manage").map((call) => call.input),
                [
                    { type: "set", channelId, content: "Welcome in" },
                    { type: "set", channelId, intervalSeconds: 120 },
                    { type: "remove", channelId },
                ],
            )
        }),
    )
})

test("an applied dashboard change reloads the stickies, posts a changed one at once and deletes a removed one's last copy", async (t) => {
    let jobs: DashboardConfigurationReadyJob[] = []
    mockBackend(t, (call) => {
        if (call.path === "/dashboard-configuration/ready") return { jobs }
        assert.equal(call.path, "/dashboard-configuration/execute")
        const { native: _native, ...stored } = jobs[0]!
        return { job: { ...stored, state: "applied" } }
    })
    await run([sticky(), sticky({ channelId: "5009", messageId: "901" })], (bot, native, memory) =>
        Effect.gen(function* () {
            const f = bot.fixtures,
                config = {
                    token,
                    serverId: f.ids.guild,
                    backend: { url: "https://synthetic.invalid", secret: Redacted.make("synthetic-backend-secret") },
                }
            bot.rest.respond("GET /users/@me", { body: f.botUser({ system: false }) })
            bot.rest.respond(`GET /users/${adminId}`, { body: f.user({ id: adminId, bot: false, system: false }) })
            // The backend applied the change, which the bot then reads back
            memory.rows.set(channelId, sticky({ content: "New rules", revision: 2 }))
            memory.rows.delete("5009")
            jobs = [
                {
                    family: "sticky",
                    operation: { type: "set", channelId, content: "New rules" },
                    native: { channelIds: [channelId] },
                    id: "synthetic_sticky_job",
                    actorId: adminId,
                    expectedConfigRevision: 0,
                    state: "queued",
                    createdAt: 0,
                    expiresAt: 120000,
                },
            ]
            yield* processDashboardConfigurationPass(
                config,
                bot.client as unknown as Parameters<typeof processDashboardConfigurationPass>[1],
            )
            yield* bot.idle()
            assert.deepEqual(native.copies(), ["New rules"])
            assert.deepEqual(native.deleted().sort(), ["900", "901"])
        }),
    )
})
