import assert from "node:assert/strict"
import test from "node:test"
import type { BackupContext } from "@neonflux/contracts/backup"
import type { ServerExportFile, ServerExportLevel, ServerExportPage } from "@neonflux/contracts/server-export"
import { createFixtures, createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Deferred, Effect } from "effect"
import { createBotOptions } from "../src/bot.ts"
import { serverExportParts } from "../src/server-export.ts"
import type { ServerExportStore } from "../src/server-export-store.ts"
import { platform, token } from "./moderation-fixture.ts"
import { shown } from "./shown.ts"

const f = createFixtures()
const levels = (from: number, count: number): ServerExportLevel[] =>
    Array.from({ length: count }, (_, i) => ({
        userId: String(100000000000000000n + BigInt(from + i)),
        xp: 400,
        level: 2,
    }))
const pages = (): ServerExportPage[] => [
    { section: "settings", family: "general", data: { prefix: "!", nickname: null }, cursor: "2" },
    {
        section: "settings",
        family: "moderation",
        data: { settings: { appealsEnabled: true }, watchlist: [{ userId: "1" }], rules: [] },
        cursor: "3",
    },
    // A later page of a family carries only the list it continues
    { section: "settings", family: "moderation", data: { watchlist: [{ userId: "2" }] }, cursor: "4" },
    { section: "levels", levels: levels(0, 500), cursor: "5" },
    { section: "levels", levels: levels(500, 500), cursor: "6" },
    {
        section: "cases",
        cases: [
            {
                caseNo: 1,
                action: "warn",
                origin: "manual",
                reason: null,
                outcome: "succeeded",
                voided: false,
                erased: true,
                createdAt: 1,
            },
        ],
        cursor: "7",
    },
    {
        section: "corrections",
        corrections: [
            { caseNo: 2, type: "reason", actorId: "1", previousReason: "", reason: "Synthetic reason", createdAt: 2 },
        ],
        cursor: "8",
    },
    { section: "appeals", appeals: [], cursor: null },
]

const expectedLevels = [...levels(0, 500), ...levels(500, 500)]
const expectedCases = pages().flatMap((page) => (page.section === "cases" ? page.cases : []))
const expectedCorrections = pages().flatMap((page) => (page.section === "corrections" ? page.corrections : []))

test("Export parts merge a family's continuing lists, split large exports into complete files under the part size and keep every record once", () => {
    const partBytes = 64 * 1024,
        parts = serverExportParts(f.ids.guild, 1, partBytes),
        files: ServerExportFile[] = []
    for (const page of pages()) {
        const full = parts.add(page)
        if (full) files.push(full)
    }
    files.push(parts.finish())
    assert.ok(files.length > 1)
    assert.deepEqual(
        files.map((file) => [file.part, file.lastPart]),
        files.map((_, i) => [i + 1, i === files.length - 1]),
    )
    for (const file of files) {
        assert.ok(Buffer.byteLength(JSON.stringify(file, null, 2)) <= partBytes, `part ${file.part}`)
        assert.deepEqual(
            [file.format, file.version, file.serverId, file.exportedAt],
            ["neonflux-server-export", 2, f.ids.guild, 1],
        )
    }
    assert.deepEqual(files[0]!.settings.moderation, {
        settings: { appealsEnabled: true },
        watchlist: [{ userId: "1" }, { userId: "2" }],
        rules: [],
    })
    // Every record comes back unchanged and in order, so a swapped member or a corrupted XP value fails
    assert.deepEqual(
        files.flatMap((file) => file.levels),
        expectedLevels,
    )
    assert.deepEqual(
        files.flatMap((file) => file.cases),
        expectedCases,
    )
    assert.deepEqual(
        files.flatMap((file) => file.corrections),
        expectedCorrections,
    )
    // A small export is one file
    const small = serverExportParts(f.ids.guild, 1)
    assert.equal(
        pages()
            .map((page) => small.add(page))
            .filter(Boolean).length,
        0,
    )
    assert.deepEqual(small.finish().levels, expectedLevels)
})

function exportStore() {
    const calls: Array<{ operation: string; input: { context: BackupContext; cursor?: string | null } }> = []
    const store: ServerExportStore = {
        start: (input) =>
            Effect.sync(() => {
                calls.push({ operation: "start", input })
                return { version: 2 as const }
            }),
        page: (input) =>
            Effect.sync(() => {
                calls.push({ operation: "page", input })
                return pages()[input.cursor === null ? 0 : Number(input.cursor) - 1]!
            }),
    }
    return { store, calls }
}

test("!export sends the owner the server's data as one JSON file in a DM, gives the server a private hint and stays silent for anyone else", async () => {
    const { store, calls } = exportStore()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { serverExport: store }),
                    ),
                    p = platform(bot)
                yield* bot.ready()
                yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: "!export" }))
                yield* bot.idle()
                assert.match(
                    (p.replies.requests()[0]!.body as { content: string }).content,
                    /direct message with NeonFlux\. Only the server owner/,
                )
                assert.equal(calls.length, 0)

                const message = { ...bot.fixtures.message({ channel_id: p.dmId, content: "!export" }) }
                delete message.guild_id
                yield* bot.emit("MESSAGE_CREATE", message)
                // Exports run beside the serial message handler, so wait for the replies themselves
                while (p.replies.requests().length < 3) yield* p.replies.next()
                yield* bot.idle()
                assert.match((p.replies.requests()[1]!.body as { content: string }).content, /has started/)
                const sent = p.replies.requests()[2]!
                assert.deepEqual(
                    sent.files.map((file) => [file.filename, file.contentType]),
                    [[`neonflux-server-export-${f.ids.guild}.json`, "application/json"]],
                )
                assert.match((sent.body as { content: string }).content, /readable JSON/)
                assert.deepEqual(
                    calls.map((call) => [call.operation, call.input.cursor]),
                    [
                        ["start", undefined],
                        ...[null, "2", "3", "4", "5", "6", "7", "8"].map((cursor) => ["page", cursor]),
                    ],
                )
                assert.ok(
                    calls.every(
                        (call) =>
                            call.input.context.ownerId === f.ids.user && call.input.context.dmChannelId === p.dmId,
                    ),
                )

                yield* bot.emit("MESSAGE_CREATE", { ...message, id: bot.fixtures.nextId(), content: "!export help" })
                while (p.replies.requests().length < 4) yield* p.replies.next()
                yield* bot.idle()
                assert.match(shown(p.replies.requests()[3]!.body), /^Server export\n[^]*Not a backup: /)

                p.guildRoute.remove()
                bot.rest.respond(`GET /guilds/${f.ids.guild}`, {
                    body: bot.fixtures.guild({ owner_id: bot.fixtures.nextId() }),
                })
                yield* bot.emit("MESSAGE_CREATE", { ...message, id: bot.fixtures.nextId() })
                yield* bot.idle()
                assert.equal(p.replies.requests().length, 4)
                assert.equal(calls.length, 9)

                // Fluxer not answering is no proof that someone is a stranger, so they learn to try again
                bot.rest.respond(`GET /guilds/${f.ids.guild}`, {
                    status: 503,
                    body: { code: "UNAVAILABLE", message: "Synthetic outage" },
                })
                yield* bot.emit("MESSAGE_CREATE", { ...message, id: bot.fixtures.nextId() })
                while (p.replies.requests().length < 5) yield* p.replies.next()
                yield* bot.idle()
                assert.match((p.replies.requests()[4]!.body as { content: string }).content, /Try again shortly/)
                assert.equal(calls.length, 9)
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

test("a second !export while one runs is answered instead of sending every file twice", async () => {
    const { store, calls } = exportStore(),
        release = Deferred.makeUnsafe<void>()
    const slow = {
        ...store,
        start: (input: Parameters<typeof store.start>[0]) =>
            store.start(input).pipe(Effect.tap(() => Deferred.await(release))),
    }
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { serverExport: slow }),
                    ),
                    p = platform(bot),
                    ask = () => {
                        const message = { ...bot.fixtures.message({ channel_id: p.dmId, content: "!export" }) }
                        delete message.guild_id
                        return bot.emit("MESSAGE_CREATE", message)
                    },
                    texts = () => p.replies.requests().map((sent) => (sent.body as { content: string }).content)
                yield* bot.ready()
                yield* ask()
                while (!calls.length) yield* Effect.sleep(5)
                yield* ask()
                while (!texts().length) yield* p.replies.next()
                assert.match(texts()[0]!, /still running/)
                yield* Deferred.succeed(release, undefined)
                while (texts().length < 3) yield* p.replies.next()
                yield* bot.idle()
                assert.equal(calls.filter((call) => call.operation === "start").length, 1)
                assert.equal(p.replies.requests().filter((sent) => sent.files.length).length, 1)
            }),
        ),
    )
})
