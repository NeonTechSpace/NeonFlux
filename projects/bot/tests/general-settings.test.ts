import assert from "node:assert/strict"
import test from "node:test"
import { createFixtures, createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Effect, Redacted } from "effect"
import { TestClock } from "effect/testing"
import { createBotOptions } from "../src/bot.ts"
import {
    createPrefixReader,
    forgetPrefix,
    prefixRetryMs,
    prefixTtlMs,
    refreshPrefix,
    type GeneralSettingsStore,
} from "../src/general-settings.ts"
import type { AfkStore } from "../src/afk-store.ts"
import { BackendRequestError } from "../src/backend-http.ts"
import { fakeClient, quietSignal } from "./backend-fake.ts"
import { publishingBoundary } from "./publishing-fixture.ts"
import { rolesBoundary } from "./roles-fixture.ts"
import { greetingsBoundary } from "./welcome-fixture.ts"
import { eventsBoundary } from "./event-fixture.ts"
import { schedulesBoundary } from "./schedule-fixture.ts"
import { milestonesBoundary } from "./milestone-fixture.ts"
import { levelsBoundary } from "./level-fixture.ts"
import { boundary } from "./moderation-fixture.ts"

// In-memory stores for every adapter the bot reads during setup, so only the general adapter uses the backend
function offlineWorkers() {
    const publishing = publishingBoundary().store
    return {
        publishing,
        roles: rolesBoundary(publishing).store,
        greetings: greetingsBoundary().store,
        events: eventsBoundary().store,
        schedules: schedulesBoundary().store,
        milestones: milestonesBoundary().store,
        leveling: levelsBoundary().store,
        moderation: boundary().store,
        afk: {
            set: () => Effect.die("unused"),
            observe: () => Effect.succeed({ cleared: false, statuses: [] }),
        } satisfies AfkStore,
    }
}

test("gateway dispatch caches the shared prefix, refreshes dashboard changes after the TTL and keeps fixed prefix discovery", async () => {
    const fixtures = createFixtures()
    let prefix = "?",
        revision = 1,
        reads = 0,
        reason: string | undefined
    const general: GeneralSettingsStore = {
        get: () =>
            Effect.sync(() => {
                reads++
                return { prefix, replyStyle: "embed" as const, revision }
            }),
        set: (_actor, change, expected) =>
            Effect.sync(() => {
                if (expected !== revision) return { saved: false as const, conflict: true as const, revision }
                if ("prefix" in change) prefix = change.prefix
                return { saved: true as const, revision: ++revision }
            }),
        nickname: () => Effect.die("unused"),
        setNickname: () => Effect.die("unused"),
        recordNickname: () => Effect.die("unused"),
    }
    const afk: AfkStore = {
        set: (userId, value) =>
            Effect.sync(() => {
                reason = value
                return { userId, reason: value, since: 1234 }
            }),
        observe: () => Effect.succeed({ cleared: false, statuses: [] }),
    }
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const config = { token: Redacted.make("synthetic-prefix-token"), serverId: fixtures.ids.guild }
                const bot = yield* createTestBot(createBotOptions(config, { afk, general }))
                const replies = bot.rest.respond("POST /channels/:id/messages", { body: bot.fixtures.message() })
                yield* bot.ready()
                const send = (content: string) =>
                    bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content })).pipe(Effect.andThen(bot.idle()))
                for (const content of ["?ping", "!ping", "?afk Lunch", "!prefix"]) yield* send(content)
                assert.equal(reason, "Lunch")
                assert.deepEqual(
                    replies.requests().map((row) => (row.body as { content: string }).content),
                    ["Pong!", "You are now AFK. Send a message to clear your status", "Current prefix: ?"],
                )
                // One cached read serves the messages. The prefix command reads the current revision itself
                assert.equal(reads, 2)
                prefix = "::"
                revision++
                yield* send("::ping")
                assert.equal(replies.requests().length, 3)
                yield* TestClock.adjust(prefixTtlMs)
                for (const content of ["?ping", "::ping", "::afk Away again"]) yield* send(content)
                assert.equal(reason, "Away again")
                assert.deepEqual(
                    replies
                        .requests()
                        .slice(3)
                        .map((row) => (row.body as { content: string }).content),
                    ["Pong!", "You are now AFK. Send a message to clear your status"],
                )
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("symbols at the start of ordinary messages read the prefix once in an hour", async () => {
    let reads = 0
    const general = {
        get: () => Effect.sync(() => ({ prefix: "!", replyStyle: "text" as const, revision: ++reads })),
    } as unknown as GeneralSettingsStore
    await Effect.runPromise(
        Effect.gen(function* () {
            const readPrefix = createPrefixReader(general, "1")
            for (let minute = 0; minute < 59; minute++) {
                yield* readPrefix
                yield* TestClock.adjust("1 minute")
            }
            assert.equal(reads, 1)
            yield* TestClock.adjust("1 minute")
            yield* readPrefix
            assert.equal(reads, 2)
            forgetPrefix("1")
        }).pipe(Effect.provide(TestClock.layer())),
    )
})

test("a prefix changed while the bot was reading it is read again by the next command", async () => {
    let saved = "!",
        reads = 0
    const general = {
        get: () =>
            Effect.sync(() => {
                const answer = { prefix: saved, replyStyle: "text" as const, revision: 1 }
                // The website saves a new prefix after this answer was made and before it arrives
                if (!reads++) {
                    saved = "?"
                    refreshPrefix("1")
                }
                return answer
            }),
    } as unknown as GeneralSettingsStore
    const readPrefix = createPrefixReader(general, "1")
    assert.equal(await Effect.runPromise(readPrefix), "!")
    assert.equal(await Effect.runPromise(readPrefix), "?")
    assert.equal(await Effect.runPromise(readPrefix), "?")
    assert.equal(reads, 2)
    forgetPrefix("1")
})

test("a failed first prefix read caches the ! fallback for the retry interval", async () => {
    const fixtures = createFixtures()
    let reads = 0
    const general: GeneralSettingsStore = {
        get: () =>
            Effect.suspend(() => {
                reads++
                return Effect.fail(new BackendRequestError({ status: 503 }))
            }),
        set: () => Effect.die("unused"),
        nickname: () => Effect.die("unused"),
        setNickname: () => Effect.die("unused"),
        recordNickname: () => Effect.die("unused"),
    }
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                    createBotOptions(
                        { token: Redacted.make("synthetic-prefix-token"), serverId: fixtures.ids.guild },
                        { general },
                    ),
                )
                const replies = bot.rest.respond("POST /channels/:id/messages", { body: bot.fixtures.message() })
                yield* bot.ready()
                const send = (content: string) =>
                    bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content })).pipe(Effect.andThen(bot.idle()))
                for (const content of ["!ping", "?ping", "!ping"]) yield* send(content)
                assert.equal(reads, 1)
                yield* TestClock.adjust(prefixRetryMs)
                yield* send("!ping")
                assert.equal(reads, 2)
                assert.equal(replies.requests().length, 3)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("explicitly undefined store overrides keep the configured backend adapters", async () => {
    const fixtures = createFixtures(),
        scope = { mode: "single", serverIds: [fixtures.ids.guild] }
    const client = fakeClient(
        (call) =>
            call.path === "/service/scope"
                ? scope
                : call.path === "/general/get"
                  ? { prefix: "?", replyStyle: "embed", revision: 1 }
                  : Response.json({ error: "Synthetic unavailable" }, { status: 503 }),
        quietSignal,
    )
    const config = {
        token: Redacted.make("synthetic-prefix-token"),
        serverId: fixtures.ids.guild,
        backend: { url: "https://synthetic.invalid", secret: Redacted.make("synthetic-secret"), client },
    }
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions(config, { ...offlineWorkers(), general: undefined }))
                const replies = bot.rest.respond("POST /channels/:id/messages", { body: bot.fixtures.message() })
                yield* bot.ready()
                yield* bot
                    .emit("MESSAGE_CREATE", bot.fixtures.message({ content: "?ping" }))
                    .pipe(Effect.andThen(bot.idle()))
                assert.deepEqual(
                    replies.requests().map((row) => (row.body as { content: string }).content),
                    ["Pong!"],
                )
            }),
        ),
    )
})

test("prefix command replies cleanly when the general settings backend fails", async () => {
    const fixtures = createFixtures()
    const general: GeneralSettingsStore = {
        get: () => Effect.fail(new BackendRequestError({ status: 503 })),
        set: () => Effect.fail(new BackendRequestError({ status: 503 })),
        nickname: () => Effect.die("unused"),
        setNickname: () => Effect.die("unused"),
        recordNickname: () => Effect.die("unused"),
    }
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                    createBotOptions(
                        { token: Redacted.make("synthetic-prefix-token"), serverId: fixtures.ids.guild },
                        { general },
                    ),
                )
                const replies = bot.rest.respond("POST /channels/:id/messages", { body: bot.fixtures.message() })
                yield* bot.ready()
                yield* bot
                    .emit("MESSAGE_CREATE", bot.fixtures.message({ content: "!prefix" }))
                    .pipe(Effect.andThen(bot.idle()))
                assert.deepEqual(
                    replies.requests().map((row) => (row.body as { content: string }).content),
                    ["The prefix setting is unavailable right now. Try again shortly"],
                )
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})
