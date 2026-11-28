import assert from "node:assert/strict"
import test from "node:test"
import type { ServiceUsage } from "@neonflux/contracts/service"
import { Effect, Layer, Logger, Queue, Redacted } from "effect"
import { TestClock } from "effect/testing"
import { countBackendRequest, readCosts } from "../src/costs.ts"
import { createUsageGuard, startUsageReporter, usageMinBatchCalls, usageReportMs } from "../src/usage.ts"
import { fakeClient } from "./backend-fake.ts"

const usage = (state: ServiceUsage["state"], calls: number, warn = false): ServiceUsage => ({
    month: "2026-10",
    calls,
    budget: 1000,
    state,
    warn,
})

test("usage reports send the calls counted since the last accepted report, and their answers set the bill guard", async () => {
    const reported: number[] = []
    let answer: unknown = usage("normal", 10)
    const client = fakeClient((call) => {
        assert.equal(call.path, "/service/usage")
        assert.equal(call.serverId, undefined)
        reported.push((call.body as { calls: number }).calls)
        return answer
    })
    const backend = {
        url: "https://synthetic-usage.invalid",
        secret: Redacted.make("synthetic-usage-secret-for-test-only"),
        client,
    }
    const logs = Effect.runSync(Queue.unbounded<string>())
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const guard = createUsageGuard(),
                    applied = yield* Queue.unbounded<ServiceUsage>()
                const observed = {
                    ...guard,
                    apply: (value: ServiceUsage) =>
                        guard.apply(value).pipe(Effect.andThen(Queue.offer(applied, value))),
                }
                const before = readCosts().backendRequests
                yield* startUsageReporter(backend, observed)
                yield* Queue.take(applied)
                assert.deepEqual(reported, [before])
                // The first answer logs the budget state once, before the guard applies it
                assert.equal(Queue.sizeUnsafe(logs), 1)
                assert.equal(yield* Queue.take(logs), "Backend budget: normal")
                // An idle tick with no new bot activity skips sending a redundant usage mutation
                yield* TestClock.adjust(usageReportMs)
                assert.equal(reported.length, 1)
                // Once enough real backend calls accumulate, a failed report keeps its calls for the next tick
                for (let index = 0; index < usageMinBatchCalls; index++) countBackendRequest("/service/work")
                answer = Response.json({ error: "Backend unavailable" }, { status: 503 })
                yield* TestClock.adjust(usageReportMs)
                assert.equal(
                    yield* Queue.take(logs),
                    "Backend usage could not be reported. The next report includes these calls",
                )
                answer = usage("warning", 650, true)
                yield* TestClock.adjust(usageReportMs)
                yield* Queue.take(applied)
                assert.deepEqual(reported.slice(1), [usageMinBatchCalls + 1, usageMinBatchCalls + 2])
                assert.equal(
                    yield* Queue.take(logs),
                    "Backend usage reached 650 of the 1000 backend calls budgeted for 2026-10",
                )
                assert.equal(guard.paused(), false)
                for (let index = 0; index < usageMinBatchCalls; index++) countBackendRequest("/service/work")
                answer = usage("paused", 900)
                yield* TestClock.adjust(usageReportMs)
                yield* Queue.take(applied)
                assert.equal(guard.paused(), true)
                assert.equal(
                    yield* Queue.take(logs),
                    "Optional work is paused at 900 of the 1000 backend calls budgeted for 2026-10. Moderation, protections and commands keep running",
                )
                // While paused, periodic ticks still poll even without new work so optional work resumes when the window resets
                answer = usage("normal", 900)
                yield* TestClock.adjust(usageReportMs)
                yield* Queue.take(applied)
                assert.equal(guard.paused(), false)
                assert.equal(yield* Queue.take(logs), "Optional work resumed")
                assert.equal(Queue.sizeUnsafe(logs), 0)
            }),
        ).pipe(
            Effect.provide(
                Layer.mergeAll(
                    Logger.layer([
                        Logger.make(({ message }) => {
                            Queue.offerUnsafe(logs, String(Array.isArray(message) ? message[0] : message))
                        }),
                    ]),
                    TestClock.layer(),
                ),
            ),
        ),
    )
    // Closing the scope flushes the final report for the last usage call's own delta
    assert.equal(reported.length, 6)
})

test("an invalid budget setting in the deployment pauses optional work until a report succeeds, while a lost report does not", async () => {
    let answer: unknown = Response.json(
        { error: "Usage budget not configured correctly", code: "USAGE_BUDGET_INVALID" },
        { status: 503 },
    )
    const client = fakeClient(() => (answer instanceof Response ? answer.clone() : answer))
    const backend = {
        url: "https://synthetic-usage.invalid",
        secret: Redacted.make("synthetic-usage-secret-for-test-only"),
        client,
    }
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const guard = createUsageGuard(),
                    reports = yield* Queue.unbounded<void>()
                const observed = {
                    ...guard,
                    apply: (value: ServiceUsage) =>
                        guard.apply(value).pipe(Effect.andThen(Queue.offer(reports, undefined))),
                    misconfigured: () => guard.misconfigured().pipe(Effect.andThen(Queue.offer(reports, undefined))),
                }
                yield* startUsageReporter(backend, observed)
                yield* Queue.take(reports)
                assert.equal(guard.paused(), true)
                answer = usage("normal", 10)
                yield* TestClock.adjust(usageReportMs)
                yield* Queue.take(reports)
                assert.equal(guard.paused(), false)
            }),
        ).pipe(Effect.provide(Layer.mergeAll(Logger.layer([]), TestClock.layer()))),
    )
})

test("the bill guard logs the budget state of its first answer only, and names a missing budget", async () => {
    const messages: unknown[] = []
    await Effect.runPromise(
        Effect.gen(function* () {
            const guard = createUsageGuard()
            yield* guard.apply({ ...usage("normal", 10), budget: null })
            yield* guard.apply(usage("normal", 20))
        }).pipe(
            Effect.provide(
                Logger.layer([
                    Logger.make(({ message }) => {
                        messages.push(Array.isArray(message) ? message[0] : message)
                    }),
                ]),
            ),
        ),
    )
    assert.deepEqual(messages, ["Backend budget: not set"])
})
