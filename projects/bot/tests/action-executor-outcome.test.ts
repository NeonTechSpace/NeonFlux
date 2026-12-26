import assert from "node:assert/strict"
import test from "node:test"
import type { ModerationActionGrant } from "@neonflux/contracts/moderation"
import { createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Cause, Effect, Exit, Fiber } from "effect"
import { TestClock } from "effect/testing"
import { executeAction, observeAction } from "../src/action-executor.ts"
import { platform } from "./moderation-fixture.ts"

type Bot = Effect.Success<ReturnType<typeof createTestBot>>
function timeoutGrant(bot: Bot, targetId: string, durationSeconds = 60): ModerationActionGrant {
    return {
        actionId: "synthetic_timeout",
        caseNo: 1,
        sourceId: bot.fixtures.nextId(),
        action: "timeout",
        reason: "Synthetic reason",
        targetId,
        durationSeconds,
        expectedTimeoutUntil: null,
    }
}

test("native action failures distinguish a call that was never sent or refused from lost answers and unusable success", async () => {
    for (const variation of ["local", "rejection", "server", "response", "network"] as const) {
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const bot = yield* createTestBot({ token: "synthetic-executor-token" })
                    const p = platform(bot)
                    const write = bot.rest.respond(
                        `PATCH /guilds/${bot.fixtures.ids.guild}/members/${p.targetId}`,
                        () => {
                            if (variation === "network") throw new Error("Synthetic private transport failure")
                            return variation === "rejection"
                                ? { status: 403, body: { message: "Synthetic private rejection" } }
                                : variation === "server"
                                  ? { status: 500, body: { message: "Synthetic private server failure" } }
                                  : variation === "response"
                                    ? { status: 200, body: { private: "Synthetic unusable response" } }
                                    : {
                                          body: bot.fixtures.member({
                                              user: bot.fixtures.user({ id: p.targetId }),
                                              communication_disabled_until: null,
                                          }),
                                      }
                        },
                    )
                    const result = yield* executeAction(
                        bot.client,
                        bot.fixtures.ids.guild,
                        bot.fixtures.ids.user,
                        timeoutGrant(bot, p.targetId, variation === "local" ? -1 : 60),
                        Effect.void,
                    )
                    assert.deepEqual(result, {
                        outcome: variation === "local" || variation === "rejection" ? "failed" : "uncertain",
                    })
                    assert.equal(write.requests().length, variation === "local" ? 0 : 1)
                    assert.ok(!JSON.stringify(result).includes("Synthetic private"))
                }),
            ),
        )
    }
})

test("native client closure after a recorded action request preserves uncertainty without another dispatch", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: "synthetic-executor-close-token" })
                const p = platform(bot)
                const write = bot.rest.respond(
                    `PATCH /guilds/${bot.fixtures.ids.guild}/members/${p.targetId}`,
                    () => new Promise<never>(() => {}),
                )
                const action = yield* Effect.forkChild(
                    executeAction(
                        bot.client,
                        bot.fixtures.ids.guild,
                        bot.fixtures.ids.user,
                        timeoutGrant(bot, p.targetId),
                        Effect.void,
                    ),
                )
                yield* write.next()
                yield* bot.client.shutdown()
                assert.deepEqual(yield* Fiber.join(action), { outcome: "uncertain" })
                assert.equal(write.requests().length, 1)
            }),
        ),
    )
})

test("a failed native expiry lookup cannot replace an already successful ban outcome", async () => {
    for (const variation of ["rejection", "response", "rateLimit"] as const) {
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const bot = yield* createTestBot({ token: "synthetic-executor-ban-token" })
                    const p = platform(bot)
                    const write = bot.rest.respond(`PUT /guilds/${bot.fixtures.ids.guild}/bans/${p.targetId}`, {
                        status: 204,
                    })
                    const read = bot.rest.respond(
                        `GET /guilds/${bot.fixtures.ids.guild}/bans/${p.targetId}`,
                        variation === "rejection"
                            ? { status: 403, body: { message: "Synthetic private expiry rejection" } }
                            : variation === "rateLimit"
                              ? {
                                    status: 429,
                                    headers: { "retry-after": "6" },
                                    body: { retry_after: 6, global: false },
                                }
                              : { status: 200, body: { private: "Synthetic unusable expiry response" } },
                    )
                    const selected = { ...timeoutGrant(bot, p.targetId), action: "ban" as const }
                    assert.deepEqual(
                        yield* executeAction(
                            bot.client,
                            bot.fixtures.ids.guild,
                            bot.fixtures.ids.user,
                            selected,
                            Effect.void,
                        ),
                        { outcome: "succeeded" },
                    )
                    assert.equal(write.requests().length, 1)
                    assert.equal(read.requests().length, 1)
                }),
            ),
        )
    }
})

test("native action cancellation after dispatch stays interrupted and does not invent a failed or successful outcome", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: "synthetic-executor-interrupt-token" })
                const p = platform(bot)
                const write = bot.rest.respond(
                    `PATCH /guilds/${bot.fixtures.ids.guild}/members/${p.targetId}`,
                    () => new Promise<never>(() => {}),
                )
                const action = yield* Effect.forkChild(
                    executeAction(
                        bot.client,
                        bot.fixtures.ids.guild,
                        bot.fixtures.ids.user,
                        timeoutGrant(bot, p.targetId),
                        Effect.void,
                    ),
                )
                yield* write.next()
                yield* Fiber.interrupt(action)
                const result = yield* Fiber.await(action)
                assert.ok(Exit.isFailure(result))
                assert.ok(Cause.hasInterrupts(result.cause))
                assert.equal(write.requests().length, 1)
            }),
        ),
    )
})

test("a slowmode change Fluxer makes after the 5 second deadline succeeds after one channel read, and one it did not make stays uncertain", async () => {
    for (const landed of [true, false]) {
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const bot = yield* createTestBot({ token: "synthetic-executor-slowmode-token" })
                    platform(bot)
                    const channel = (rate: number) =>
                        bot.rest.respond(`GET /channels/${bot.fixtures.ids.channel}`, {
                            body: bot.fixtures.channel({ rate_limit_per_user: rate, permission_overwrites: [] }),
                        })
                    channel(0)
                    // Fluxer never answers the change in time
                    const write = bot.rest.respond("PATCH /channels/:id", () => new Promise<never>(() => {}))
                    const grant: ModerationActionGrant = {
                        actionId: "synthetic_slowmode",
                        caseNo: 1,
                        sourceId: bot.fixtures.nextId(),
                        action: "slowmode",
                        reason: "Synthetic reason",
                        channelId: bot.fixtures.ids.channel,
                        slowmodeSeconds: 10,
                        expectedSlowmodeSeconds: 0,
                    }
                    const action = yield* Effect.forkChild(
                        executeAction(bot.client, bot.fixtures.ids.guild, bot.fixtures.ids.user, grant, Effect.void),
                    )
                    yield* write.next()
                    if (landed) channel(10)
                    yield* TestClock.adjust("6 seconds")
                    assert.deepEqual(yield* Fiber.join(action), { outcome: landed ? "succeeded" : "uncertain" })
                    assert.equal(write.requests().length, 1)
                }),
            ).pipe(Effect.provide(TestClock.layer())),
        )
    }
})

test("ban observation reads the single ban route, maps UNKNOWN_BAN to unbanned and fails on other errors", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: "synthetic-executor-observe-ban-token" })
                const p = platform(bot)
                const expires = "2026-10-05T00:00:00.000Z"
                const banRoute = `GET /guilds/${bot.fixtures.ids.guild}/bans/${p.targetId}`
                const bannedRead = bot.rest.respond(banRoute, {
                    body: {
                        user: bot.fixtures.user({ id: p.targetId }),
                        moderator_id: bot.fixtures.ids.user,
                        banned_at: "2026-10-04T00:00:00.000Z",
                        reason: "Synthetic reason",
                        expires_at: expires,
                    },
                })
                const observed = yield* observeAction(bot.client, bot.fixtures.ids.guild, {
                    action: "ban",
                    targetId: p.targetId,
                })
                assert.equal(observed.banned, true)
                assert.equal(observed.banExpiresAt, expires)
                assert.equal(bannedRead.requests().length, 1)

                bot.rest.respond(banRoute, {
                    status: 404,
                    body: { code: "UNKNOWN_BAN", message: "Synthetic unknown ban" },
                })
                const unbanned = yield* observeAction(bot.client, bot.fixtures.ids.guild, {
                    action: "unban",
                    targetId: p.targetId,
                })
                assert.equal(unbanned.banned, false)
                assert.equal(unbanned.banExpiresAt, undefined)

                for (const failure of [
                    { status: 404, body: { code: "UNKNOWN_GUILD", message: "Synthetic unknown guild" } },
                    { status: 403, body: { message: "Synthetic forbidden" } },
                ]) {
                    bot.rest.respond(banRoute, failure)
                    const result = yield* Effect.exit(
                        observeAction(bot.client, bot.fixtures.ids.guild, { action: "ban", targetId: p.targetId }),
                    )
                    assert.ok(Exit.isFailure(result))
                }
            }),
        ),
    )
})

test("a refused call failed, and an automatic timeout takes its message along even when the member cannot be timed out", async () => {
    for (const allowed of [true, false])
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const bot = yield* createTestBot({ token: "synthetic-executor-timeout-message" })
                    const p = platform(bot),
                        guild = bot.fixtures.ids.guild
                    const until = new Date(Date.now() + 60000).toISOString()
                    bot.rest.respond(
                        `PATCH /guilds/${guild}/members/${p.targetId}`,
                        allowed
                            ? {
                                  body: bot.fixtures.member({
                                      user: bot.fixtures.user({ id: p.targetId }),
                                      communication_disabled_until: until,
                                  }),
                              }
                            : { status: 403, body: { code: "MISSING_PERMISSIONS", message: "Synthetic refusal" } },
                    )
                    // Somebody else was faster, which is no failure
                    const removal = bot.rest.respond("DELETE /channels/:id/messages/:id", {
                        status: 404,
                        body: { code: "UNKNOWN_MESSAGE", message: "Unknown message" },
                    })
                    const grant = {
                        ...timeoutGrant(bot, p.targetId),
                        channelId: bot.fixtures.ids.channel,
                        messageIds: ["1456074443980899999"],
                    }
                    const result = yield* executeAction(bot.client, guild, bot.fixtures.ids.user, grant, Effect.void)
                    assert.equal(result.outcome, allowed ? "succeeded" : "failed")
                    assert.equal(removal.requests().length, 1)
                    assert.ok(removal.requests()[0]!.path.endsWith("1456074443980899999"))
                }),
            ),
        )
})

test("a finding that is only written down asks Fluxer nothing, so it cannot fail", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: "synthetic-executor-log" })
                const { expectedTimeoutUntil: _until, durationSeconds: _seconds, ...grant } = timeoutGrant(bot, "5")
                assert.deepEqual(
                    yield* executeAction(
                        bot.client,
                        bot.fixtures.ids.guild,
                        bot.fixtures.ids.user,
                        { ...grant, action: "log", channelId: "77" },
                        Effect.void,
                    ),
                    { outcome: "succeeded" },
                )
                assert.equal(bot.requests().length, 0)
            }),
        ),
    )
})

test("a check says that somebody or a channel is gone instead of failing", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: "synthetic-executor-gone" })
                const p = platform(bot),
                    guild = bot.fixtures.ids.guild
                bot.rest.respond(`GET /guilds/${guild}/members/${p.targetId}`, {
                    status: 404,
                    body: { code: "UNKNOWN_MEMBER", message: "Unknown member" },
                })
                bot.rest.respond("GET /channels/:id", {
                    status: 404,
                    body: { code: "UNKNOWN_CHANNEL", message: "Unknown channel" },
                })
                const kicked = yield* observeAction(bot.client, guild, { action: "kick", targetId: p.targetId })
                assert.equal(kicked.memberPresent, false)
                const locked = yield* observeAction(bot.client, guild, { action: "lock", channelId: "77" })
                assert.equal(locked.channelGone, true)
                assert.equal(locked.overwrite, undefined)
            }),
        ),
    )
})
