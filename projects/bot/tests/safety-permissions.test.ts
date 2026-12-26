import assert from "node:assert/strict"
import test from "node:test"
import { Permissions } from "@neontechspace/fluxerly/effect"
import {
    createModelFixtures,
    createTestBot,
    createTestClient,
    type TestClient,
} from "@neontechspace/fluxerly/effect/testing"
import { Clock, Deferred, Duration, Effect, Exit, Fiber } from "effect"
import { TestClock } from "effect/testing"
import {
    channelViewerRoles,
    memberTimeout,
    readSafetyAuthority,
    SafetyPermissionError,
    shareServerReads,
} from "../src/safety-permissions.ts"

function authorityRoutes(client: Pick<TestClient, "fixtures" | "rest">) {
    const f = client.fixtures
    const actorRole = f.role({ position: 10, permissions: Permissions.Administrator.toString() })
    const botRole = f.role({ position: 20, permissions: Permissions.Administrator.toString() })
    const targetId = f.nextId()
    const responses: [string, unknown][] = [
        ["GET /users/@me", f.botUser()],
        [`GET /guilds/${f.ids.guild}`, f.guild({ owner_id: f.ids.user })],
        [`GET /guilds/${f.ids.guild}/roles`, [f.role({ id: f.ids.guild, permissions: "0" }), actorRole, botRole]],
        [
            `GET /guilds/${f.ids.guild}/members/${f.ids.user}`,
            f.member({ roles: [actorRole.id], communication_disabled_until: null }),
        ],
        [
            `GET /guilds/${f.ids.guild}/members/${f.ids.bot}`,
            f.member({ user: f.botUser(), roles: [botRole.id], communication_disabled_until: null }),
        ],
        [`GET /channels/${f.ids.channel}`, f.channel()],
        [
            `GET /guilds/${f.ids.guild}/members/${targetId}`,
            f.member({ user: f.user({ id: targetId }), roles: [], communication_disabled_until: null }),
        ],
    ]
    const routes = responses.map(([path, body]) => client.rest.respond(path, { body }))
    return { routes, responses, targetId }
}

// Forks the read and returns once its provider-directed sleep has started, so clock steps never race the read
function forkUntilWait<A, E, R>(read: Effect.Effect<A, E, R>, waitMs: number) {
    return Effect.gen(function* () {
        const clock = yield* Clock.Clock
        const waiting = Deferred.makeUnsafe<void>()
        const fiber = yield* Effect.forkChild(
            read.pipe(
                Effect.provideService(Clock.Clock, {
                    ...clock,
                    sleep: (duration) =>
                        Duration.toMillis(duration) === waitMs
                            ? Deferred.succeed(waiting, undefined).pipe(Effect.andThen(clock.sleep(duration)))
                            : clock.sleep(duration),
                }),
            ),
        )
        yield* Deferred.await(waiting).pipe(
            Effect.raceFirst(Fiber.await(fiber).pipe(Effect.andThen(Effect.die("The read ended without its wait")))),
        )
        return fiber
    })
}

test("fresh native authority reads may exceed five seconds in total while each remains bounded", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const native = yield* createTestClient({
                    rest: { concurrency: 1, defaultTimeoutMs: 10_000 },
                    logging: { level: "silent" },
                })
                const { responses, targetId } = authorityRoutes(native)
                const holds = responses.map(([path, body]) => ({ hold: native.rest.hold(path), body }))
                const startedAt = yield* Clock.currentTimeMillis
                const fiber = yield* Effect.forkChild(
                    readSafetyAuthority(native.client, native.fixtures.ids.guild, native.fixtures.ids.user, {
                        permission: Permissions.ModerateMembers,
                        targetId,
                        channelId: native.fixtures.ids.channel,
                    }),
                )
                for (const { hold, body } of holds) {
                    const next = yield* Effect.raceFirst(
                        hold.request.pipe(Effect.as("request" as const)),
                        Fiber.await(fiber).pipe(Effect.as("finished" as const)),
                    )
                    assert.equal(
                        next,
                        "request",
                        "The complete authority check must not time out while individual reads remain bounded",
                    )
                    yield* TestClock.adjust("2 seconds")
                    hold.release({ body })
                }
                const result = yield* Fiber.join(fiber)
                assert.equal(result.actorId, native.fixtures.ids.user)
                assert.equal(result.target?.userId, targetId)
                assert.equal(result.actorCanManageTarget, true)
                assert.equal(result.botCanManageTarget, true)
                assert.equal((yield* Clock.currentTimeMillis) - startedAt, 14_000)
                assert.equal(native.requests().length, holds.length)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

for (const waitMs of [5000, 29000])
    test(`native authority survives a ${waitMs}ms SDK rate-limit wait and its following response`, async () => {
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const native = yield* createTestClient({ rest: { concurrency: 1 }, logging: { level: "silent" } })
                    const { routes } = authorityRoutes(native),
                        f = native.fixtures
                    const limited = native.rest.respondOnce("GET /users/@me", {
                        status: 429,
                        headers: { "Retry-After": String(waitMs / 1000) },
                        body: { retry_after: waitMs / 1000, global: false },
                    })
                    const startedAt = yield* Clock.currentTimeMillis
                    const fiber = yield* Effect.forkChild(readSafetyAuthority(native.client, f.ids.guild, f.ids.user))
                    yield* limited.next()
                    yield* TestClock.adjust(waitMs)
                    const authority = yield* Fiber.join(fiber)
                    assert.equal(authority.actorId, f.ids.user)
                    assert.equal(limited.requests().length, 1)
                    assert.equal(routes[0]!.requests().length, 1)
                    assert.equal((yield* Clock.currentTimeMillis) - startedAt, waitMs)
                }),
            ).pipe(Effect.provide(TestClock.layer())),
        )
    })

for (const [label, sdkDeadline, advance] of [
    ["one blocked native read fails at the thirty-second safety deadline", 60_000, "30 seconds"],
    ["a shorter configured native SDK deadline remains effective", 1_000, "1 second"],
] as const)
    test(label, async () => {
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const native = yield* createTestClient({
                        rest: { concurrency: 1, defaultTimeoutMs: sdkDeadline },
                        logging: { level: "silent" },
                    })
                    const { routes } = authorityRoutes(native)
                    const held = native.rest.hold("GET /users/@me")
                    const fiber = yield* Effect.forkChild(
                        readSafetyAuthority(native.client, native.fixtures.ids.guild, native.fixtures.ids.user),
                    )
                    yield* held.request
                    yield* TestClock.adjust(advance)
                    const result = yield* Fiber.await(fiber)
                    assert(Exit.isFailure(result))
                    assert(
                        result.cause.reasons.some(
                            (reason) =>
                                reason._tag === "Fail" &&
                                reason.error._tag === "SafetyPermissionError" &&
                                reason.error.stage === "permissions",
                        ),
                    )
                    const reason = result.cause.reasons.find((reason) => reason._tag === "Fail")
                    assert(reason?._tag === "Fail")
                    assert.equal(reason.error.operation, "self")
                    assert.equal(native.requests().length, 1)
                    assert(routes.slice(1).every((route) => route.requests().length === 0))
                    held.release({ body: native.fixtures.botUser() })
                }),
            ).pipe(Effect.provide(TestClock.layer())),
        )
    })

test(
    "a native rate-limit delay beyond the authorization budget retains fixed fields without another request",
    { timeout: 10_000 },
    async () => {
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const native = yield* createTestClient({
                        rest: { concurrency: 1, defaultTimeoutMs: 5_000 },
                        logging: { level: "silent" },
                    })
                    const privateBody = "Synthetic private provider body"
                    const route = native.rest.respond("GET /users/@me", {
                        status: 429,
                        headers: { "Retry-After": "61" },
                        body: { retry_after: 61, global: false, message: privateBody },
                    })
                    const startedAt = yield* Clock.currentTimeMillis
                    const result = yield* Effect.exit(
                        readSafetyAuthority(native.client, native.fixtures.ids.guild, native.fixtures.ids.user),
                    )
                    assert(Exit.isFailure(result))
                    const reason = result.cause.reasons.find((reason) => reason._tag === "Fail")
                    assert(reason?._tag === "Fail" && reason.error instanceof SafetyPermissionError)
                    assert.deepEqual(
                        { operation: reason.error.operation, status: reason.error.status },
                        { operation: "self", status: 429 },
                    )
                    assert.equal(reason.error.retryAfterMs, 61000)
                    assert.equal(JSON.stringify(reason.error).includes(privateBody), false)
                    assert.equal(route.requests().length, 1)
                    assert.equal(native.requests().length, 1)
                    assert.equal(yield* Clock.currentTimeMillis, startedAt)
                }),
            ).pipe(Effect.provide(TestClock.layer())),
        )
    },
)

test("a provider-directed read wait refreshes the full volatile authorization before exposing permissions", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const native = yield* createTestClient({
                    rest: { concurrency: 1, defaultTimeoutMs: 5000 },
                    logging: { level: "silent" },
                })
                const { routes, targetId } = authorityRoutes(native)
                const f = native.fixtures
                const ordinaryOwner = f.nextId()
                native.rest.respond(`GET /guilds/${f.ids.guild}`, { body: f.guild({ owner_id: ordinaryOwner }) })
                const limitedTarget = native.rest.respondOnce(`GET /guilds/${f.ids.guild}/members/${targetId}`, {
                    status: 429,
                    headers: { "Retry-After": "6" },
                    body: { retry_after: 6, global: false, message: "Synthetic private 429 response" },
                })
                const startedAt = yield* Clock.currentTimeMillis
                const fiber = yield* forkUntilWait(
                    readSafetyAuthority(native.client, f.ids.guild, f.ids.user, {
                        permission: Permissions.ModerateMembers,
                        targetId,
                        channelId: f.ids.channel,
                    }),
                    6000,
                )
                yield* TestClock.adjust(5999)
                assert.equal(limitedTarget.requests().length, 1, "No early manual retry is permitted")
                assert.equal(routes[6]!.requests().length, 0)
                assert.equal(routes[2]!.requests().length, 1)
                const downgraded = f.role({ permissions: "0", position: 1 })
                const refreshedRoles = native.rest.respond(`GET /guilds/${f.ids.guild}/roles`, {
                    body: [f.role({ id: f.ids.guild, permissions: "0" }), downgraded],
                })
                const refreshedActor = native.rest.respond(`GET /guilds/${f.ids.guild}/members/${f.ids.user}`, {
                    body: f.member({ roles: [downgraded.id], communication_disabled_until: null }),
                })
                const refreshedBot = native.rest.respond(`GET /guilds/${f.ids.guild}/members/${f.ids.bot}`, {
                    body: f.member({ user: f.botUser(), roles: [], communication_disabled_until: null }),
                })
                yield* TestClock.adjust(1)
                const authority = yield* Fiber.join(fiber)
                assert.equal((yield* Clock.currentTimeMillis) - startedAt, 6000)
                assert.equal(authority.nativePermissionAuthorized, false)
                assert.equal(authority.botPermissionAuthorized, false)
                assert(authority.roleIds.includes(downgraded.id))
                assert.equal(routes[0]!.requests().length, 2, "Before READY each authorization reads the bot identity")
                assert.equal(limitedTarget.requests().length + routes[6]!.requests().length, 2)
                assert.equal(refreshedRoles.requests().length, 1)
                assert.equal(refreshedActor.requests().length, 1)
                assert.equal(refreshedBot.requests().length, 1)
                assert.equal(routes[5]!.requests().length, 2)
                const paths = native.requests().map((request) => new URL(request.url).pathname)
                assert.equal(paths.filter((path) => path.endsWith(`/guilds/${f.ids.guild}`)).length, 2)
                assert(native.requests().every((request) => request.method === "GET"))
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("a learned wait the SDK refuses before sending, with no 429, still gets the single authorization wait", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const native = yield* createTestClient({
                    rest: { concurrency: 1, defaultTimeoutMs: 5000 },
                    logging: { level: "silent" },
                })
                const { routes } = authorityRoutes(native)
                const limitedSelf = native.rest.respondOnce("GET /users/@me", {
                    status: 429,
                    headers: { "Retry-After": "6" },
                    body: { retry_after: 6, global: false },
                })
                const learned = yield* Effect.exit(native.client.users.fetchSelf())
                assert(Exit.isFailure(learned))
                const startedAt = yield* Clock.currentTimeMillis
                const fiber = yield* forkUntilWait(
                    readSafetyAuthority(native.client, native.fixtures.ids.guild, native.fixtures.ids.user),
                    6000,
                )
                assert.equal(
                    limitedSelf.requests().length,
                    1,
                    "The refused read never reaches Fluxer, so it has no status",
                )
                assert.equal(routes[0]!.requests().length, 0)
                yield* TestClock.adjust(5999)
                assert.equal(routes[0]!.requests().length, 0)
                yield* TestClock.adjust(1)
                const authority = yield* Fiber.join(fiber)
                assert.equal((yield* Clock.currentTimeMillis) - startedAt, 6000)
                assert.equal(authority.botId, native.fixtures.ids.bot)
                assert.equal(routes[0]!.requests().length, 1)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("a repeated native 429 escapes the single authorization wait and prevents later dispatch", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const native = yield* createTestClient({
                    rest: { concurrency: 1, defaultTimeoutMs: 5000 },
                    logging: { level: "silent" },
                })
                const { routes } = authorityRoutes(native)
                const actor = native.rest.respond(
                    `GET /guilds/${native.fixtures.ids.guild}/members/${native.fixtures.ids.user}`,
                    { status: 429, headers: { "Retry-After": "6" }, body: { retry_after: 6, global: false } },
                )
                const write = native.rest.respond(`POST /channels/${native.fixtures.ids.channel}/messages`, {
                    body: native.fixtures.message(),
                })
                const startedAt = yield* Clock.currentTimeMillis
                const fiber = yield* forkUntilWait(
                    readSafetyAuthority(native.client, native.fixtures.ids.guild, native.fixtures.ids.user).pipe(
                        Effect.andThen(
                            native.client.messages.send(native.fixtures.ids.channel, {
                                content: "Synthetic dispatch must remain unreachable",
                            }),
                        ),
                    ),
                    6000,
                )
                yield* TestClock.adjust("6 seconds")
                const result = yield* Fiber.await(fiber)
                assert(Exit.isFailure(result))
                const reason = result.cause.reasons.find((reason) => reason._tag === "Fail")
                assert(reason?._tag === "Fail" && reason.error instanceof SafetyPermissionError)
                assert.deepEqual(
                    {
                        operation: reason.error.operation,
                        status: reason.error.status,
                        retryAfterMs: reason.error.retryAfterMs,
                    },
                    { operation: "actor", status: 429, retryAfterMs: 6000 },
                )
                assert.equal((yield* Clock.currentTimeMillis) - startedAt, 6000)
                assert.equal(actor.requests().length, 2)
                assert.equal(write.requests().length, 0)
                assert.equal(routes[4]!.requests().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("a missing provider delay and network failure never start an application authorization retry", async () => {
    for (const failure of ["missing-delay", "network"] as const)
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const native = yield* createTestClient({
                        rest: { concurrency: 1, defaultTimeoutMs: 1 },
                        logging: { level: "silent" },
                    })
                    const { routes } = authorityRoutes(native)
                    const rejected = native.rest.respond("GET /users/@me", () => {
                        if (failure === "network") throw new Error("Synthetic private network failure")
                        return { status: 429, body: { message: "Synthetic private unknown cooldown" } }
                    })
                    const startedAt = yield* Clock.currentTimeMillis
                    const result = yield* Effect.exit(
                        readSafetyAuthority(native.client, native.fixtures.ids.guild, native.fixtures.ids.user),
                    )
                    assert(Exit.isFailure(result))
                    const reason = result.cause.reasons.find((reason) => reason._tag === "Fail")
                    assert(reason?._tag === "Fail" && reason.error instanceof SafetyPermissionError)
                    assert.equal(reason.error.status, failure === "network" ? undefined : 429)
                    assert.equal(reason.error.retryAfterMs, undefined)
                    assert.equal(rejected.requests().length, 1)
                    assert(routes.every((route) => route.requests().length === 0))
                    assert.equal(yield* Clock.currentTimeMillis, startedAt)
                    assert.equal(JSON.stringify(reason.error).includes("Synthetic private"), false)
                }),
            ).pipe(Effect.provide(TestClock.layer())),
        )
})

test("the sixty-second provider wait boundary is accepted once and cancellation cannot start its refresh", async () => {
    for (const interrupted of [false, true])
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const native = yield* createTestClient({
                        rest: { concurrency: 1, defaultTimeoutMs: 5000 },
                        logging: { level: "silent" },
                    })
                    const { routes } = authorityRoutes(native)
                    const limitedSelf = native.rest.respondOnce("GET /users/@me", {
                        status: 429,
                        headers: { "Retry-After": "60" },
                        body: { retry_after: 60, global: false },
                    })
                    const startedAt = yield* Clock.currentTimeMillis
                    const fiber = yield* forkUntilWait(
                        readSafetyAuthority(native.client, native.fixtures.ids.guild, native.fixtures.ids.user),
                        60000,
                    )
                    yield* TestClock.adjust(59999)
                    assert.equal(limitedSelf.requests().length, 1)
                    assert.equal(routes[0]!.requests().length, 0)
                    if (interrupted) yield* Fiber.interrupt(fiber)
                    yield* TestClock.adjust(1)
                    const result = yield* Fiber.await(fiber)
                    assert.equal((yield* Clock.currentTimeMillis) - startedAt, 60000)
                    if (interrupted) {
                        assert(Exit.isFailure(result))
                        assert.equal(limitedSelf.requests().length, 1)
                        assert.equal(routes[0]!.requests().length, 0)
                        assert(routes.slice(1).every((route) => route.requests().length === 0))
                    } else {
                        assert(Exit.isSuccess(result))
                        assert.equal(limitedSelf.requests().length, 1)
                        assert.equal(routes[0]!.requests().length, 1)
                        assert(routes.slice(1, 5).every((route) => route.requests().length === 1))
                    }
                }),
            ).pipe(Effect.provide(TestClock.layer())),
        )
})

test("the typed absent-target 404 path remains available without discarding other target failures", async () => {
    for (const allowAbsentTarget of [true, false])
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const native = yield* createTestClient({ logging: { level: "silent" } })
                    const { targetId } = authorityRoutes(native)
                    const privateBody = "Synthetic private missing-member detail"
                    const absent = native.rest.respond(`GET /guilds/${native.fixtures.ids.guild}/members/${targetId}`, {
                        status: 404,
                        body: { code: "UNKNOWN_MEMBER", message: privateBody },
                    })
                    const result = yield* Effect.exit(
                        readSafetyAuthority(native.client, native.fixtures.ids.guild, native.fixtures.ids.user, {
                            targetId,
                            allowAbsentTarget,
                        }),
                    )
                    if (allowAbsentTarget) {
                        assert(Exit.isSuccess(result))
                        assert.equal(result.value.targetPresent, false)
                        assert.equal(result.value.target, undefined)
                    } else {
                        assert(Exit.isFailure(result))
                        const reason = result.cause.reasons.find((reason) => reason._tag === "Fail")
                        assert(reason?._tag === "Fail")
                        assert.deepEqual(
                            {
                                operation: reason.error.operation,
                                notFound: reason.error.notFound,
                                status: reason.error.status,
                            },
                            { operation: "target", notFound: true, status: 404 },
                        )
                        assert.equal(JSON.stringify(reason.error).includes(privateBody), false)
                    }
                    assert.equal(absent.requests().length, 1)
                }),
            ),
        )
})

test("a 404 that names another missing resource, or none, is no absent target", async () => {
    for (const body of [
        { code: "UNKNOWN_GUILD", message: "Synthetic missing server" },
        { message: "Synthetic 404 without a code" },
    ])
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const native = yield* createTestClient({ logging: { level: "silent" } })
                    const { targetId } = authorityRoutes(native)
                    native.rest.respond(`GET /guilds/${native.fixtures.ids.guild}/members/${targetId}`, {
                        status: 404,
                        body,
                    })
                    const result = yield* Effect.exit(
                        readSafetyAuthority(native.client, native.fixtures.ids.guild, native.fixtures.ids.user, {
                            targetId,
                            allowAbsentTarget: true,
                        }),
                    )
                    assert(Exit.isFailure(result))
                }),
            ),
        )
})

test("each authorization observes permission and membership changes", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const native = yield* createTestClient({ logging: { level: "silent" } })
                authorityRoutes(native)
                const f = native.fixtures
                const ownerId = f.nextId()
                native.rest.respond(`GET /guilds/${f.ids.guild}`, { body: f.guild({ owner_id: ownerId }) })
                const first = yield* readSafetyAuthority(native.client, f.ids.guild, f.ids.user, {
                    permission: Permissions.ModerateMembers,
                })
                assert.equal(first.nativePermissionAuthorized, true)
                const ordinaryRole = f.role({ position: 1, permissions: "0" })
                native.rest.respond(`GET /guilds/${f.ids.guild}/roles`, {
                    body: [f.role({ id: f.ids.guild, permissions: "0" }), ordinaryRole],
                })
                native.rest.respond(`GET /guilds/${f.ids.guild}/members/${f.ids.user}`, {
                    body: f.member({ roles: [ordinaryRole.id], communication_disabled_until: null }),
                })
                native.rest.respond(`GET /guilds/${f.ids.guild}/members/${f.ids.bot}`, {
                    body: f.member({ user: f.botUser(), roles: [], communication_disabled_until: null }),
                })
                const second = yield* readSafetyAuthority(native.client, f.ids.guild, f.ids.user, {
                    permission: Permissions.ModerateMembers,
                })
                assert.equal(second.botId, first.botId)
                assert.equal(second.nativePermissionAuthorized, false)
                assert.equal(second.botPermissionAuthorized, false)
                assert(second.roleIds.includes(ordinaryRole.id))
                const paths = native.requests().map((request) => new URL(request.url).pathname)
                assert.equal(paths.filter((path) => path.endsWith("/users/@me")).length, 2)
                for (const suffix of [
                    `/guilds/${f.ids.guild}`,
                    `/guilds/${f.ids.guild}/roles`,
                    `/guilds/${f.ids.guild}/members/${f.ids.user}`,
                    `/guilds/${f.ids.guild}/members/${f.ids.bot}`,
                ]) {
                    assert.equal(paths.filter((path) => path.endsWith(suffix)).length, 2)
                }
            }),
        ),
    )
})

test("authenticated identities are isolated between clients", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const native = yield* createTestClient({ logging: { level: "silent" } })
                const other = yield* createTestClient({ logging: { level: "silent" } })
                const first = authorityRoutes(native)
                authorityRoutes(other)
                const otherId = other.fixtures.nextId()
                const otherSelf = other.rest.respond("GET /users/@me", {
                    body: other.fixtures.botUser({ id: otherId }),
                })
                other.rest.respond(`GET /guilds/${other.fixtures.ids.guild}/members/${otherId}`, {
                    body: other.fixtures.member({
                        user: other.fixtures.botUser({ id: otherId }),
                        roles: [],
                        communication_disabled_until: null,
                    }),
                })
                const a = yield* readSafetyAuthority(native.client, native.fixtures.ids.guild, native.fixtures.ids.user)
                const b = yield* readSafetyAuthority(other.client, other.fixtures.ids.guild, other.fixtures.ids.user)
                assert.equal(a.botId, native.fixtures.ids.bot)
                assert.equal(b.botId, otherId)
                assert.notEqual(a.botId, b.botId)
                assert.equal(first.routes[0]!.requests().length, 1)
                assert.equal(otherSelf.requests().length, 1)
            }),
        ),
    )
})

test("an unsuccessful bot identity lookup is not cached for the next authorization", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const native = yield* createTestClient({ logging: { level: "silent" } })
                const { routes } = authorityRoutes(native)
                const rejected = native.rest.respond("GET /users/@me", {
                    status: 403,
                    body: { message: "Synthetic private rejected lookup" },
                })
                const failed = yield* Effect.exit(
                    readSafetyAuthority(native.client, native.fixtures.ids.guild, native.fixtures.ids.user),
                )
                assert(Exit.isFailure(failed))
                assert.equal(rejected.requests().length, 1)
                assert(routes.slice(1).every((route) => route.requests().length === 0))
                const accepted = native.rest.respond("GET /users/@me", { body: native.fixtures.botUser() })
                const authority = yield* readSafetyAuthority(
                    native.client,
                    native.fixtures.ids.guild,
                    native.fixtures.ids.user,
                )
                assert.equal(authority.botId, native.fixtures.ids.bot)
                assert.equal(accepted.requests().length, 1)
                assert(routes.slice(1, 5).every((route) => route.requests().length === 1))
            }),
        ),
    )
})

test("a channel's viewers are its roles only when no everyone view or member overwrite other than the bot's shows it, leaving out Administrators", () => {
    const view = Permissions.ViewChannel
    const models = createModelFixtures()
    const guild = models.guild({ id: "100" })
    const role = (id: string, permissions: bigint) => models.role({ id, guildId: guild.id, permissions })
    const roles = [
        role(guild.id, view),
        role("201", Permissions.KickMembers),
        role("202", Permissions.ManageMessages | view),
        role("203", 0n),
        role("204", Permissions.Administrator),
    ]
    const viewers = (
        permissionOverwrites: Array<{ id: string; type: "role" | "member"; allow: bigint; deny: bigint }>,
    ) =>
        channelViewerRoles({
            guild,
            roles,
            channel: models.channel({ id: "500", guildId: guild.id, permissionOverwrites }),
            botId: "900",
        })
    const hidden = { id: guild.id, type: "role" as const, allow: 0n, deny: view }
    // Hidden from everyone, so only Administrators see it
    assert.deepEqual(viewers([hidden]), [])
    // Any role the channel shows is named, whatever moderation permission it holds, for the backend to match with staff roles
    assert.deepEqual(viewers([hidden, { id: "203", type: "role", allow: view, deny: 0n }]), ["203"])
    assert.deepEqual(
        viewers([
            hidden,
            { id: "201", type: "role", allow: view, deny: 0n },
            { id: "202", type: "role", allow: view, deny: 0n },
        ]),
        ["201", "202"],
    )
    // A member overwrite shows it to someone the roles do not cover
    assert.equal(viewers([hidden, { id: "300", type: "member", allow: view, deny: 0n }]), undefined)
    // NeonFlux's own member overwrite is how it enters a staff channel, so it shows the channel to no one else
    assert.deepEqual(viewers([hidden, { id: "900", type: "member", allow: view, deny: 0n }]), [])
    // Everyone sees a channel without the deny, and an unreported channel counts as public
    assert.equal(viewers([]), undefined)
    const { permissionOverwrites: _, ...unreported } = models.channel({ id: "500", guildId: guild.id })
    assert.equal(channelViewerRoles({ guild, roles, channel: unreported, botId: "900" }), undefined)
    // A role whose server permission includes View still cannot see past the everyone deny
    assert.deepEqual(
        channelViewerRoles({
            guild,
            roles: [...roles, role("205", view)],
            channel: models.channel({ id: "500", guildId: guild.id, permissionOverwrites: [hidden] }),
            botId: "900",
        }),
        [],
    )
})

test("readSafetyAuthority marks active timeouts as actorTimedOut, clears past or null timeouts, and fails closed on unreadable timestamps", async () => {
    const cases = [
        ["null timeout", null, false],
        ["past timeout", "2020-01-01T00:00:00.000Z", false],
        ["future timeout", "2099-01-01T00:00:00.000Z", true],
    ] as const
    for (const [label, until, expectedTimedOut] of cases) {
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const native = yield* createTestClient({ logging: { level: "silent" } })
                    authorityRoutes(native)
                    const f = native.fixtures
                    native.rest.respond(`GET /guilds/${f.ids.guild}/members/${f.ids.user}`, {
                        body: f.member({
                            roles: [],
                            communication_disabled_until: until,
                        }),
                    })
                    const authority = yield* readSafetyAuthority(native.client, f.ids.guild, f.ids.user)
                    assert.equal(authority.actorTimedOut, expectedTimedOut, label)
                }),
            ),
        )
    }
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const native = yield* createTestClient({ logging: { level: "silent" } })
                authorityRoutes(native)
                const f = native.fixtures
                native.rest.respond(`GET /guilds/${f.ids.guild}/members/${f.ids.user}`, {
                    body: f.member({
                        roles: [],
                        communication_disabled_until: "not-a-timestamp",
                    }),
                })
                const exit = yield* Effect.exit(readSafetyAuthority(native.client, f.ids.guild, f.ids.user))
                assert.equal(Exit.isFailure(exit), true)
                assert.equal(
                    memberTimeout(
                        native.client,
                        { communicationDisabledUntil: "not-a-timestamp" } as never,
                        Date.now(),
                    ),
                    "unknown",
                )
            }),
        ),
    )
})

test("dashboard changes in a row share one read of the server for 5 seconds, and the member who asks is read for each", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const native = yield* createTestBot({
                    token: "synthetic",
                    events: {},
                    cache: { guilds: true, roles: true, members: true },
                    logging: { level: "silent" },
                })
                const { responses } = authorityRoutes(native),
                    { guild, user, bot } = native.fixtures.ids
                yield* native.ready()
                const read = readSafetyAuthority(native.client, guild, user)
                const count = (path: string) => native.requests().filter((request) => request.path === path).length
                const reads = () =>
                    [`/guilds/${guild}`, `/guilds/${guild}/roles`, `/guilds/${guild}/members/${bot}`].map(count)
                assert.equal((yield* read.pipe(shareServerReads)).actor.roleIds.length, 1)
                assert.deepEqual(reads(), [1, 1, 1])
                // The member lost the role in between, which the next change must see
                const [path, member] = responses.find(([route]) => route.endsWith(`/members/${user}`))!
                native.rest.respond(path, { body: { ...(member as object), roles: [] } })
                yield* TestClock.adjust("4 seconds")
                assert.equal((yield* read.pipe(shareServerReads)).actor.roleIds.length, 0)
                assert.deepEqual(reads(), [1, 1, 1])
                assert.equal(count(`/guilds/${guild}/members/${user}`), 2)
                yield* TestClock.adjust("1 second")
                yield* read.pipe(shareServerReads)
                assert.deepEqual(reads(), [2, 2, 2])
                // Everything outside the dashboard's changes reads fresh each time
                yield* read
                assert.deepEqual(reads(), [3, 3, 3])
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})
