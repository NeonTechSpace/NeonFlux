import assert from "node:assert/strict"
import test from "node:test"
import { Permissions } from "@neontechspace/fluxerly/effect"
import { createFixtures, createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Clock, Deferred, Effect } from "effect"
import { TestClock } from "effect/testing"
import { createBotOptions } from "../src/bot.ts"
import {
    processGreetingsPass,
    startGreetingsWorker,
    greetingsCandidateBudget,
    greetingsPagesPerPass,
} from "../src/welcome-worker.ts"
import { GreetingsStoreError } from "../src/welcome-store.ts"
import { greetingsBoundary } from "./welcome-fixture.ts"
import { platform, token } from "./moderation-fixture.ts"
import { shown } from "./shown.ts"

test("due candidates retain the exact pacing wake despite another row's later eligibility deadline", async () => {
    const f = createFixtures(),
        remote = greetingsBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions({ token, serverId: f.ids.guild }))
                platform(bot)
                yield* bot.ready()
                remote.store.pending = () =>
                    Effect.succeed({
                        scanAt: 0,
                        nextClaimAt: 6000,
                        nextCheckAt: 60000,
                        candidates: [
                            {
                                deliveryId: "synthetic_due",
                                route: "welcome",
                                routeRevision: 1,
                                userId: f.ids.user,
                                joinedAt: new Date(0).toISOString(),
                                memberGeneration: 1,
                                channelId: f.ids.channel,
                                hasEmbed: false,
                            },
                        ],
                    })
                const result = yield* processGreetingsPass(remote.store, f.ids.guild, bot.client)
                assert.equal(result.nextWakeAt, 6000)
                assert.equal(result.considered, 0)
                assert.equal(
                    remote.calls.some((c) => c.method === "reserve"),
                    false,
                )
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("one pass reads a bounded number of pages without due candidates and continues in a later pass", async () => {
    const f = createFixtures(),
        remote = greetingsBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions({ token, serverId: f.ids.guild }))
                platform(bot)
                yield* bot.ready()
                let reads = 0
                remote.store.pending = () =>
                    Effect.sync(() => ({
                        scanAt: 0,
                        nextClaimAt: 0,
                        candidates: [],
                        ...(++reads < 50 ? { nextCursor: `synthetic-${reads}` } : {}),
                    }))
                const result = yield* processGreetingsPass(remote.store, f.ids.guild, bot.client)
                assert.equal(reads, greetingsPagesPerPass)
                assert.deepEqual(result, { considered: 0, nextWakeAt: 60000 })
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("a later exact-member deferral cannot replace the earlier global pacing timer", async () => {
    const f = createFixtures(),
        remote = greetingsBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const scheduled = yield* Deferred.make<void>(),
                    deferred = yield* Deferred.make<void>(),
                    awakened = yield* Deferred.make<void>()
                const bot = yield* createTestBot(createBotOptions({ token, serverId: f.ids.guild }))
                platform(bot)
                yield* bot.ready()
                let globalCalls = 0
                remote.store.pending = (input) =>
                    Effect.gen(function* () {
                        if (input.userId) {
                            yield* Deferred.succeed(deferred, undefined)
                            return { scanAt: 0, candidates: [], nextClaimAt: 0, nextCheckAt: 60000 }
                        }
                        globalCalls++
                        if (globalCalls === 1) {
                            yield* Deferred.succeed(scheduled, undefined)
                            return { scanAt: 0, candidates: [], nextClaimAt: 6000 }
                        }
                        assert.equal(yield* Clock.currentTimeMillis, 6000)
                        yield* Deferred.succeed(awakened, undefined)
                        return { scanAt: 6000, candidates: [], nextClaimAt: 0 }
                    })
                const worker = yield* startGreetingsWorker(remote.store, f.ids.guild, bot.client)
                yield* Deferred.await(scheduled)
                yield* worker.notify(f.ids.user)
                yield* Deferred.await(deferred)
                yield* TestClock.adjust("6000 millis")
                yield* Deferred.await(awakened)
                assert.equal(globalCalls, 2)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("one candidate pass has a finite read budget and progresses past fresh eligibility failures", async () => {
    const f = createFixtures(),
        remote = greetingsBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions({ token, serverId: f.ids.guild })),
                    p = platform(bot)
                p.target.remove()
                const members = bot.rest.respond(`GET /guilds/${f.ids.guild}/members/${p.targetId}`, {
                    status: 403,
                    body: { message: "Synthetic unreadable member" },
                })
                let deferred = 0
                remote.store.pending = () =>
                    Effect.sync(() => ({
                        scanAt: 0,
                        nextClaimAt: 0,
                        candidates: Array.from({ length: 10 }, (_, i) => ({
                            deliveryId: `synthetic_${deferred}_${i}`,
                            route: "welcome" as const,
                            routeRevision: 1,
                            userId: p.targetId,
                            joinedAt: "2026-01-01T00:00:00Z",
                            memberGeneration: 1,
                            channelId: f.ids.channel,
                            hasEmbed: false,
                        })),
                        nextCursor: `private_synthetic_${deferred}`,
                    }))
                remote.store.defer = (input) =>
                    Effect.sync(() => {
                        assert.equal(input.reason, "eligibility")
                        deferred++
                        return { deferred: true }
                    })
                yield* bot.ready()
                const result = yield* processGreetingsPass(remote.store, f.ids.guild, bot.client)
                assert.equal(result.considered, greetingsCandidateBudget)
                assert.equal(deferred, greetingsCandidateBudget)
                assert.equal(members.requests().length, greetingsCandidateBudget)
                assert.equal(p.replies.requests().length, 0)
                assert.equal(
                    remote.calls.some((c) => c.method === "reserve" || c.method === "dispatch"),
                    false,
                )
            }),
        ),
    )
})

test("a closed greeting channel is asked about once a pass for all its greetings, and less often after every try", async () => {
    const f = createFixtures(),
        remote = greetingsBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions({ token, serverId: f.ids.guild })),
                    p = platform(bot)
                p.channel.remove()
                const channel = bot.rest.respond(`GET /channels/${f.ids.channel}`, {
                    status: 404,
                    body: { code: "UNKNOWN_CHANNEL", message: "Unknown channel" },
                })
                const waits: (number | undefined)[] = []
                remote.store.pending = () =>
                    Effect.succeed({
                        scanAt: 0,
                        nextClaimAt: 0,
                        candidates: Array.from({ length: 10 }, (_, i) => ({
                            deliveryId: `synthetic_${i}`,
                            route: "welcome" as const,
                            routeRevision: 1,
                            userId: p.targetId,
                            joinedAt: "2026-01-01T00:00:00Z",
                            memberGeneration: 1,
                            channelId: f.ids.channel,
                            hasEmbed: false,
                        })),
                    })
                remote.store.defer = (input) =>
                    Effect.sync(() => {
                        waits.push(input.channelWaitMs)
                        return { deferred: true }
                    })
                yield* bot.ready()
                // The channel was named to the server before, so nothing but the greetings reads it
                const noted = new Set([f.ids.channel]),
                    blocked = new Map<string, number>()
                for (let pass = 0; pass < 8; pass++)
                    yield* processGreetingsPass(remote.store, f.ids.guild, bot.client, undefined, noted, blocked)
                assert.equal(channel.requests().length, 8)
                assert.deepEqual(
                    waits,
                    [1, 2, 4, 8, 16, 32, 60, 60].map((minutes) => minutes * 60000),
                )
            }),
        ),
    )
})

test("a greeting channel that refuses posts is named to the server once, with its fix", async () => {
    const f = createFixtures(),
        remote = greetingsBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions({ token, serverId: f.ids.guild })),
                    p = platform(bot, { botPermissions: Permissions.ViewChannel | Permissions.SendMessages }),
                    system = bot.fixtures.channel({ id: bot.fixtures.nextId(), name: "general" }),
                    welcome = bot.fixtures.channel({
                        permission_overwrites: [
                            { id: f.ids.bot, type: 1, allow: "0", deny: Permissions.SendMessages.toString() },
                        ],
                    })
                p.channel.remove()
                bot.rest.respond("GET /channels/:id", { body: welcome })
                bot.rest.respond("GET /guilds/:id/channels", { body: [system, welcome] })
                yield* bot.ready()
                remote.store.pending = () =>
                    Effect.succeed({
                        scanAt: 0,
                        nextClaimAt: 0,
                        candidates: [
                            {
                                deliveryId: "synthetic_locked",
                                route: "welcome",
                                routeRevision: 1,
                                userId: p.targetId,
                                joinedAt: new Date(0).toISOString(),
                                memberGeneration: 1,
                                channelId: welcome.id,
                                hasEmbed: false,
                            },
                        ],
                    })
                const noted = new Set<string>()
                yield* processGreetingsPass(remote.store, f.ids.guild, bot.client, undefined, noted)
                yield* processGreetingsPass(remote.store, f.ids.guild, bot.client, undefined, noted)
                assert.deepEqual(
                    p.replies.requests().map((row) => [row.path, shown(row.body)]),
                    [
                        [
                            `/channels/${system.id}/messages`,
                            `The welcome message cannot be posted\nGrant Send messages to the NeonFlux role and allow it in <#${welcome.id}>\nOr choose another channel: \`!welcome set #channel <text>\``,
                        ],
                    ],
                )
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("a deferred candidate keeps a retry wake when no other row is waiting", async () => {
    const f = createFixtures(),
        remote = greetingsBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions({ token, serverId: f.ids.guild })),
                    p = platform(bot)
                p.channel.remove()
                bot.rest.respond(`GET /channels/${f.ids.channel}`, {
                    status: 403,
                    body: { message: "Synthetic inaccessible destination" },
                })
                yield* bot.ready()
                let deferredAt: number | undefined
                remote.store.pending = () =>
                    Effect.sync(() => ({
                        scanAt: 0,
                        nextClaimAt: 0,
                        ...(deferredAt === undefined
                            ? {
                                  candidates: [
                                      {
                                          deliveryId: "synthetic_deferred",
                                          route: "welcome" as const,
                                          routeRevision: 1,
                                          userId: p.targetId,
                                          joinedAt: "2026-01-01T00:00:00Z",
                                          memberGeneration: 1,
                                          channelId: f.ids.channel,
                                          hasEmbed: false,
                                      },
                                  ],
                              }
                            : { candidates: [], nextCheckAt: deferredAt + 60000 }),
                    }))
                remote.store.defer = () =>
                    Clock.currentTimeMillis.pipe(
                        Effect.map((now) => {
                            deferredAt = now
                            return { deferred: true }
                        }),
                    )
                const result = yield* processGreetingsPass(remote.store, f.ids.guild, bot.client)
                assert.equal(deferredAt, 0)
                assert.deepEqual(result, { considered: 1, nextWakeAt: 60000 })
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("bounded discovery completes before pending reads and continues privately on the next pass", async () => {
    const f = createFixtures(),
        remote = greetingsBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const first = yield* Deferred.make<void>(),
                    resumed = yield* Deferred.make<void>(),
                    order: string[] = []
                const bot = yield* createTestBot(createBotOptions({ token, serverId: f.ids.guild }))
                platform(bot)
                yield* bot.ready()
                remote.store.discover = (input) =>
                    Effect.sync(() => {
                        order.push(`discover:${input.cursor ?? "start"}`)
                        if (input.cursor) assert.equal(input.scanAt, 0)
                        return {
                            scanAt: input.scanAt ?? 0,
                            examined: 10,
                            queued: 0,
                            ...(input.cursor === "private_b"
                                ? {}
                                : { nextCursor: input.cursor ? "private_b" : "private_a" }),
                        }
                    })
                let pending = 0
                remote.store.pending = () =>
                    Effect.gen(function* () {
                        order.push("pending")
                        pending++
                        if (pending === 1) yield* Deferred.succeed(first, undefined)
                        else yield* Deferred.succeed(resumed, undefined)
                        return { scanAt: yield* Clock.currentTimeMillis, candidates: [], nextClaimAt: 0 }
                    })
                yield* startGreetingsWorker(remote.store, f.ids.guild, bot.client)
                yield* Deferred.await(first)
                assert.deepEqual(order, ["discover:start", "discover:private_a", "pending"])
                yield* TestClock.adjust("60000 millis")
                yield* Deferred.await(resumed)
                assert.deepEqual(order, [
                    "discover:start",
                    "discover:private_a",
                    "pending",
                    "discover:private_b",
                    "pending",
                ])
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("saved claimed deliveries are not native-retried by startup discovery or hints", async () => {
    const f = createFixtures(),
        remote = greetingsBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const observed = yield* Deferred.make<void>()
                const bot = yield* createTestBot(createBotOptions({ token, serverId: f.ids.guild })),
                    p = platform(bot)
                yield* bot.ready()
                const joinedAt = (yield* bot.client.members.fetch({ guildId: f.ids.guild, userId: p.targetId }))
                    .joinedAt
                let reads = 0,
                    reserved = 0,
                    deferred = 0
                remote.store.pending = () =>
                    Effect.gen(function* () {
                        if (++reads === 2) yield* Deferred.succeed(observed, undefined)
                        return {
                            scanAt: yield* Clock.currentTimeMillis,
                            nextClaimAt: 0,
                            candidates:
                                reads === 1
                                    ? [
                                          {
                                              deliveryId: "synthetic_claimed",
                                              route: "welcome" as const,
                                              routeRevision: 1,
                                              userId: p.targetId,
                                              joinedAt,
                                              memberGeneration: 1,
                                              channelId: f.ids.channel,
                                              hasEmbed: false,
                                          },
                                      ]
                                    : [],
                        }
                    })
                remote.store.reserve = () =>
                    Effect.suspend(() => {
                        reserved++
                        return Effect.fail(new GreetingsStoreError({ operation: "reserve", status: 409 }))
                    })
                remote.store.defer = () => Effect.sync(() => (deferred++, { deferred: false }))
                yield* startGreetingsWorker(remote.store, f.ids.guild, bot.client)
                yield* Deferred.await(observed)
                assert.equal(reserved, 1)
                assert.equal(deferred, 1)
                assert.equal(p.replies.requests().length, 0)
                assert.equal(p.open.requests().length, 0)
                assert.equal(
                    remote.calls.some((c) => c.method === "outcome" || c.method === "dispatch"),
                    false,
                )
            }),
        ),
    )
})

test(
    "due waiting discovery backlog resumes at sixty seconds without an immediate database scan loop",
    { timeout: 10000 },
    async () => {
        const f = createFixtures(),
            remote = greetingsBoundary()
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const first = yield* Deferred.make<void>(),
                        resumed = yield* Deferred.make<void>()
                    const bot = yield* createTestBot(createBotOptions({ token, serverId: f.ids.guild })),
                        p = platform(bot)
                    yield* bot.ready()
                    let discoveryReads = 0,
                        pendingReads = 0
                    remote.store.discover = (input) =>
                        Effect.sync(() => {
                            discoveryReads++
                            return {
                                scanAt: input.scanAt ?? 0,
                                examined: 10,
                                queued: 0,
                                nextCursor: `private_${discoveryReads}`,
                            }
                        })
                    remote.store.pending = () =>
                        Effect.gen(function* () {
                            pendingReads++
                            if (pendingReads === 1) yield* Deferred.succeed(first, undefined)
                            else {
                                assert.equal(yield* Clock.currentTimeMillis, 60000)
                                yield* Deferred.succeed(resumed, undefined)
                            }
                            return {
                                scanAt: yield* Clock.currentTimeMillis,
                                candidates: [],
                                nextClaimAt: 0,
                                nextCheckAt: 0,
                            }
                        })
                    yield* startGreetingsWorker(remote.store, f.ids.guild, bot.client)
                    yield* Deferred.await(first)
                    assert.equal(discoveryReads, 2)
                    yield* TestClock.adjust("60000 millis")
                    yield* Deferred.await(resumed)
                    assert.equal(discoveryReads, 4)
                    assert.equal(p.target.requests().length, 0)
                    assert.equal(p.replies.requests().length, 0)
                }),
            ).pipe(Effect.provide(TestClock.layer())),
        )
    },
)

test("a supervised discovery failure resumes one bounded server read at sixty seconds without native writes", async () => {
    const f = createFixtures(),
        remote = greetingsBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const failed = yield* Deferred.make<void>(),
                    resumed = yield* Deferred.make<void>()
                const bot = yield* createTestBot(createBotOptions({ token, serverId: f.ids.guild })),
                    p = platform(bot)
                yield* bot.ready()
                let count = 0
                remote.store.discover = () =>
                    Effect.gen(function* () {
                        if (++count === 1) {
                            yield* Deferred.succeed(failed, undefined)
                            return yield* Effect.fail(new GreetingsStoreError({ operation: "discover", status: null }))
                        }
                        assert.equal(yield* Clock.currentTimeMillis, 60000)
                        return { scanAt: 60000, examined: 0, queued: 0 }
                    })
                remote.store.pending = () =>
                    Effect.gen(function* () {
                        yield* Deferred.succeed(resumed, undefined)
                        return { scanAt: 60000, candidates: [], nextClaimAt: 0 }
                    })
                yield* startGreetingsWorker(remote.store, f.ids.guild, bot.client)
                yield* Deferred.await(failed)
                yield* TestClock.adjust("60000 millis")
                yield* Deferred.await(resumed)
                assert.equal(count, 2)
                assert.equal(p.replies.requests().length, 0)
                assert.equal(p.target.requests().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test(
    "an expired private discovery scan starts a new bounded session instead of reusing its stale cutoff",
    { timeout: 10000 },
    async () => {
        const f = createFixtures(),
            remote = greetingsBoundary()
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const paused = yield* Deferred.make<void>(),
                        resumed = yield* Deferred.make<void>(),
                        returnFirst = yield* Deferred.make<void>()
                    const bot = yield* createTestBot(createBotOptions({ token, serverId: f.ids.guild }))
                    platform(bot)
                    yield* bot.ready()
                    let reads = 0
                    remote.store.discover = (input) =>
                        Effect.gen(function* () {
                            reads++
                            if (reads <= 2)
                                return { scanAt: 0, examined: 10, queued: 0, nextCursor: `private_${reads}` }
                            assert.equal(input.cursor, undefined)
                            assert.equal(input.scanAt, undefined)
                            assert.equal(yield* Clock.currentTimeMillis, 86400001)
                            return { scanAt: 86400001, examined: 0, queued: 0 }
                        })
                    remote.store.pending = () =>
                        Effect.gen(function* () {
                            if (reads <= 2) {
                                yield* Deferred.succeed(paused, undefined)
                                yield* Deferred.await(returnFirst)
                            } else yield* Deferred.succeed(resumed, undefined)
                            return { scanAt: yield* Clock.currentTimeMillis, candidates: [], nextClaimAt: 0 }
                        })
                    const worker = yield* startGreetingsWorker(remote.store, f.ids.guild, bot.client)
                    yield* Deferred.await(paused)
                    yield* TestClock.adjust("86400001 millis")
                    yield* worker.notify()
                    yield* Deferred.succeed(returnFirst, undefined)
                    yield* Deferred.await(resumed)
                    assert.equal(reads, 3)
                }),
            ).pipe(Effect.provide(TestClock.layer())),
        )
    },
)
