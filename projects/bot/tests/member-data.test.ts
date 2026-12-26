import assert from "node:assert/strict"
import test from "node:test"
import type {
    MemberDataDeletePage,
    MemberDataExportPage,
    MemberDataServerCursor,
    MemberDataServerPage,
} from "@neonflux/contracts/member-data"
import { createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Effect, Redacted } from "effect"
import { createBotOptions } from "../src/bot.ts"
import { parseMemberDataCommand } from "../src/member-data-command.ts"
import { MemberDataStoreError, type MemberDataStore } from "../src/member-data-store.ts"
import { levelingForgets } from "../src/leveling.ts"
import { shown } from "./shown.ts"

const token = Redacted.make("synthetic-neonflux-test-token")

test("!mydata parses listing with next, one server and delete by list number or server ID, export and help", () => {
    assert.deepEqual(parseMemberDataCommand("!mydata"), { type: "list" })
    assert.deepEqual(parseMemberDataCommand("!mydata next"), { type: "list", next: true })
    assert.deepEqual(parseMemberDataCommand("!mydata 2"), { type: "show", number: 2 })
    assert.deepEqual(parseMemberDataCommand("!mydata help"), { type: "help" })
    assert.deepEqual(parseMemberDataCommand("!mydata export"), { type: "export" })
    assert.deepEqual(parseMemberDataCommand("!mydata export 123456789012345678"), {
        type: "export",
        serverId: "123456789012345678",
    })
    assert.deepEqual(parseMemberDataCommand("!mydata delete 1"), { type: "delete", number: 1, confirm: false })
    assert.deepEqual(parseMemberDataCommand("!MYDATA DELETE 1 CONFIRM"), { type: "delete", number: 1, confirm: true })
    // A server the list did not reach is named by its ID
    assert.deepEqual(parseMemberDataCommand("!mydata 123456789012345678"), {
        type: "show",
        serverId: "123456789012345678",
    })
    assert.deepEqual(parseMemberDataCommand("!mydata delete 123456789012345678 confirm"), {
        type: "delete",
        serverId: "123456789012345678",
        confirm: true,
    })
    for (const content of [
        "!mydata delete",
        "!mydata delete server",
        "!mydata delete 0",
        "!mydata delete 1 now",
        "!mydata 1 2",
        "!mydata export x",
        "!mydata wipe",
        "!mydata list extra words here",
    ]) {
        assert.ok("error" in parseMemberDataCommand(content), content)
    }
    for (const content of ["!mydata --server 123456789012345678", "!mydata export --server 123"]) {
        const parsed = parseMemberDataCommand(content)
        assert.ok("error" in parsed && parsed.error.includes("without --server"), content)
    }
})

function memberDataStore(
    servers: (cursor: MemberDataServerCursor | null) => MemberDataServerPage = () => ({
        serverIds: ["10"],
        cursor: null,
    }),
    listed = ["10"],
    complete = true,
) {
    const calls: Array<{ operation: string; input: Record<string, unknown> }> = []
    let remaining = 150
    const store: MemberDataStore = {
        list: (input) =>
            Effect.sync(() => {
                calls.push({ operation: "list", input })
                return {
                    complete,
                    servers: listed
                        .filter((serverId) => input.serverId === undefined || serverId === input.serverId)
                        .map((serverId) => ({
                            serverId,
                            features: [
                                { feature: "Leveling XP", count: 1, kept: null },
                                { feature: "Moderation cases", count: 2, kept: "Moderation cases protect the server" },
                            ],
                        })),
                }
            }),
        servers: (input) =>
            Effect.sync(() => {
                calls.push({ operation: "servers", input })
                return servers(input.cursor)
            }),
        export: (input) =>
            Effect.sync((): MemberDataExportPage => {
                calls.push({ operation: "export", input })
                return input.cursor
                    ? { records: [{ feature: "Leveling XP", data: { xp: 400 } }], cursor: null }
                    : { records: [{ feature: "AFK status", data: { reason: "Away" } }], cursor: { table: 3, after: 1 } }
            }),
        delete: (input) =>
            Effect.sync((): MemberDataDeletePage => {
                calls.push({ operation: "delete", input })
                const count = Math.min(100, remaining)
                remaining -= count
                return {
                    deleted: [{ feature: "Messages counted for XP", count }],
                    kept: [{ feature: "Moderation cases", count: 2, reason: "Moderation cases protect the server" }],
                    cursor: remaining ? { table: 3, after: 2 } : null,
                }
            }),
    }
    return { store, calls }
}

test("!mydata in a private conversation lists, exports and deletes only after confirmation, and group conversations get nothing", async () => {
    const { store, calls } = memberDataStore()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions({ token, serverId: "10" }, { memberData: store }))
                yield* bot.ready()
                const dmId = bot.fixtures.nextId(),
                    groupId = bot.fixtures.nextId()
                bot.rest.respond(`GET /channels/${dmId}`, {
                    body: { id: dmId, type: 1, recipients: [bot.fixtures.user()], last_message_id: null },
                })
                bot.rest.respond(`GET /channels/${groupId}`, {
                    body: {
                        id: groupId,
                        type: 3,
                        owner_id: bot.fixtures.ids.user,
                        recipients: [bot.fixtures.user(), bot.fixtures.user({ id: bot.fixtures.nextId() })],
                        last_message_id: null,
                    },
                })
                const sent = bot.rest.respond("POST /channels/:id/messages", (request) => ({
                    body: bot.fixtures.message({ channel_id: request.path.split("/")[2]! }),
                }))
                const say = (channelId: string, content: string) =>
                    Effect.gen(function* () {
                        const message = { ...bot.fixtures.message({ content, channel_id: channelId }) }
                        delete message.guild_id
                        yield* bot.emit("MESSAGE_CREATE", message)
                        yield* bot.idle()
                        return sent.requests().at(-1)
                    })
                const text = (request: { body: unknown } | undefined) => shown(request?.body)

                yield* say(groupId, "!mydata")
                assert.equal(calls.length, 0)
                assert.equal(sent.requests().length, 0)

                // A number means nothing before a list numbered the servers
                assert.equal(
                    text(yield* say(dmId, "!mydata 1")),
                    "Send !mydata first, then pick a server by its number",
                )
                type Embed = {
                    title: string
                    description: string
                    fields?: { name: string; value: string }[]
                    footer: { text: string }
                }
                const embed = (request: { body: unknown } | undefined) =>
                    (request!.body as { embeds: Embed[] }).embeds[0]!
                const list = embed(yield* say(dmId, "!mydata"))
                assert.deepEqual(
                    [list.title, list.description, list.fields],
                    [
                        "Your NeonFlux data",
                        "1. **Unknown server**: 3 records\n`!mydata <number>` shows one server and how to delete there. `!mydata export` sends a copy",
                        undefined,
                    ],
                )
                assert.match(list.footer.text, /^Security records/)
                assert.deepEqual(calls.at(-1), { operation: "list", input: { userId: bot.fixtures.ids.user } })
                const one = embed(yield* say(dmId, "!mydata 1"))
                assert.deepEqual(
                    [one.description, one.fields],
                    [
                        "**Unknown server**: 3 records\n`!mydata delete 1` shows what deleting removes, then asks you to confirm",
                        [
                            { name: "Deleting removes", value: "Leveling XP (1)" },
                            { name: "Kept", value: "Moderation cases (2): Moderation cases protect the server" },
                        ],
                    ],
                )
                assert.equal(
                    text(yield* say(dmId, "!mydata 2")),
                    "Your last list has no server 2. Send !mydata to see it again",
                )

                const exported = yield* say(dmId, "!mydata export")
                assert.deepEqual(
                    exported!.files.map((file) => [file.filename, file.contentType]),
                    [["neonflux-my-data.json", "application/json"]],
                )
                assert.ok(exported!.files[0]!.size > 0)
                assert.deepEqual(
                    calls.filter((call) => call.operation === "export").map((call) => call.input.cursor),
                    [null, { table: 3, after: 1 }],
                )

                // A confirmation needs the preview of that same server first, and a newer list asks for the preview again
                assert.equal(
                    text(yield* say(dmId, "!mydata delete 1 confirm")),
                    "Send `!mydata delete 1` first to see what it deletes",
                )
                const preview = text(yield* say(dmId, "!mydata delete 1"))
                assert.match(
                    preview,
                    /^Delete your data\nIn \*\*Unknown server\*\*\. This cannot be undone\nGoes: - Leveling XP\nStays: - Moderation cases: Moderation cases protect the server/,
                )
                assert.match(preview, /\nConfirm: `!mydata delete 1 confirm`$/)
                yield* say(dmId, "!mydata")
                assert.equal(
                    text(yield* say(dmId, "!mydata delete 1 confirm")),
                    "Send `!mydata delete 1` first to see what it deletes",
                )
                assert.equal(calls.filter((call) => call.operation === "delete").length, 0)

                yield* say(dmId, "!mydata delete 1")
                const done = text(yield* say(dmId, "!mydata delete 1 confirm"))
                assert.deepEqual(
                    calls
                        .filter((call) => call.operation === "delete")
                        .map((call) => [call.input.serverId, call.input.cursor, call.input.userName]),
                    [
                        ["10", null, bot.fixtures.user().username],
                        ["10", { table: 3, after: 2 }, bot.fixtures.user().username],
                    ],
                )
                assert.match(
                    done,
                    /^Your data is deleted\nIn \*\*Unknown server\*\*\nDeleted: - Messages counted for XP: 150\nKept: - Moderation cases: 4\. Moderation cases protect the server/,
                )
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

test("!mydata shows and deletes a server by its ID when no list reached it, counting only that server", async () => {
    const omitted = "123456789012345678"
    const { store, calls } = memberDataStore(undefined, ["10", omitted])
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions({ token, serverId: "10" }, { memberData: store }))
                yield* bot.ready()
                const dmId = bot.fixtures.nextId()
                bot.rest.respond(`GET /channels/${dmId}`, {
                    body: { id: dmId, type: 1, recipients: [bot.fixtures.user()], last_message_id: null },
                })
                const sent = bot.rest.respond("POST /channels/:id/messages", (request) => ({
                    body: bot.fixtures.message({ channel_id: request.path.split("/")[2]! }),
                }))
                const say = (content: string) =>
                    Effect.gen(function* () {
                        const message = { ...bot.fixtures.message({ content, channel_id: dmId }) }
                        delete message.guild_id
                        yield* bot.emit("MESSAGE_CREATE", message)
                        yield* bot.idle()
                        return sent.requests().at(-1)!.body as {
                            content?: string
                            embeds?: { description: string }[]
                        }
                    })
                const listed = (yield* say(`!mydata ${omitted}`)).embeds![0]!
                assert.match(
                    listed.description,
                    /^\*\*Unknown server\*\*: 3 records\n`!mydata delete 123456789012345678`/,
                )
                assert.deepEqual(calls.at(-1), {
                    operation: "list",
                    input: { userId: bot.fixtures.ids.user, serverId: omitted },
                })
                // Confirming needs the preview of that same server first
                assert.equal(
                    (yield* say(`!mydata delete ${omitted} confirm`)).content,
                    `Send \`!mydata delete ${omitted}\` first to see what it deletes`,
                )
                assert.match(
                    shown(yield* say(`!mydata delete ${omitted}`)),
                    /Confirm: `!mydata delete 123456789012345678 confirm`$/,
                )
                // The server's XP wait for the member goes with their data
                const forgotten: string[] = []
                levelingForgets.set(omitted, (userId) => void forgotten.push(userId))
                yield* Effect.addFinalizer(() => Effect.sync(() => levelingForgets.delete(omitted)))
                assert.match(shown(yield* say(`!mydata delete ${omitted} confirm`)), /^Your data is deleted\n/)
                assert.deepEqual(forgotten, [bot.fixtures.ids.user])
                assert.deepEqual(
                    calls.filter((call) => call.operation === "delete").map((call) => call.input.serverId),
                    [omitted, omitted],
                )
                // A server the bot is in but the author has no data in stays unnamed
                const secret = "223456789012345678"
                yield* bot.emit(
                    "GUILD_CREATE",
                    bot.fixtures.guildCreate({ guild: { id: secret, name: "Secret" }, channels: [] }),
                )
                yield* bot.idle()
                for (const content of [`!mydata ${secret}`, `!mydata delete ${secret}`])
                    assert.equal(
                        (yield* say(content)).content,
                        "NeonFlux stores nothing about you in that server that it can list",
                    )
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

test("!mydata numbers servers ten to a page and next continues the numbering", async () => {
    const servers = Array.from({ length: 12 }, (_, i) => String(20 + i))
    const { store, calls } = memberDataStore(undefined, servers)
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions({ token, serverId: "10" }, { memberData: store }))
                yield* bot.ready()
                const dmId = bot.fixtures.nextId()
                bot.rest.respond(`GET /channels/${dmId}`, {
                    body: { id: dmId, type: 1, recipients: [bot.fixtures.user()], last_message_id: null },
                })
                const sent = bot.rest.respond("POST /channels/:id/messages", (request) => ({
                    body: bot.fixtures.message({ channel_id: request.path.split("/")[2]! }),
                }))
                const say = (content: string) =>
                    Effect.gen(function* () {
                        const message = { ...bot.fixtures.message({ content, channel_id: dmId }) }
                        delete message.guild_id
                        yield* bot.emit("MESSAGE_CREATE", message)
                        yield* bot.idle()
                        return sent.requests().at(-1)!.body as {
                            content?: string
                            embeds?: { description: string; fields?: { name: string; value: string }[] }[]
                        }
                    })
                const first = (yield* say("!mydata")).embeds![0]!
                assert.deepEqual(
                    first.description
                        .split("\n")
                        .filter((line) => /^\d+\. /.test(line))
                        .map((line) => line.split(".")[0]),
                    ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"],
                )
                assert.deepEqual(first.fields, [{ name: "Next", value: "`!mydata next`" }])
                yield* say("!mydata delete 1")
                servers.unshift("19")
                const second = (yield* say("!mydata next")).embeds![0]!
                assert.deepEqual(
                    second.description
                        .split("\n")
                        .filter((line) => /^\d+\. /.test(line))
                        .map((line) => line.split(".")[0]),
                    ["11", "12"],
                )
                assert.equal(
                    (yield* say("!mydata next")).content,
                    "There is no next page to show. Send !mydata to start the list again",
                )
                yield* say("!mydata delete 1 confirm")
                assert.equal(calls.find((call) => call.operation === "delete")!.input.serverId, "20")
                // Number 12 is the twelfth server of the list
                yield* say("!mydata delete 12")
                assert.match(shown(yield* say("!mydata delete 12 confirm")), /^Your data is deleted\n/)
                assert.equal(calls.at(-1)!.input.serverId, "31")
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

test("!mydata marks every count of an incomplete list as a lower bound and says a server can be missing", async () => {
    const { store } = memberDataStore(undefined, ["20", "21"], false)
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions({ token, serverId: "10" }, { memberData: store }))
                yield* bot.ready()
                const dmId = bot.fixtures.nextId()
                bot.rest.respond(`GET /channels/${dmId}`, {
                    body: { id: dmId, type: 1, recipients: [bot.fixtures.user()], last_message_id: null },
                })
                const sent = bot.rest.respond("POST /channels/:id/messages", (request) => ({
                    body: bot.fixtures.message({ channel_id: request.path.split("/")[2]! }),
                }))
                const message = { ...bot.fixtures.message({ content: "!mydata", channel_id: dmId }) }
                delete message.guild_id
                yield* bot.emit("MESSAGE_CREATE", message)
                yield* bot.idle()
                const card = (sent.requests().at(-1)!.body as { embeds: { description: string }[] }).embeds[0]!
                const lines = card.description.split("\n")
                assert.equal(lines.filter((line) => /: 3 or more records$/.test(line)).length, 2)
                assert.match(card.description, /Counts stop at 50 items per feature, so totals can be low/)
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

// Each conversation gets its own DM channel, including when tests reuse the same member fixture.
let nextChannel = 10000
const inPrivate = (store: MemberDataStore, commands: string[], failPart?: number) =>
    Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions({ token, serverId: "10" }, { memberData: store }))
                yield* bot.ready()
                const dmId = String(++nextChannel)
                bot.rest.respond(`GET /channels/${dmId}`, {
                    body: { id: dmId, type: 1, recipients: [bot.fixtures.user()], last_message_id: null },
                })
                let part = 0
                const sent = bot.rest.respond("POST /channels/:id/messages", (request) => {
                    if (request.files.length && ++part === failPart) return { status: 403 }
                    return { body: bot.fixtures.message({ channel_id: request.path.split("/")[2]! }) }
                })
                return yield* Effect.forEach(commands, (content) =>
                    Effect.gen(function* () {
                        const message = { ...bot.fixtures.message({ content, channel_id: dmId }) }
                        delete message.guild_id
                        yield* bot.emit("MESSAGE_CREATE", message)
                        yield* bot.idle()
                        return shown(sent.requests().at(-1)!.body)
                    }),
                )
            }),
        ),
    )

const exportInPrivate = async (store: MemberDataStore) => (await inPrivate(store, ["!mydata export"]))[0]!

test("!mydata export searches every table for servers in bounded calls and says when that search stopped short", async () => {
    // The listing missed server 11, which only the second search call reaches
    const paged = memberDataStore((cursor) =>
        cursor ? { serverIds: ["11", "10"], cursor: null } : { serverIds: ["10"], cursor: { table: 0, after: "10" } },
    )
    assert.equal(
        await exportInPrivate(paged.store),
        "Your NeonFlux data. It holds what NeonFlux stores under your user ID in each server",
    )
    assert.deepEqual(
        paged.calls.filter((call) => call.operation === "servers").map((call) => call.input.cursor),
        [null, { table: 0, after: "10" }],
    )
    assert.deepEqual(
        paged.calls.filter((call) => call.operation === "export").map((call) => call.input.serverId),
        ["10", "10", "11", "11"],
    )
    // A search that has not finished after 20 calls exports what it found and says servers may be missing
    const endless = memberDataStore(() => ({ serverIds: ["10"], cursor: { table: 1, after: "10" } }))
    assert.match(await exportInPrivate(endless.store), /search.*!mydata export next/)
    assert.equal(endless.calls.filter((call) => call.operation === "servers").length, 20)
})

test("!mydata export stops at 50 backend pages, exports no empty server entry and says how many records it read", async () => {
    const ids = Array.from({ length: 60 }, (_, index) => String(1000 + index)),
        { store, calls } = memberDataStore(() => ({ serverIds: ids, cursor: null }))
    const single: MemberDataStore = {
        ...store,
        export: (input) =>
            Effect.sync((): MemberDataExportPage => {
                calls.push({ operation: "export", input })
                return { records: [{ feature: "AFK status", data: { reason: "Away" } }], cursor: null }
            }),
    }
    assert.match(await exportInPrivate(single), /50 records.*!mydata export next/)
    assert.deepEqual(
        calls.filter((call) => call.operation === "export").map((call) => call.input.serverId),
        ids.slice(0, 50),
    )
})

test("A single-server export continues after 5,000 records, only for the selected server and only once", async () => {
    const { store } = memberDataStore()
    const seen: number[] = []
    const start = "!mydata export 123456789012345678"
    const replies = await inPrivate(
        {
            ...store,
            export: ({ cursor, serverId }) =>
                Effect.sync(() => {
                    assert.equal(serverId, "123456789012345678")
                    const offset = cursor?.after ?? 0
                    seen.push(offset)
                    return {
                        records: Array.from({ length: 100 }, (_, i) => ({
                            feature: "Leveling XP",
                            data: { xp: offset + i },
                        })),
                        cursor: offset < 5000 ? { table: 0, after: offset + 100 } : null,
                    }
                }),
        },
        [start, "!mydata export next", "!mydata export 223456789012345678 next", start + " next", start + " next"],
    )
    assert.match(replies[0]!, /5000 records.*!mydata export 123456789012345678 next/)
    assert.match(replies[3]!, /Part 2 .*100 records/)
    assert.deepEqual(
        seen,
        Array.from({ length: 51 }, (_, i) => i * 100),
    )
})

test("An export continues the server search without repeating servers found in multiple tables", async () => {
    const { store, calls } = memberDataStore((cursor) => {
        const table = cursor?.table ?? 0
        return table === 20
            ? { serverIds: ["10", "20"], cursor: null }
            : { serverIds: ["10"], cursor: { table: table + 1, after: null } }
    })
    await inPrivate(store, ["!mydata export", "!mydata export next"])
    assert.deepEqual(
        calls.filter(({ operation }) => operation === "export").map(({ input }) => input.serverId),
        ["10", "10", "20", "20"],
    )
})

test("Deletion passes 4,000 retained records and consumes the preview after the last page", async () => {
    const { store } = memberDataStore()
    const seen: number[] = []
    const confirm = "!mydata delete 1 confirm"
    const replies = await inPrivate(
        {
            ...store,
            delete: ({ cursor }) =>
                Effect.sync(() => {
                    const offset = cursor?.after ?? 0
                    seen.push(offset)
                    return offset < 4000
                        ? {
                              kept: [{ feature: "Cases", reason: "Server safety", count: 200 }],
                              deleted: [],
                              cursor: { table: 0, after: offset + 200 },
                          }
                        : { kept: [], deleted: [{ feature: "XP", count: 1 }], cursor: null }
                }),
        },
        ["!mydata", "!mydata delete 1", confirm, confirm, confirm],
    )
    assert.match(replies[2]!, /4000.*Server safety[\s\S]*!mydata delete 1 confirm/)
    assert.match(replies[3]!, /XP: 1/)
    assert.deepEqual(
        seen,
        Array.from({ length: 21 }, (_, i) => i * 200),
    )
})

test("A failed export attachment leaves the same part available for another delivery", async () => {
    const { store } = memberDataStore()
    const seen: number[] = []
    const replies = await inPrivate(
        {
            ...store,
            export: ({ cursor }) =>
                Effect.sync(() => {
                    const offset = cursor?.after ?? 0
                    seen.push(offset)
                    return {
                        records: [{ feature: "Leveling XP", data: { xp: offset } }],
                        cursor: offset < 50 ? { table: 0, after: offset + 1 } : null,
                    }
                }),
        },
        ["!mydata export", "!mydata export next", "!mydata export next"],
        2,
    )
    assert.match(replies[1]!, /part 2.*!mydata export next/)
    assert.match(replies[2]!, /Part 2 .*1 record/)
    assert.deepEqual(seen.slice(-3), [49, 50, 50])
})

test("A deletion interrupted between pages reports completed work and resumes from the committed cursor", async () => {
    const { store } = memberDataStore()
    const seen: number[] = []
    const confirm = "!mydata delete 1 confirm"
    const replies = await inPrivate(
        {
            ...store,
            delete: ({ cursor }) => {
                seen.push(cursor?.after ?? 0)
                if (seen.length === 2)
                    return Effect.fail(new MemberDataStoreError({ operation: "delete", status: 503 }))
                return Effect.succeed({
                    deleted: [{ feature: "XP", count: 100 }],
                    kept: [],
                    cursor: cursor ? null : { table: 0, after: 100 },
                })
            },
        },
        ["!mydata", "!mydata delete 1", confirm, confirm],
    )
    assert.match(replies[2]!, /XP: 100[\s\S]*!mydata delete 1 confirm/)
    assert.deepEqual(seen, [0, 100, 100])
})
