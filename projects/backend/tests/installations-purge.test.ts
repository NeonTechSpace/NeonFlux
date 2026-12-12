import assert from "node:assert/strict"
import { readdirSync } from "node:fs"
import type { TestContext } from "node:test"
import { internal } from "../convex/_generated/api.js"
import type { TableNames } from "../convex/_generated/dataModel.js"
import {
    PURGE_AFTER_MS,
    PURGE_CHILDREN,
    PURGE_INDEXES,
    PURGE_ROWS_PER_TABLE,
    PURGE_SHARED,
} from "../convex/installationsPurge.ts"
import { convexBackend } from "./convex-backend.ts"
import { hasServerId, insertDocument, serverIndexes, tableNames } from "./schema-documents.ts"
import { botCall } from "./bot-service.ts"
import { scopedTest, setTestEnv } from "./test-env.ts"

const secret = "synthetic-purge-backend-secret-00000000000000000"
const keys = ["NEONFLUX_SERVER_MODE", "NEONFLUX_SERVER_ID", "NEONFLUX_BOT_API_SECRET"] as const
const removedAt = Date.parse("2026-01-01T00:00:00Z")
let now = removedAt
let currentTest: TestContext | undefined
const test = scopedTest({
    clearEnv: keys,
    env: { NEONFLUX_SERVER_MODE: "multi", NEONFLUX_BOT_API_SECRET: secret },
    setup: (t) => {
        currentTest = t
        now = removedAt
        t.mock.method(Date, "now", () => now)
        t.mock.timers.enable({ apis: ["setTimeout"] })
    },
    teardown: () => {
        currentTest = undefined
    },
})

const modules = Object.fromEntries([
    ...readdirSync(new URL("../convex/", import.meta.url))
        .filter((name) => name.endsWith(".ts"))
        .map((name) => [`../convex/${name}`, () => import(`../convex/${name}`)]),
    ["../convex/_generated/api.js", () => import("../convex/_generated/api.js")],
    ["../convex/_generated/server.js", () => import("../convex/_generated/server.js")],
])
const backend = () => convexBackend(modules)
type Backend = ReturnType<typeof backend>
const installation = (t: Backend, operation: "join" | "leave", serverId: string) =>
    botCall(t, `/service/installations/${operation}`, { serverId })
// Runs the cron entry point, then every continuation it schedules
async function purge(t: Backend, drain = true) {
    await t.mutation(internal.installationsPurge.purge, {})
    if (drain) await t.finishAllScheduledFunctions(() => currentTest!.mock.timers.tick(0))
}
// Rows owned by each server in every table, including children owned through their parent
const owned = (t: Backend) =>
    t.run(async (ctx) => {
        const counts: Record<string, Record<string, number>> = {}
        for (const table of tableNames)
            for (const row of (await ctx.db.query(table).collect()) as Record<string, unknown>[]) {
                const link = (PURGE_CHILDREN as Partial<Record<TableNames, { field: string }>>)[table]
                const owner = link
                    ? (((await ctx.db.get(row[link.field] as never)) as { serverId?: string } | null)?.serverId ??
                      "orphan")
                    : ((row.serverId as string | undefined) ?? "shared")
                counts[owner] ??= {}
                counts[owner][table] = (counts[owner][table] ?? 0) + 1
            }
        return counts
    })

test("Every table is purged by its serverId index, through a purged parent or is shared", () => {
    for (const table of tableNames) {
        if (table === "serverInstallations") continue
        // A child is purged through its parent, also when it carries a copy of its parent's serverId
        const link = (
            PURGE_CHILDREN as Partial<Record<TableNames, { parent: TableNames; index: string; field: string }>>
        )[table]
        if (link) {
            assert.ok(link.parent in PURGE_INDEXES, `${table} parent ${link.parent} must be purged`)
            assert.equal(
                serverIndexes(table).find((found) => found.indexDescriptor === link.index)?.fields[0],
                link.field,
                `${table}.${link.index}`,
            )
            continue
        }
        if (hasServerId(table)) {
            const index = (PURGE_INDEXES as Partial<Record<TableNames, string>>)[table]
            assert.ok(index, `${table} holds per-server rows. Add it to PURGE_INDEXES`)
            assert.equal(
                serverIndexes(table).find((found) => found.indexDescriptor === index)?.fields[0],
                "serverId",
                `${table}.${index} must start with serverId`,
            )
            continue
        }
        assert.ok(
            PURGE_SHARED.includes(table),
            `${table} has no serverId. Purge it through its parent in PURGE_CHILDREN or list it in PURGE_SHARED`,
        )
    }
})

test("A server removed 30 days ago loses every row in every table, and other servers and shared rows stay", async () => {
    const t = backend()
    await t.run(async (ctx) => {
        for (const serverId of ["10", "20"])
            for (const table of tableNames)
                if (table !== "serverInstallations") await insertDocument(ctx, table, serverId)
        await ctx.db.insert("serverInstallations", {
            serverId: "10",
            status: "removed",
            joinedAt: removedAt - 1000,
            removedAt,
        })
        await ctx.db.insert("serverInstallations", {
            serverId: "20",
            status: "active",
            joinedAt: removedAt - 1000,
        })
    })
    const before = await owned(t)
    const perServer = tableNames.filter((table) => table !== "serverInstallations" && !PURGE_SHARED.includes(table))
    for (const table of perServer) assert.ok((before["10"]?.[table] ?? 0) > 0, `${table} has a row for server 10`)

    now = removedAt + PURGE_AFTER_MS - 1
    await purge(t)
    assert.deepEqual(await owned(t), before)

    now = removedAt + PURGE_AFTER_MS
    await purge(t)
    const after = await owned(t)
    assert.equal(after["10"], undefined)
    assert.equal(after.orphan, undefined)
    assert.deepEqual(after["20"], before["20"])
    assert.deepEqual(after.shared, before.shared)
    assert.deepEqual(
        (await t.run((ctx) => ctx.db.query("serverInstallations").collect())).map((row) => row.serverId),
        ["20"],
    )
})

test("A purge continues across bounded batches, holds its lease and stops when the server joins again", async () => {
    const rows = PURGE_ROWS_PER_TABLE * 2 + 50
    const seeded = async () => {
        const t = backend()
        await t.run(async (ctx) => {
            await ctx.db.insert("serverInstallations", {
                serverId: "10",
                status: "removed",
                joinedAt: removedAt - 1000,
                removedAt,
            })
            for (let index = 0; index < rows; index++)
                await ctx.db.insert("afkStatuses", {
                    serverId: "10",
                    userId: String(100 + index),
                    reason: "Away",
                    since: removedAt,
                })
        })
        now = removedAt + PURGE_AFTER_MS + 1
        return t
    }
    const left = (t: Backend) => t.run(async (ctx) => (await ctx.db.query("afkStatuses").collect()).length)

    const t = await seeded()
    await purge(t, false)
    assert.equal(await left(t), rows - PURGE_ROWS_PER_TABLE)
    // The hourly cron finds the purge running and leaves it to its continuation
    await t.mutation(internal.installationsPurge.purge, {})
    assert.equal(await left(t), rows - PURGE_ROWS_PER_TABLE)
    await t.finishAllScheduledFunctions(() => currentTest!.mock.timers.tick(0))
    assert.equal(await left(t), 0)
    assert.deepEqual(await t.run((ctx) => ctx.db.query("serverInstallations").collect()), [])

    const rejoined = await seeded()
    await purge(rejoined, false)
    assert.equal((await installation(rejoined, "join", "10")).status, 200)
    await rejoined.finishAllScheduledFunctions(() => currentTest!.mock.timers.tick(0))
    assert.equal(await left(rejoined), rows - PURGE_ROWS_PER_TABLE)
    assert.deepEqual(
        (await rejoined.run((ctx) => ctx.db.query("serverInstallations").collect())).map((row) => [
            row.status,
            row.purgeLeaseUntil,
        ]),
        [["active", undefined]],
    )
    // Leaving again starts a new 30-day retention for what is left
    assert.equal((await installation(rejoined, "leave", "10")).status, 200)
    now += PURGE_AFTER_MS - 1
    await purge(rejoined)
    assert.equal(await left(rejoined), rows - PURGE_ROWS_PER_TABLE)
    now += 1
    await purge(rejoined)
    assert.equal(await left(rejoined), 0)
})

test("An interrupted purge leaves each surviving autoresponder paired with its matcher", async () => {
    const t = backend()
    await t.run(async (ctx) => {
        await ctx.db.insert("serverInstallations", {
            serverId: "10",
            status: "removed",
            joinedAt: removedAt - 1000,
            removedAt,
        })
        // Fill most of the byte budget before the response tables so a batch stops partway through them
        for (let i = 0; i < 200; i++) await insertDocument(ctx, "afkStatuses", "10", { reason: "x".repeat(18_000) })
        const channelIds = Array.from({ length: 500 }, (_, i) => String(100000000000000000n + BigInt(i)))
        for (let i = 0; i < 100; i++) {
            const fields = { name: "rule" + i, trigger: { mode: "exact" as const, text: "hello" }, channelIds }
            const definitionId = await insertDocument(ctx, "responseDefinitions", "10", {
                ...fields,
                kind: "auto",
                enabled: true,
            })
            const matcherId = await ctx.db.insert("responseMatchers", {
                ...fields,
                serverId: "10",
                definitionId,
                roleIds: [],
                cooldownSeconds: 1,
                priority: 1,
            })
            await ctx.db.patch(definitionId, { matcherId })
        }
    })
    now = removedAt + PURGE_AFTER_MS + 1
    await purge(t, false)
    await t.run(async (ctx) => {
        const remaining = await ctx.db.query("responseDefinitions").collect()
        const matchers = await ctx.db.query("responseMatchers").collect()
        assert(remaining.length > 0 && remaining.length < 100)
        assert.deepEqual(new Set(matchers.map((m) => m.definitionId)), new Set(remaining.map((d) => d._id)))
        assert.deepEqual(new Set(matchers.map((m) => m._id)), new Set(remaining.map((d) => d.matcherId)))
    })
})

test("Single mode never purges", async () => {
    setTestEnv({ NEONFLUX_SERVER_MODE: undefined, NEONFLUX_SERVER_ID: "20" })
    const t = backend()
    await t.run(async (ctx) => {
        await ctx.db.insert("serverInstallations", {
            serverId: "10",
            status: "removed",
            joinedAt: removedAt - 1000,
            removedAt,
        })
        await ctx.db.insert("afkStatuses", { serverId: "10", userId: "100", reason: "Away", since: removedAt })
    })
    now = removedAt + PURGE_AFTER_MS * 2
    await purge(t)
    assert.equal((await t.run((ctx) => ctx.db.query("afkStatuses").collect())).length, 1)
    assert.equal((await t.run((ctx) => ctx.db.query("serverInstallations").collect())).length, 1)
})

test("Purging a source's last follower unfollows shared Twitch, YouTube and feed sources immediately", async () => {
    const t = backend()
    await t.run(async (ctx) => {
        await ctx.db.insert("serverInstallations", {
            serverId: "10",
            status: "removed",
            joinedAt: removedAt - 1000,
            removedAt,
        })
        await ctx.db.insert("twitchSources", {
            twitchChannelId: "12345",
            login: "synthetic",
            mode: "subscribe",
            subscriptionId: "sub-1",
            verifiedAt: removedAt,
            failures: 0,
            createdAt: removedAt,
        })
        await ctx.db.insert("twitchSubscriptions", {
            serverId: "10",
            twitchChannelId: "12345",
            channelId: "50",
            enabled: true,
            createdAt: removedAt,
            updatedAt: removedAt,
            updatedBy: "20",
        })
        await ctx.db.insert("twitchSources", {
            twitchChannelId: "pending:999",
            login: "999",
            mode: "subscribe",
            dueAt: removedAt,
            failures: 0,
            createdAt: removedAt,
        })
        await ctx.db.insert("twitchSubscriptions", {
            serverId: "10",
            twitchChannelId: "pending:999",
            channelId: "50",
            enabled: true,
            createdAt: removedAt,
            updatedAt: removedAt,
            updatedBy: "20",
        })
        await ctx.db.insert("youtubeSources", {
            youtubeChannelId: "UCsynthetic00000000000001",
            mode: "subscribe",
            dueAt: removedAt + PURGE_AFTER_MS + 86400000,
            leaseExpiresAt: removedAt + PURGE_AFTER_MS + 86400000,
            failures: 0,
            createdAt: removedAt,
        })
        await ctx.db.insert("youtubeSubscriptions", {
            serverId: "10",
            youtubeChannelId: "UCsynthetic00000000000001",
            channelId: "50",
            enabled: true,
            createdAt: removedAt,
            updatedAt: removedAt,
            updatedBy: "20",
        })
        await ctx.db.insert("feedPoller", {
            generation: 1,
            sourceCount: 1,
            xMonth: "2026-01",
            xReads: 0,
        })
        await ctx.db.insert("feedSources", {
            provider: "bluesky",
            accountId: "did:plc:synthetic",
            handle: "synthetic.bsky.social",
            dueAt: removedAt,
            failures: 0,
            createdAt: removedAt,
        })
        await ctx.db.insert("feedSubscriptions", {
            serverId: "10",
            provider: "bluesky",
            accountId: "did:plc:synthetic",
            channelId: "50",
            enabled: true,
            createdAt: removedAt,
            updatedAt: removedAt,
            updatedBy: "20",
        })
    })
    now = removedAt + PURGE_AFTER_MS
    await purge(t, false)
    const state = await t.run(async (ctx) => ({
        twitchSources: await ctx.db.query("twitchSources").collect(),
        youtubeSources: await ctx.db.query("youtubeSources").collect(),
        feedSources: await ctx.db.query("feedSources").collect(),
        poller: await ctx.db.query("feedPoller").first(),
        scheduled: (await ctx.db.system.query("_scheduled_functions").collect()).map((job) => job.name),
    }))
    assert.deepEqual(
        state.twitchSources.map((row) => [row.twitchChannelId, row.mode, row.dueAt]),
        [["12345", "unsubscribe", now]],
    )
    assert.deepEqual(
        state.youtubeSources.map((row) => [row.youtubeChannelId, row.mode, row.dueAt]),
        [["UCsynthetic00000000000001", "unsubscribe", now]],
    )
    assert.deepEqual(state.feedSources, [])
    assert.equal(state.poller!.sourceCount, 0)
    assert.ok(state.scheduled.some((name) => name.includes("twitchHub")))
    assert.ok(state.scheduled.some((name) => name.includes("youtubeHub")))
})
