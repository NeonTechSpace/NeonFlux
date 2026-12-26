import assert from "node:assert/strict"
import test from "node:test"
import { createFixtures, createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Clock, Effect, Redacted } from "effect"
import { TestClock } from "effect/testing"
import { createBotOptions } from "../src/bot.ts"
import { ModerationStoreError } from "../src/moderation-store.ts"
import { boundary, platform } from "./moderation-fixture.ts"
import { rolesBoundary } from "./roles-fixture.ts"
import { greetingsBoundary } from "./welcome-fixture.ts"

const token = Redacted.make("synthetic-join-hold-token")

// Members join while the backend answers no gate, which carries the DEFCON level their roles and welcome depend on
const outage = (minutes: number, members: number) =>
    Effect.gen(function* () {
        const f = createFixtures(),
            moderation = boundary(),
            greetings = greetingsBoundary(),
            roles = rolesBoundary()
        let down = false,
            asked = 0,
            welcomed = 0,
            policies = 0
        const { gate } = moderation.store,
            { observe } = greetings.store,
            { policy } = roles.store
        moderation.store.gate = (input) =>
            Effect.suspend(() => {
                if (!down) return gate(input)
                asked++
                return Effect.fail(new ModerationStoreError({ operation: "gate", status: null }))
            })
        greetings.store.observe = (input) =>
            observe(input).pipe(
                Effect.tap(() =>
                    Effect.sync(() => {
                        if (input.operation.type === "join") welcomed++
                    }),
                ),
            )
        roles.store.policy = (input) =>
            Effect.suspend(() => {
                policies++
                return policy(input)
            })
        yield* TestClock.setTime(1700000000000)
        const bot = yield* createTestBot(
                createBotOptions(
                    { token, serverId: f.ids.guild },
                    { moderation: moderation.store, greetings: greetings.store, roles: roles.store },
                ),
            ),
            native = platform(bot),
            joinedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
        native.target.remove()
        const ids = Array.from({ length: members }, () => f.nextId())
        const member = (id: string) =>
            f.member({
                user: f.user({ id }),
                joined_at: joinedAt,
                roles: [native.targetRole.id],
                communication_disabled_until: null,
            })
        for (const id of ids) {
            bot.rest.respond(`GET /users/${id}`, { body: f.user({ id }) })
            bot.rest.respond(`GET /guilds/${f.ids.guild}/members/${id}`, { body: member(id) })
        }
        yield* bot.ready()
        yield* bot.idle()
        down = true
        for (const id of ids) yield* bot.emit("GUILD_MEMBER_ADD", { ...member(id), guild_id: f.ids.guild })
        yield* bot.idle()
        assert.deepEqual([welcomed, policies], [0, 0])
        // Another event of the server never waits for the held joins
        yield* bot.emit("MESSAGE_DELETE", { id: f.nextId(), channel_id: f.ids.channel, guild_id: f.ids.guild })
        yield* bot.idle()
        yield* TestClock.adjust(`${minutes} minutes`)
        yield* bot.idle()
        down = false
        yield* TestClock.adjust("2 minutes")
        yield* bot.idle()
        const after = { asked, welcomed, policies, failures: bot.failures().length }
        yield* TestClock.adjust("2 hours")
        yield* bot.idle()
        assert.deepEqual({ asked, welcomed, policies, failures: bot.failures().length }, after)
        return after
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))

test("members who join while the backend does not answer get their welcome and roles once it does", async () => {
    const { asked, ...rest } = await Effect.runPromise(outage(5, 6))
    assert.deepEqual(rest, { welcomed: 6, policies: 6, failures: 0 })
    // Each join asks once, and after that one try stands for all of them
    assert.ok(asked < 6 + 12, `${asked} requests`)
})

test("a join the backend could not check for a quarter of an hour is given up", async () => {
    const { asked: _asked, ...rest } = await Effect.runPromise(outage(20, 1))
    assert.deepEqual(rest, { welcomed: 0, policies: 0, failures: 0 })
})
