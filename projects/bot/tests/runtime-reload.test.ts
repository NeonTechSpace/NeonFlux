import assert from "node:assert/strict"
import test from "node:test"
import { createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Effect, Redacted } from "effect"
import { TestClock } from "effect/testing"
import { parseServerScope } from "@neonflux/contracts/service"
import { defaultAntiNukeSettings } from "@neonflux/contracts/anti-nuke"
import { createBotOptions } from "../src/bot.ts"
import { antiNukeRuntimes } from "../src/antinuke-worker.ts"
import { workKinds } from "../src/work-dispatcher.ts"
import { fakeClient } from "./backend-fake.ts"

const server = "1100000000000000004"
const reads = ["/antinuke/get", "/counters/query", "/boards/query", "/rights/get"]

/** A served server whose backend answers are scripted per path. An unscripted path answers that the backend is unavailable */
const served = (respond: (path: string) => unknown) => {
    const paths: string[] = []
    const client = fakeClient(
        (call) => {
            paths.push(call.path)
            if (call.path === "/service/installations/list") return { serverIds: [server], nextCursor: null }
            const answer = respond(call.path)
            return answer ?? Response.json({ error: "Backend unavailable" }, { status: 503 })
        },
        (_name, _args, onValue) => {
            onValue({ version: 0 })
            return () => {}
        },
    )
    const options = createBotOptions({
        token: Redacted.make("synthetic-reload-token"),
        scope: parseServerScope({ NEONFLUX_SERVER_MODE: "multi" }),
        backend: { url: "https://synthetic.invalid", secret: Redacted.make("synthetic-reload-secret"), client },
    })
    const start = Effect.gen(function* () {
        const bot = yield* createTestBot(options)
        bot.rest.respond("GET /users/@me/guilds", (request) => ({
            body: request.query.after ? [] : [bot.fixtures.guild({ id: server })],
        }))
        yield* bot.ready()
        yield* bot.idle()
        return bot
    })
    return { paths, start }
}
const rounds = (paths: readonly string[], path: string) => paths.filter((each) => each === path).length

test("a website change whose settings could not be read reaches the bot once the backend answers again", async () => {
    let due = false,
        down = false
    const enabled = { ...defaultAntiNukeSettings(), enabled: true }
    const { paths, start } = served((path) => {
        if (path === "/service/work")
            return {
                kinds: Object.fromEntries(workKinds.map((kind) => [kind, kind === "dashboard" && due ? [server] : []])),
                ...(due ? { dashboard: { [server]: ["reload"] } } : {}),
                cursor: null,
                nextDueIn: null,
            }
        if (path === "/runtime-reload/pending") return { seq: 1, families: due ? ["antinuke", "counters"] : [] }
        if (path === "/runtime-reload/ack") {
            due = false
            return { cleared: true }
        }
        if (down) return undefined
        if (path === "/antinuke/get") return { settings: rounds(paths, path) > 1 ? enabled : defaultAntiNukeSettings() }
        if (path === "/counters/query") return { enabled: false, counters: [] }
        return undefined
    })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* start
                assert.equal(antiNukeRuntimes.get(server)!.settings().enabled, false)
                due = true
                down = true
                yield* TestClock.adjust("10 minutes")
                yield* bot.idle()
                assert.equal(due, false)
                assert.equal(antiNukeRuntimes.get(server)!.settings().enabled, false)
                down = false
                yield* TestClock.adjust("10 minutes")
                yield* bot.idle()
                assert.equal(antiNukeRuntimes.get(server)!.settings().enabled, true)
                // Once read, neither is asked for again
                const settled = ["/antinuke/get", "/counters/query"].map((path) => rounds(paths, path))
                yield* TestClock.adjust("2 hours")
                yield* bot.idle()
                assert.deepEqual(
                    ["/antinuke/get", "/counters/query"].map((path) => rounds(paths, path)),
                    settled,
                )
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("counters, boards and staff rights that failed to load at the start are read again with growing pauses", async () => {
    const { paths, start } = served(() => undefined)
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* start
                const counted = () => reads.slice(1).map((path) => rounds(paths, path))
                assert.deepEqual(counted(), [1, 1, 1])
                yield* TestClock.adjust("1 minute")
                yield* bot.idle()
                assert.deepEqual(counted(), [2, 2, 2])
                // An outage of a day costs at most one read of each every ten minutes
                yield* TestClock.adjust("24 hours")
                yield* bot.idle()
                for (const count of counted()) assert.ok(count > 100 && count < 150, `${count} reads`)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})
