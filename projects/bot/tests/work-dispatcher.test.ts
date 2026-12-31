import assert from "node:assert/strict"
import test from "node:test"
import { createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Effect, Logger, Queue, Redacted } from "effect"
import { TestClock } from "effect/testing"
import type { ServiceWork, ServiceWorkKind } from "@neonflux/contracts/service"
import type { BackendClient } from "../src/config.ts"
import { METADATA_BATCH_WINDOW_MS } from "../src/metadata-log-worker.ts"
import { deriveServiceKey } from "../src/backend-http.ts"
import { parseServerScope } from "@neonflux/contracts/service"
import { createBotOptions } from "../src/bot.ts"
import {
    createWorkNotices,
    startWorkDispatcher,
    workBurst,
    workDelay,
    workKinds,
    workMinGapMs,
    workPagesPerPass,
    workDegradedPollMs,
    workSafetyPollMs,
} from "../src/work-dispatcher.ts"
import { fakeClient, quietSignal, type BackendCall } from "./backend-fake.ts"

const secret = Redacted.make("synthetic-dispatch-secret")
const noWork = Object.fromEntries(workKinds.map((kind) => [kind, []])) as unknown as Record<ServiceWorkKind, string[]>
const work = (
    kinds: Partial<Record<ServiceWorkKind, string[]>>,
    cursor: string | null = null,
    nextDueIn: number | null = null,
): ServiceWork => ({ kinds: { ...noWork, ...kinds }, cursor, nextDueIn })
const sentAt = (call: BackendCall) => (call.body as { requestedAt: number }).requestedAt
const sentCursor = (call: BackendCall) => (call.body as { cursor: unknown }).cursor
const sentHeld = (call: BackendCall) => (call.body as { held?: unknown }).held

// A scripted backend under the test clock. Each dispatch takes the next answer, or no work, and is queued for the test to
// take, so a test sees every pass in order with the clock time it ran. An answer that is a function runs while its request
// is in flight. The test drives the work signal
function scripted(answers: unknown[]) {
    return Effect.gen(function* () {
        const calls = yield* Queue.unbounded<BackendCall>(),
            subscriptions: Record<string, unknown>[] = []
        let emit: ((value: unknown) => void) | undefined,
            fail: ((error: unknown) => void) | undefined,
            connection: ((connected: boolean) => void) | undefined
        const subscribe: BackendClient["subscribe"] = (_name, args, onValue, onError, onConnectionChange) => {
            subscriptions.push(args)
            emit = onValue
            fail = onError
            connection = onConnectionChange
            return () => {
                emit = undefined
                connection = undefined
            }
        }
        const client = fakeClient((call) => {
            Queue.offerUnsafe(calls, call)
            const answer = answers.length ? answers.shift() : work({})
            return typeof answer === "function" ? answer() : answer
        }, subscribe)
        return {
            backend: { url: "https://synthetic.invalid", secret, client },
            subscriptions,
            next: Queue.take(calls),
            signal: (version: number) => Effect.sync(() => emit?.({ version })),
            signalFails: Effect.sync(() => fail?.(new Error("Synthetic subscription error"))),
            connected: (value: boolean) => Effect.sync(() => connection?.(value)),
        }
    })
}
const run = <A>(body: Effect.Effect<A, never, any>) =>
    Effect.runPromise(Effect.scoped(body).pipe(Effect.provide(TestClock.layer())) as Effect.Effect<A>)

test("a pass starts at once, binds no server, wakes every reported server and kind before its next page and returns the cursor", () =>
    run(
        Effect.gen(function* () {
            const backend = yield* scripted([
                work({ schedules: ["10"], cleanup: ["20", "10"], dashboard: ["30"] }, "synthetic_cursor"),
                work({}),
            ])
            const wakes: string[] = []
            yield* startWorkDispatcher(backend.backend, (serverId, kind) =>
                Effect.sync(() => {
                    wakes.push(`${kind} ${serverId}`)
                }),
            )
            const first = yield* backend.next
            assert.deepEqual(
                [first.path, first.serverId, sentCursor(first), sentAt(first)],
                ["/service/work", undefined, null, 0],
            )
            assert.equal(first.key, Redacted.value(deriveServiceKey(secret)))
            assert.deepEqual(backend.subscriptions, [{ key: Redacted.value(deriveServiceKey(secret)) }])
            const second = yield* backend.next
            assert.deepEqual([sentCursor(second), sentAt(second)], ["synthetic_cursor", 0])
            assert.deepEqual(wakes, ["dashboard 30", "schedules 10", "cleanup 20", "cleanup 10"])
        }),
    ))

test("full pages are read back to back up to the pass limit, and only a pass that found work continues after the gap", () =>
    run(
        Effect.gen(function* () {
            const pages = (found: boolean) =>
                Array.from({ length: workPagesPerPass }, (_, page) =>
                    work(found && page === 0 ? { levels: ["10"] } : {}, `cursor_${found}_${page}`),
                )
            const backend = yield* scripted([...pages(true), ...pages(false), work({}, "cursor_fresh")])
            yield* startWorkDispatcher(backend.backend, () => Effect.void)
            yield* backend.connected(true)
            const firstPass: BackendCall[] = []
            for (let page = 0; page < workPagesPerPass; page++) firstPass.push(yield* backend.next)
            assert.deepEqual(firstPass.map(sentAt), Array(workPagesPerPass).fill(0))
            assert.deepEqual(firstPass.map(sentCursor), [
                null,
                ...Array.from({ length: workPagesPerPass - 1 }, (_, page) => `cursor_true_${page}`),
            ])
            // The pass woke a server and left pages, so the next pass continues from its cursor as soon as the gap allows
            yield* TestClock.adjust(workMinGapMs)
            const secondPass: BackendCall[] = []
            for (let page = 0; page < workPagesPerPass; page++) secondPass.push(yield* backend.next)
            assert.deepEqual(secondPass.map(sentAt), Array(workPagesPerPass).fill(workMinGapMs))
            assert.equal(sentCursor(secondPass[0]!), `cursor_true_${workPagesPerPass - 1}`)
            // Pages of rows no worker acts on wait for the next trigger, here the safety pass, and keep their cursor. That
            // pass reads its first page fresh, since the cursor skips every source it does not name, and holds the cursor
            // for the backend to go on with
            yield* TestClock.adjust(workMinGapMs)
            yield* TestClock.adjust(workSafetyPollMs - workMinGapMs)
            const fresh = yield* backend.next,
                resumed = yield* backend.next
            assert.deepEqual(
                [sentAt(fresh), sentCursor(fresh), sentHeld(fresh), sentCursor(resumed), sentHeld(resumed)],
                [
                    workMinGapMs + workSafetyPollMs,
                    null,
                    `cursor_false_${workPagesPerPass - 1}`,
                    "cursor_fresh",
                    undefined,
                ],
            )
        }),
    ))

test("a changed signal after pages of rows no worker acts on reads every source again, so new work is not skipped", () =>
    run(
        Effect.gen(function* () {
            const unserved = Array.from({ length: workPagesPerPass }, (_, page) => work({}, `cursor_${page}`))
            const backend = yield* scripted([...unserved, work({ dashboard: ["30"] })])
            const wakes: string[] = []
            yield* startWorkDispatcher(backend.backend, (serverId, kind) =>
                Effect.sync(() => {
                    wakes.push(`${kind} ${serverId}`)
                }),
            )
            for (let page = 0; page < workPagesPerPass; page++) yield* backend.next
            // A new dashboard job changes the signal while the cursor still names only the unserved source
            yield* backend.signal(1)
            const next = yield* backend.next
            assert.deepEqual([sentAt(next), sentCursor(next)], [0, null])
            assert.deepEqual(wakes, ["dashboard 30"])
        }),
    ))

test("a signal while the last page of a pass that woke servers is in flight still starts the next pass fresh", () =>
    run(
        Effect.gen(function* () {
            const pages: unknown[] = Array.from({ length: workPagesPerPass }, (_, page) =>
                work({ levels: ["10"] }, `cursor_${page}`),
            )
            const backend = yield* scripted(pages)
            // The signal changes while the last page of the pass is in flight
            const last = pages[workPagesPerPass - 1]
            pages[workPagesPerPass - 1] = () => {
                Effect.runSync(backend.signal(1))
                return last
            }
            yield* startWorkDispatcher(backend.backend, () => Effect.void)
            for (let page = 0; page < workPagesPerPass; page++) yield* backend.next
            const next = yield* backend.next
            assert.deepEqual(
                [sentAt(next), sentCursor(next), sentHeld(next)],
                [0, null, `cursor_${workPagesPerPass - 1}`],
            )
        }),
    ))

test("changed work signals dispatch at once up to the burst, then every three seconds, and an unchanged signal does nothing", () =>
    run(
        Effect.gen(function* () {
            const backend = yield* scripted([])
            yield* startWorkDispatcher(backend.backend, () => Effect.void)
            assert.equal(sentAt(yield* backend.next), 0)
            // Clicks in a row each run right away. The first signal value counts as a change
            for (let version = 1; version < workBurst; version++) {
                yield* TestClock.adjust(100)
                yield* backend.signal(version)
                assert.equal(sentAt(yield* backend.next), version * 100)
            }
            const last = (workBurst - 1) * 100
            yield* backend.signal(workBurst - 1)
            // A stream of changes goes on at the usual pace
            yield* backend.signal(workBurst)
            yield* TestClock.adjust(workMinGapMs - 1)
            yield* TestClock.adjust(1)
            assert.equal(sentAt(yield* backend.next), last + workMinGapMs)
            yield* backend.signal(workBurst + 1)
            yield* TestClock.adjust(workMinGapMs)
            assert.equal(sentAt(yield* backend.next), last + 2 * workMinGapMs)
            // After a quiet time the next change runs at once again
            yield* TestClock.adjust(workBurst * workMinGapMs)
            yield* backend.signal(workBurst + 2)
            assert.equal(sentAt(yield* backend.next), last + (2 + workBurst) * workMinGapMs)
        }),
    ))

test("due times from a dispatch and from mutation answers set the timer, and a safety pass runs every ten minutes while push is connected", () =>
    run(
        Effect.gen(function* () {
            const backend = yield* scripted([work({}, null, 60000)]),
                notices = createWorkNotices()
            yield* startWorkDispatcher(backend.backend, () => Effect.void, notices)
            yield* backend.connected(true)
            assert.equal(sentAt(yield* backend.next), 0)
            yield* TestClock.adjust(59999)
            yield* TestClock.adjust(1)
            assert.equal(sentAt(yield* backend.next), 60000)
            // A mutation answer reports work due ten seconds later
            yield* Effect.sync(() => notices.report(70000))
            yield* TestClock.adjust(10000)
            assert.equal(sentAt(yield* backend.next), 70000)
            // A report already due waits only for the gap
            yield* Effect.sync(() => notices.report(70000))
            yield* TestClock.adjust(workMinGapMs)
            assert.equal(sentAt(yield* backend.next), 70000 + workMinGapMs)
            yield* TestClock.adjust(workSafetyPollMs)
            assert.equal(sentAt(yield* backend.next), 70000 + workMinGapMs + workSafetyPollMs)
        }),
    ))

test("a changed signal during a backoff gets one early probe per interval, after the usual gap", () =>
    run(
        Effect.gen(function* () {
            const unavailable = () => Response.json({ error: "Backend unavailable" }, { status: 503 })
            const backend = yield* scripted([unavailable(), unavailable(), unavailable()])
            yield* startWorkDispatcher(backend.backend, () => Effect.void)
            assert.equal(sentAt(yield* backend.next), 0)
            // The first signal value is a change. The probe waits for the gap, not for the ten-second backoff
            yield* backend.signal(1)
            yield* TestClock.adjust(workMinGapMs)
            assert.equal(sentAt(yield* backend.next), workMinGapMs)
            // The failed probe started a new interval and spent its probe, so another change waits for the retry
            yield* backend.signal(2)
            yield* TestClock.adjust(workDelay(2) - 1)
            yield* TestClock.adjust(1)
            assert.equal(sentAt(yield* backend.next), workMinGapMs + workDelay(2))
            // The retry's own interval has a probe again, and the backend answering ends the backoff
            yield* backend.signal(3)
            yield* TestClock.adjust(workMinGapMs)
            assert.equal(sentAt(yield* backend.next), 2 * workMinGapMs + workDelay(2))
        }),
    ))

test("failures back off from ten seconds to five minutes, restart the cursor and wake nothing", () =>
    run(
        Effect.gen(function* () {
            const failures: unknown[] = [
                Response.json({ error: "Backend unavailable" }, { status: 503 }),
                Response.json({ error: "Unauthorized" }, { status: 401 }),
                work({}).kinds,
                { kinds: { ...noWork, cleanup: ["01"] }, cursor: null, nextDueIn: null },
                { kinds: { ...noWork, cleanup: ["10", "10"] }, cursor: null, nextDueIn: null },
                { kinds: noWork, cursor: "", nextDueIn: null },
                {
                    kinds: { ...noWork, metadata: Array.from({ length: 101 }, (_, index) => String(100 + index)) },
                    cursor: null,
                    nextDueIn: null,
                },
                { kinds: noWork, cursor: null, nextDueIn: -1 },
                { kinds: noWork, cursor: null },
            ]
            const backend = yield* scripted([
                work({ schedules: ["10"] }, "synthetic_cursor"),
                ...failures,
                work({ levels: ["10"] }),
            ])
            const wakes: string[] = []
            yield* startWorkDispatcher(backend.backend, (serverId, kind) =>
                Effect.sync(() => {
                    wakes.push(`${kind} ${serverId}`)
                }),
            )
            assert.equal(sentAt(yield* backend.next), 0)
            // The cursor continues the same pass, whose next page fails
            const first = yield* backend.next
            assert.deepEqual([sentAt(first), sentCursor(first)], [0, "synthetic_cursor"])
            let time = 0
            for (let failure = 1; failure <= failures.length; failure++) {
                yield* TestClock.adjust(workDelay(failure) - 1)
                yield* TestClock.adjust(1)
                time += workDelay(failure)
                const retry = yield* backend.next
                assert.deepEqual([sentAt(retry), sentCursor(retry)], [time, null])
            }
            assert.deepEqual(
                failures.map((_, index) => workDelay(index + 1)),
                [10000, 20000, 40000, 80000, 160000, 300000, 300000, 300000, 300000],
            )
            assert.deepEqual(wakes, ["schedules 10", "levels 10"])
        }),
    ))

test("a failing wake neither stops the dispatcher nor skips the other wakes, and a broken subscription leaves timed passes", () =>
    run(
        Effect.gen(function* () {
            const backend = yield* scripted([work({ schedules: ["10", "20"] }), work({ schedules: ["20"] })])
            const wakes: string[] = []
            yield* startWorkDispatcher(backend.backend, (serverId) =>
                serverId === "10"
                    ? Effect.die(new Error("Synthetic worker stopped"))
                    : Effect.sync(() => {
                          wakes.push(serverId)
                      }),
            )
            yield* backend.next
            yield* backend.signalFails
            yield* TestClock.adjust(workDegradedPollMs)
            assert.equal(sentAt(yield* backend.next), workDegradedPollMs)
            yield* TestClock.adjust(workDegradedPollMs)
            yield* backend.next
            assert.deepEqual(wakes, ["20", "20"])
        }),
    ))

// A multi-mode bot with every worker started. Worker functions answer 503, which still proves that a wake ran the
// worker's pass. The test clock keeps request timeouts and later passes from running, so the first pass waits for the test
const serverA = "1100000000000000001",
    serverB = "1100000000000000002"
const workerPaths: Record<ServiceWorkKind, string> = {
    dashboard: "/dashboard-roles/ready",
    verification: "/verification/ready",
    unverified: "/verification/waits",
    events: "/events/delivery",
    schedules: "/schedules/delivery",
    milestones: "/milestones/delivery",
    suggestions: "/suggestions/work",
    cleanup: "/cleanup/work",
    metadata: "/metadata-logs/work",
    levels: "/levels/work",
    autorole: "/roles/waits",
    temproles: "/temproles/work",
    helpdesk: "/helpdesk/work",
    tickets: "/tickets/work",
    lfg: "/lfg/work",
    youtube: "/youtube/work",
    twitch: "/twitch/work",
    feed: "/feed/work",
    reminders: "/reminders/work",
    giveaways: "/giveaways/work",
    board: "/boards/work",
    lockdown: "/lockdown/work",
    jail: "/jail/due",
}
type Seen = { path: string; server: string | undefined; body: unknown }
function multiBackend(firstPass: Promise<ServiceWork>, setupHold?: Promise<void>) {
    const active = new Set([serverA, serverB]),
        seen: Seen[] = [],
        waiters = new Map<string, () => void>(),
        changes: string[] = []
    let passes = 0
    const called = (path: string, server: string) =>
        new Promise<void>((resolve) => {
            if (seen.some((request) => request.path === path && request.server === server)) resolve()
            else waiters.set(`${path} ${server}`, resolve)
        })
    const client = fakeClient(async (call) => {
        const { path } = call,
            body = (call.body ?? {}) as { serverId?: string },
            server = call.serverId
        seen.push({ path, server, body })
        waiters.get(`${path} ${server}`)?.()
        if (path === "/service/scope") return { mode: "multi" }
        if (path === "/service/installations/list") return { serverIds: [...active], nextCursor: null }
        if (path === "/service/installations/leave") {
            changes.push(`leave ${body.serverId}`)
            active.delete(body.serverId!)
            return { serverId: body.serverId, active: false }
        }
        if (path === "/service/work") return passes++ === 0 ? await firstPass : work({})
        if (!active.has(server!))
            return Response.json({ error: "Server not allowed", code: "NEONFLUX_SCOPE_DENIED" }, { status: 403 })
        // A held setup keeps server A starting until the test releases it
        if (path === "/publishing/observe" && server === serverA) await setupHold
        if (path === "/publishing/observe" || path === "/roles/observe") return { uncertainAttempts: 0 }
        if (path === "/roles/reaction-jobs") return { type: "jobs", jobs: [] }
        if (path === "/moderation/gate")
            return {
                allowed: true,
                defcon: 3,
                messageProtectionEnabled: false,
                joinProtectionEnabled: false,
                botMessageProtectionEnabled: false,
            }
        if (path === "/afk/observe") return { cleared: false, statuses: [] }
        return Response.json({ error: "Backend unavailable" }, { status: 503 })
    }, quietSignal)
    // At a server's start the bot asks whether message events are logged and whether it kicks who does not verify. Neither is a worker pass
    const startRead = (request: Seen) =>
        ["messages", "add"].includes((request.body as { operation?: { type?: string } }).operation?.type ?? "")
    const workerCalls = (server: string) =>
        seen
            .filter(
                (request) =>
                    request.server === server &&
                    Object.values(workerPaths).includes(request.path) &&
                    !startRead(request),
            )
            .map((request) => request.path)
    return { client, seen, called, changes, workerCalls }
}
function multiBot(client: BackendClient) {
    return Effect.gen(function* () {
        const config = {
            token: Redacted.make("synthetic-token"),
            scope: parseServerScope({ NEONFLUX_SERVER_MODE: "multi" }),
            backend: { url: "https://synthetic.invalid", secret, client },
            websiteUrl: "https://dashboard.synthetic.invalid",
        }
        const bot = yield* createTestBot(createBotOptions(config))
        bot.rest.respond("GET /users/@me/guilds", (request) => ({
            body: request.query.after ? [] : [serverA, serverB].map((id) => bot.fixtures.guild({ id })),
        }))
        yield* bot.ready()
        // A reply proves that server's runtime finished starting its workers
        for (const guild_id of [serverA, serverB]) {
            yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: "!ping", guild_id }))
            yield* bot.idle()
        }
        return bot
    })
}

test("the bot's one dispatcher wakes every polled worker of a reported server and only the reported kinds of another", async () => {
    let release!: (value: ServiceWork) => void
    const state = multiBackend(
        new Promise((resolve) => {
            release = resolve
        }),
    )
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* multiBot(state.client)
                assert.deepEqual(state.workerCalls(serverA), [])
                assert.deepEqual(state.workerCalls(serverB), [])
                // Levels is woken last, so a wrong wake of server B's other workers would run before its level worker
                assert.equal(workKinds.at(-1), "levels")
                release(
                    work({
                        ...Object.fromEntries(workKinds.map((kind) => [kind, [serverA]])),
                        levels: [serverA, serverB],
                    }),
                )
                yield* Effect.promise(() =>
                    Promise.all([
                        ...Object.values(workerPaths)
                            .filter((path) => path !== workerPaths.metadata)
                            .map((path) => state.called(path, serverA)),
                        state.called("/levels/work", serverB),
                    ]),
                )
                // Log posts of one moment go out together, so their worker looks a moment later than the others
                yield* TestClock.adjust(METADATA_BATCH_WINDOW_MS)
                yield* Effect.promise(() => state.called(workerPaths.metadata, serverA))
                assert.deepEqual(new Set(state.workerCalls(serverA)), new Set(Object.values(workerPaths)))
                assert.deepEqual(state.workerCalls(serverB), ["/levels/work"])
                assert.equal(
                    state.seen
                        .filter((request) => request.path === "/service/work")
                        .every((request) => request.server === undefined),
                    true,
                )
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("a dashboard wake runs only the passes the dispatch names, and every pass when it names none", async () => {
    let release!: (value: ServiceWork) => void
    const state = multiBackend(
        new Promise((resolve) => {
            release = resolve
        }),
    )
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* multiBot(state.client)
                release({ ...work({ dashboard: [serverA, serverB] }), dashboard: { [serverA]: ["configuration"] } })
                yield* Effect.promise(() =>
                    Promise.all([
                        state.called("/dashboard-configuration/ready", serverA),
                        state.called("/dashboard-roles/ready", serverB),
                    ]),
                )
                assert.deepEqual(
                    state.seen
                        .filter((request) => request.server === serverA && request.path.endsWith("/ready"))
                        .map((request) => request.path),
                    ["/dashboard-configuration/ready"],
                )
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("a runtime retired after leaving its server makes no worker requests when the backend still reports it", async () => {
    let release!: (value: ServiceWork) => void
    const state = multiBackend(
        new Promise((resolve) => {
            release = resolve
        }),
    )
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* multiBot(state.client)
                yield* bot.emit("GUILD_DELETE", { id: serverA })
                yield* bot.idle()
                assert.deepEqual(state.changes, [`leave ${serverA}`])
                release(work({ schedules: [serverA, serverB], cleanup: [serverA] }))
                yield* Effect.promise(() => state.called("/schedules/delivery", serverB))
                assert.deepEqual(state.workerCalls(serverA), [])
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

// The in-memory backend answers in microtasks, so a wait that outlasts this never will. Real time, since the test clock is held
const hangGuardMs = 5000
function beforeHang(wait: Promise<void>, what: string) {
    let timer: NodeJS.Timeout | undefined
    const guard = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} never happened`)), hangGuardMs)
    })
    return Promise.race([wait, guard]).finally(() => clearTimeout(timer))
}

test("a wake for a server that is still starting reaches its worker once setup finishes", async () => {
    let release!: (value: ServiceWork) => void, finishSetup!: () => void
    const state = multiBackend(
        new Promise((resolve) => {
            release = resolve
        }),
        new Promise((resolve) => {
            finishSetup = resolve
        }),
    )
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const config = {
                    token: Redacted.make("synthetic-token"),
                    scope: parseServerScope({ NEONFLUX_SERVER_MODE: "multi" }),
                    backend: { url: "https://synthetic.invalid", secret, client: state.client },
                    websiteUrl: "https://dashboard.synthetic.invalid",
                }
                const bot = yield* createTestBot(createBotOptions(config))
                bot.rest.respond("GET /users/@me/guilds", (request) => ({
                    body: request.query.after ? [] : [serverA, serverB].map((id) => bot.fixtures.guild({ id })),
                }))
                yield* bot.ready()
                yield* Effect.promise(() => state.called("/publishing/observe", serverA))
                // Server B's levels wake runs after server A's dashboard wake, so its request proves the dispatcher is past it
                release(work({ dashboard: [serverA], levels: [serverB] }))
                yield* Effect.promise(() => state.called("/levels/work", serverB))
                assert.deepEqual(state.workerCalls(serverA), [])
                // No later pass can run under the test clock, so only the held wake can reach the worker
                finishSetup()
                yield* Effect.promise(() =>
                    beforeHang(state.called("/dashboard-roles/ready", serverA), "The held wake reaching server A"),
                )
                assert.deepEqual(state.workerCalls(serverA), ["/dashboard-roles/ready"])
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("a silent WebSocket disconnect drops safety polling to 30 seconds and reconnect restores ten minutes", () =>
    run(
        Effect.gen(function* () {
            assert.equal(workDegradedPollMs < 60000, true)
            const backend = yield* scripted([])
            yield* startWorkDispatcher(backend.backend, () => Effect.void)
            assert.equal(sentAt(yield* backend.next), 0)
            yield* backend.connected(true)
            yield* backend.connected(false)
            yield* TestClock.adjust(workDegradedPollMs)
            assert.equal(sentAt(yield* backend.next), workDegradedPollMs)
            // Reconnecting triggers a catch-up pass after the minimum gap, then returns to the healthy 10-minute interval
            yield* backend.connected(true)
            yield* TestClock.adjust(workMinGapMs)
            assert.equal(sentAt(yield* backend.next), workDegradedPollMs + workMinGapMs)
            yield* TestClock.adjust(workSafetyPollMs)
            assert.equal(sentAt(yield* backend.next), workDegradedPollMs + workMinGapMs + workSafetyPollMs)
        }),
    ))

test("push trouble is logged once when it begins and once when it ends, and a slow first connection is no trouble", () => {
    const lines: string[] = []
    return run(
        Effect.gen(function* () {
            // Work that is due right away starts a second pass while the first connection is still on its way
            const backend = yield* scripted([work({}, null, 0)])
            yield* startWorkDispatcher(backend.backend, () => Effect.void)
            yield* backend.connected(false)
            yield* backend.next
            yield* TestClock.adjust(workMinGapMs)
            yield* backend.next
            yield* TestClock.adjust(workMinGapMs)
            yield* backend.connected(true)
            yield* backend.signal(1)
            yield* TestClock.adjust(workMinGapMs)
            yield* backend.next
            assert.equal(lines.length, 0)
            yield* backend.connected(false)
            yield* TestClock.adjust(workDegradedPollMs)
            yield* backend.next
            assert.equal(lines.length, 1)
            yield* backend.connected(true)
            yield* TestClock.adjust(workMinGapMs)
            yield* backend.next
            assert.equal(lines.length, 2)
            yield* TestClock.adjust(workSafetyPollMs)
            yield* backend.next
            assert.deepEqual(
                lines.map((line) => line.split(" ")[0]),
                ["Warn", "Info"],
            )
        }).pipe(
            Effect.provide(
                Logger.layer([
                    Logger.make(({ logLevel, message }) => {
                        lines.push(`${logLevel} ${String(message)}`)
                    }),
                ]),
            ),
        ),
    )
})

test("when the WebSocket never connects at startup, polling stays at 30 seconds until it connects", () =>
    run(
        Effect.gen(function* () {
            const backend = yield* scripted([])
            yield* startWorkDispatcher(backend.backend, () => Effect.void)
            yield* backend.connected(false)
            assert.equal(sentAt(yield* backend.next), 0)
            yield* TestClock.adjust(workDegradedPollMs)
            assert.equal(sentAt(yield* backend.next), workDegradedPollMs)
            yield* TestClock.adjust(workDegradedPollMs)
            assert.equal(sentAt(yield* backend.next), 2 * workDegradedPollMs)
            // Once push finally connects, it runs a catch-up pass and switches to the healthy 10-minute interval
            yield* backend.connected(true)
            yield* TestClock.adjust(workMinGapMs)
            assert.equal(sentAt(yield* backend.next), 2 * workDegradedPollMs + workMinGapMs)
            yield* TestClock.adjust(workSafetyPollMs)
            assert.equal(sentAt(yield* backend.next), 2 * workDegradedPollMs + workMinGapMs + workSafetyPollMs)
        }),
    ))
