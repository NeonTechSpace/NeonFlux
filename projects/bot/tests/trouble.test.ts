import assert from "node:assert/strict"
import test from "node:test"
import { BotReport, REPORT_KINDS } from "@neonflux/contracts/setup"
import { createFixtures, createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Permissions } from "@neontechspace/fluxerly/effect"
import { Effect, Redacted, Schema } from "effect"
import { AfkStoreError, type AfkStore } from "../src/afk-store.ts"
import { createBotOptions } from "../src/bot.ts"
import { codes, errorTags, operations, reasons, routes, stages } from "../src/cause-fields.ts"
import { contained } from "../src/contained.ts"
import { RolesStoreError } from "../src/roles-store.ts"
import { createSetupStore, type SetupStore } from "../src/setup-check.ts"
import { createServerTrouble, ServerTrouble, watchFluxerly } from "../src/trouble.ts"
import { fakeClient } from "./backend-fake.ts"
import { platform, token } from "./moderation-fixture.ts"

const noStaff = { moderation: [], cases: [], automod: [], security: [], appeals: [] }

const failed = (operation: string, status = 503) =>
    contained(
        Effect.fail(new RolesStoreError({ operation, status, reason: "Synthetic member said hi" })),
        "A synthetic warning about #general",
    )

test("each server counts its own failures by kind, latest first, and forgets the quietest kind past the limit", async () => {
    const one = createServerTrouble(),
        other = createServerTrouble()
    await Effect.runPromise(
        Effect.all([failed("evaluate"), failed("list"), failed("evaluate")]).pipe(
            Effect.provideService(ServerTrouble, one),
            Effect.andThen(failed("list").pipe(Effect.provideService(ServerTrouble, other))),
            // Work that belongs to no server is only logged
            Effect.andThen(failed("list")),
        ),
    )
    const kinds = (trouble: typeof one) => trouble.list().map(({ operation, count }) => [operation, count])
    assert.deepEqual(kinds(one), [
        ["evaluate", 2],
        ["list", 1],
    ])
    assert.deepEqual(kinds(other), [["list", 1]])
    for (let status = 400; status < 400 + REPORT_KINDS; status++) one.note({ error: "RolesStoreError", status }, status)
    assert.equal(one.list().length, REPORT_KINDS)
    assert.equal(
        one.list().some((row) => row.operation === "evaluate"),
        false,
    )
})

test("the answer to a permission check carries the versions and this server's failures, without anything a person wrote", async () => {
    const reports: (BotReport | undefined)[] = []
    const setup: SetupStore = {
        recovery: () => Effect.die("unused"),
        ready: () => Effect.succeed({ queued: true }),
        status: () => Effect.succeed({ sections: [], managedRoles: [], staffRoleIds: noStaff, threadFeatures: [] }),
        record: (_serverId, _problems, { report }) =>
            Effect.sync(() => {
                reports.push(report)
                return { recorded: true }
            }),
    }
    const afk: AfkStore = {
        set: () => Effect.die("unused"),
        observe: () => Effect.fail(new AfkStoreError({ operation: "observe" })),
    }
    const fixtures = createFixtures()
    // The test client keeps its log to itself, so these stand for what a running bot's client logs
    const logged = (code: string, version?: string) =>
        Effect.annotateLogs({ "fluxerly.code": code, ...(version ? { "fluxerly.version": version } : {}) })
    const used = Effect.gen(function* () {
        yield* Effect.logInfo("Starting").pipe(logged("lifecycle.starting", "1017.1.0"))
        yield* Effect.logWarning("Shard 0 lost its connection to a private host").pipe(
            logged("lifecycle.connectionLost"),
        )
        const bot = yield* createTestBot(createBotOptions({ token, serverId: fixtures.ids.guild }, { setup, afk }))
        platform(bot, { actorPermissions: Permissions.ManageGuild })
        yield* bot.ready()
        for (const content of ["A private sentence", "!health"])
            yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content })).pipe(Effect.andThen(bot.idle()))
        // Fluxerly reports the failed handlers itself, which this test expects
        assert.ok(bot.failures().length > 0)
    })
    await Effect.runPromise(Effect.scoped(used).pipe(Effect.provide(watchFluxerly)))
    const report = reports.at(-1)!
    assert.equal(report.fluxerly, "1017.1.0")
    assert.deepEqual(
        report.fluxer.map(({ code, count }) => [code, count]),
        [["lifecycle.connectionLost", 1]],
    )
    assert.equal(report.commit, "source")
    assert.equal(report.node, process.versions.node)
    assert.deepEqual(
        report.failures.map(({ error, operation }) => [error, operation]),
        [["AfkStoreError", "observe"]],
    )
    assert.equal(JSON.stringify(report).includes("private"), false)
    assert.equal(JSON.stringify(report).includes(fixtures.ids.guild), false)
})

test("every fixed name a failure can carry fits the report, so none makes the backend refuse a check", () => {
    const report = (failure: object) =>
        Schema.decodeUnknownSync(BotReport)({
            commit: "9363a5c",
            fluxerly: "1017.1.0-nightly.20261231.1",
            node: process.versions.node,
            startedAt: 1,
            totals: { reconnects: 0, rateLimitWaits: 0, eventsDropped: 0, handlerFailures: 0 },
            failures: [{ error: "Error", count: 1, lastAt: 1, ...failure }],
            fluxer: [],
        })
    for (const [field, names] of Object.entries({
        error: errorTags,
        code: codes,
        stage: stages,
        operation: operations,
        reason: reasons,
        route: routes,
    }))
        for (const name of names) assert.doesNotThrow(() => report({ [field]: name }), name)
    for (const text of ["Synthetic member said hi", "<#1234>", "1234567890", "#general"])
        assert.throws(() => report({ reason: text }), text)
})

test("a backend that refuses the report still gets the check, and any other failure is not sent twice", async () => {
    const report: BotReport = {
        commit: "source",
        fluxerly: "1017.1.0",
        node: "26.15.0",
        startedAt: 1,
        totals: { reconnects: 0, rateLimitWaits: 0, eventsDropped: 0, handlerFailures: 0 },
        failures: [],
        fluxer: [],
    }
    for (const [status, sent, recorded] of [
        [400, [true, false], true],
        [413, [true, false], true],
        [503, [true], false],
    ] as const) {
        const bodies: object[] = []
        const store = createSetupStore({
            url: "https://synthetic.invalid",
            secret: Redacted.make("synthetic-problem-report-secret-0000000"),
            serverId: "10",
            client: fakeClient(({ body }) => {
                bodies.push(body as object)
                return "report" in (body as object)
                    ? Response.json({ error: "Refused" }, { status })
                    : { recorded: true }
            }),
        })
        const exit = await Effect.runPromiseExit(store.record("10", [], { report }))
        assert.deepEqual(
            bodies.map((body) => "report" in body),
            sent,
        )
        assert.equal(exit._tag === "Success", recorded)
    }
})
