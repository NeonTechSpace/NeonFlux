import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import test from "node:test"
import { Clock, Effect, Fiber } from "effect"
import { backendClock, backendOffset, createBackendOffset, onBackendTime } from "../src/backend-clock.ts"
import { convexBackendClient } from "../src/convex-client.ts"

const START = Date.UTC(2026, 11, 29, 21, 29, 46)
/** The Date header of an answer given at a time, which leaves the milliseconds out */
const header = (at: number) => new Date(at).toUTCString()

/** Requests of a computer whose clock is ahead by so much, a few seconds apart, each answered after its own delay */
function talk(offset: ReturnType<typeof createBackendOffset>, ahead: number, requests: number, from = START) {
    for (let index = 0; index < requests; index++) {
        const sent = from + index * 4370,
            answered = sent + 20 + ((index * 37) % 90)
        offset.learn(header(answered), sent + ahead, answered + 15 + ahead)
    }
}

test("a clock that is ahead or behind is set to the backend's time from the first answer, and closer with each further one", () => {
    for (const ahead of [3200, -2700, 45000, 86400000]) {
        const offset = createBackendOffset()
        assert.equal(offset.current(), 0)
        talk(offset, ahead, 1)
        // One answer leaves at most the second its header cuts off, and the backend takes what is less than a second ahead
        assert.ok(Math.abs(offset.current() + ahead) < 700, `first ${ahead}: ${offset.current()}`)
        talk(offset, ahead, 60, START + 5000)
        assert.ok(Math.abs(offset.current() + ahead) < 120, `later ${ahead}: ${offset.current()}`)
    }
})

test("a clock that is right stays as it is, and one that is set anew is learned anew", () => {
    const offset = createBackendOffset()
    for (const ahead of [0, 180, -180]) {
        talk(offset, ahead, 40)
        assert.equal(offset.current(), 0)
    }
    // Answers without a readable time teach nothing
    offset.learn(null, START, START + 10)
    offset.learn("soon", START, START + 10)
    assert.equal(offset.current(), 0)
    talk(offset, 4000, 30, START + 600000)
    assert.ok(Math.abs(offset.current() + 4000) < 150)
    talk(offset, 0, 30, START + 1200000)
    assert.equal(offset.current(), 0)
})

test("the bot's clock moves only the time of day, never a wait or a measured duration", async () => {
    const slept: unknown[] = []
    const own: Clock.Clock = {
        currentTimeMillisUnsafe: () => START + 3000,
        currentTimeMillis: Effect.succeed(START + 3000),
        currentTimeNanosUnsafe: () => BigInt(START + 3000) * 1000000n,
        currentTimeNanos: Effect.succeed(BigInt(START + 3000) * 1000000n),
        monotonicTimeNanosUnsafe: () => 7n,
        monotonicTimeNanos: Effect.succeed(7n),
        sleep: (duration) => Effect.sync(() => void slept.push(duration)),
    }
    const clock = backendClock({ learn: () => {}, current: () => -3000 }, own)
    assert.equal(clock.currentTimeMillisUnsafe(), START)
    assert.equal(await Effect.runPromise(clock.currentTimeMillis), START)
    assert.equal(clock.currentTimeNanosUnsafe(), BigInt(START) * 1000000n)
    assert.equal(await Effect.runPromise(clock.currentTimeNanos), BigInt(START) * 1000000n)
    assert.equal(clock.monotonicTimeNanosUnsafe(), 7n)
    await Effect.runPromise(Effect.provideService(Effect.sleep("5 seconds"), Clock.Clock, clock))
    assert.equal(slept.length, 1)
})

test("the backend's answers set the clock of the whole program, work it starts beside itself included", async () => {
    // This backend lives an hour in the future, as it seems to a computer whose clock is an hour behind
    const hour = 3600000
    const server = createServer((_request, response) => {
        response.writeHead(200, { "content-type": "application/json", date: header(Date.now() + hour) })
        response.end(JSON.stringify({ status: "success", value: { fine: true }, logLines: [] }))
    })
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    try {
        const client = convexBackendClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)
        const seen = await Effect.runPromise(
            onBackendTime(
                Effect.gen(function* () {
                    const before = yield* Clock.currentTimeMillis
                    yield* Effect.promise((signal) => client.query("synthetic:query", {}, signal))
                    const beside = yield* Effect.forkChild(Clock.currentTimeMillis)
                    return [before, yield* Clock.currentTimeMillis, yield* Fiber.join(beside)]
                }),
            ),
        )
        assert.ok(Math.abs(seen[0]! - Date.now()) < 60000)
        for (const at of seen.slice(1)) assert.ok(Math.abs(at - Date.now() - hour) < 1500, String(at - Date.now()))
        assert.ok(backendOffset.current() > hour - 1500)
    } finally {
        server.close()
        server.closeAllConnections()
    }
})
