import assert from "node:assert/strict"
import { readdirSync } from "node:fs"
import { internal } from "../convex/_generated/api.js"
import type { TableNames } from "../convex/_generated/dataModel.js"
import type { MutationCtx } from "../convex/_generated/server.js"
import {
    RETENTION_INTERVAL_MS,
    RETENTION_PASSES,
    RETENTION_ROWS_PER_RUN,
    RETENTION_START_PASSES,
    type RetentionRun,
} from "../convex/retention.ts"
import { cleanupLeveling } from "../convex/levelingCleanup.ts"
import { retentionPass } from "../convex/retentionStore.ts"
import { convexBackend } from "./convex-backend.ts"
import { fieldNames, insertDocument, serverIndexes, tableNames } from "./schema-documents.ts"
import { scopedTest } from "./test-env.ts"

const start = Date.parse("2026-01-01T00:00:00Z")
let now = start
// Scheduled functions fire only when a test advances the fake timers, which these tests never do. Each test runs the
// chain's scheduled runs itself, one step at a time, so no open-ended chain can run
const test = scopedTest({
    setup: (t) => {
        now = start
        t.mock.method(Date, "now", () => now)
        t.mock.timers.enable({ apis: ["setTimeout"] })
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
type RunArgs = { generation?: number; next?: number }

// Runs one retention run inside an outer transaction and returns its result with the documents and bytes it read
const step = (t: Backend, args: RunArgs = {}) =>
    t.run(async (ctx) => {
        const result: RetentionRun = await ctx.runMutation(internal.retention.run, args)
        const metrics = await ctx.meta.getTransactionMetrics()
        return { result, read: metrics.documentsRead.used, bytes: metrics.bytesRead.used }
    })
// The newest run the chain scheduled, which has not run because the fake timers never advance
const scheduled = (t: Backend) =>
    t.run(async (ctx) => {
        const jobs = (await ctx.db.system.query("_scheduled_functions").collect()).filter((job) =>
            job.name.startsWith("retention"),
        )
        const job = jobs.at(-1)
        return job ? { args: job.args[0] as RunArgs, at: job.scheduledTime, count: jobs.length } : null
    })
// A table's rows expire when an index is named for it or a field holds the time. A lease or a dispatch grant ends without
// removing its row
const expiryIndex = /expiry|cleanup|history/,
    expiryField = /^(expiresAt|cleanupAt|(?!lease|dispatch)\w+ExpiresAt)$/
const expires = (table: TableNames) =>
    serverIndexes(table).some((index) => expiryIndex.test(index.indexDescriptor)) ||
    fieldNames(table).some((field) => expiryField.test(field))
// Expiring tables no retention pass reads, with what removes their rows or why the rows stay
const RETENTION_EXEMPT: Partial<Record<TableNames, string>> = {
    backupPreviewJobs: "One row per server that stays until the purge. expiresAt ends a waiting request",
    dashboardConfigurationJobs: "Each job schedules its deletion for cleanupAt",
    dashboardMessageJobs: "Each job schedules its deletion for cleanupAt",
    dashboardMetadataJobs: "Each job schedules its deletion for cleanupAt",
    dashboardPrivateAccessJobs: "Each check schedules its deletion for cleanupAt",
    dashboardRoleJobs: "Each job schedules its deletion for cleanupAt",
    dashboardSetupJobs: "One row per server that stays until the purge. expiresAt ends a waiting check",
    dashboardStructureJobs: "Each editor row schedules its deletion for cleanupAt",
    lfgGroups: "The LFG worker closes expired groups, because the bot must mark their cards",
    rolePickerSnapshots: "Each snapshot schedules its deletion for expiresAt",
    verificationLinks: "Each link schedules its deletion for expiresAt",
}
const count = (t: Backend, table: "responseReceipts" | "moderationReceipts" | "securityRecoveries" | "suggestions") =>
    t.run(async (ctx) => (await ctx.db.query(table).collect()).length)

test("Every table whose rows expire is read by a retention pass or names what removes its rows", async () => {
    const t = backend(),
        read = new Set<string>()
    // An empty database proves the pass reads the table unconditionally, since no other row leads it there
    await t.run(async (ctx) => {
        const db = new Proxy(ctx.db, {
            get(target, key) {
                if (key === "query")
                    return (table: TableNames) => {
                        read.add(table)
                        return target.query(table)
                    }
                const value = Reflect.get(target, key)
                return typeof value === "function" ? value.bind(target) : value
            },
        })
        const recording = { ...ctx, db } as MutationCtx
        for (const [, pass] of RETENTION_PASSES) await pass(recording, now)
        for (const pass of RETENTION_START_PASSES) await pass(recording, now)
    })
    const expiring = tableNames.filter(expires),
        uncovered = expiring.filter((table) => !read.has(table) && !(table in RETENTION_EXEMPT)),
        stale = (Object.keys(RETENTION_EXEMPT) as TableNames[]).filter(
            (table) => !expiring.includes(table) || read.has(table),
        )
    assert.deepEqual(uncovered, [], "Expiring tables that no retention pass reads and that have no stated exemption")
    assert.deepEqual(stale, [], "Exempt tables that no longer expire or that a retention pass now reads")
})

test("An idle run visits every module once, reads no rows and schedules nothing", async () => {
    const t = backend()
    const first = await step(t)
    assert.deepEqual(first.result, { next: "idle", passes: RETENTION_PASSES.length, failed: [] })
    assert.equal(first.read, 0)
    now += RETENTION_INTERVAL_MS
    // Later runs read only the chain row, once to check its lease and once to update it
    const second = await step(t)
    assert.deepEqual(second.result, { next: "idle", passes: RETENTION_PASSES.length, failed: [] })
    assert.equal(second.read, 2)
    assert.equal(await scheduled(t), null)
})

test("A backlog drains through continuations that each stay near the read budget, and the cron leaves a running chain alone", async () => {
    const t = backend(),
        receipts = 3000,
        fences = 600
    await t.run(async (ctx) => {
        for (let index = 0; index < receipts; index++)
            await ctx.db.insert("responseReceipts", {
                serverId: "10",
                messageId: String(1000 + index),
                expiresAt: now - 1,
            })
        for (let index = 0; index < fences; index++)
            await ctx.db.insert("moderationReceipts", {
                serverId: "10",
                key: `message:${index}`,
                expiresAt: now - 1,
                claimed: false,
                blocked: false,
                createCounted: false,
                versions: [],
            })
    })
    const runs = [await step(t)]
    assert.equal(runs[0]!.result.next, "continue")
    assert.equal((await step(t)).result.next, "skipped")
    const stale = await scheduled(t)
    for (let index = 0; index < 5 && runs.at(-1)!.result.next === "continue"; index++)
        runs.push(await step(t, (await scheduled(t))!.args))
    assert.equal(runs.at(-1)!.result.next, "idle")
    assert(
        runs.length >= 2 && runs.slice(0, -1).every((run) => run.result.next === "continue"),
        JSON.stringify(runs.map((run) => run.result)),
    )
    // One pass reads at most 512 rows, so a run ends within one pass of its budget
    for (const run of runs) assert(run.read <= RETENTION_ROWS_PER_RUN + 512, `A run read ${run.read} documents`)
    assert.equal(await count(t, "responseReceipts"), 0)
    assert.equal(await count(t, "moderationReceipts"), 0)
    // A run from an older chain does nothing
    assert.equal((await step(t, stale!.args)).result.next, "skipped")
})

test("A full batch that cannot make progress waits for the next run instead of repeating", async () => {
    const t = backend()
    // A pass that reports a full batch of rows that all stay due writes nothing
    assert.deepEqual(await t.run((ctx) => retentionPass(ctx, async () => ({ more: true }))), { more: false })
    const progressed = await t.run((ctx) =>
        retentionPass(ctx, async (ctx) => {
            await insertDocument(ctx, "responseReceipts", "10")
            return { more: true }
        }),
    )
    assert.deepEqual(progressed, { more: true })
})

test("A future recovery deadline schedules nothing, and the next run after it deletes the recovery", async () => {
    const t = backend()
    await t.run((ctx) =>
        insertDocument(ctx, "securityRecoveries", "10", { status: "active", knownDeadline: now + 180000 }),
    )
    assert.equal((await step(t)).result.next, "idle")
    assert.equal(await scheduled(t), null)
    assert.equal(await count(t, "securityRecoveries"), 1)
    now += RETENTION_INTERVAL_MS
    assert.equal((await step(t)).result.next, "idle")
    assert.equal(await count(t, "securityRecoveries"), 0)
})

test("A failing pass is isolated, the other modules keep their retention and isolation ends once the pass succeeds", async () => {
    const t = backend()
    // A pending attempt whose ticket is missing makes the ticket pass fail
    const broken = await t.run(async (ctx) => {
        await ctx.db.insert("responseReceipts", { serverId: "10", messageId: "1", expiresAt: now - 1 })
        return insertDocument(ctx, "ticketAttempts", "10", {
            ticketNo: 99,
            outcome: "pending",
            dispatchExpiresAt: now - 3600000,
        })
    })
    // Before the first finished run every pass is isolated
    assert.deepEqual((await step(t)).result.failed, ["tickets"])
    assert.equal(await count(t, "responseReceipts"), 0)
    now += RETENTION_INTERVAL_MS
    await t.run((ctx) => ctx.db.insert("responseReceipts", { serverId: "10", messageId: "2", expiresAt: now - 1 }))
    assert.deepEqual((await step(t)).result.failed, ["tickets"])
    assert.equal(await count(t, "responseReceipts"), 0)
    await t.run((ctx) => ctx.db.delete(broken))
    now += RETENTION_INTERVAL_MS
    assert.deepEqual((await step(t)).result.failed, [])
    // A pass that fails outside isolation fails its run, and the run after a missed one isolates every pass
    const again = await t.run((ctx) =>
        insertDocument(ctx, "ticketAttempts", "10", {
            ticketNo: 99,
            outcome: "pending",
            dispatchExpiresAt: now - 3600000,
        }),
    )
    now += RETENTION_INTERVAL_MS
    await assert.rejects(step(t), /Ticket not found/)
    now += RETENTION_INTERVAL_MS
    assert.deepEqual((await step(t)).result.failed, ["tickets"])
    await t.run((ctx) => ctx.db.delete(again))
})

test("A pending leveling sweep advances when it belongs to a server after the first batch of leveling servers", async () => {
    const t = backend()
    await t.run(async (ctx) => {
        for (let index = 0; index < 40; index++)
            await insertDocument(ctx, "levelingSettings", String(100 + index), { sweepPending: false })
        await insertDocument(ctx, "levelingSettings", "200", { sweepPending: true })
        for (let index = 0; index < 25; index++)
            await insertDocument(ctx, "levelingProfiles", "200", { userId: String(1000 + index) })
    })
    await t.run((ctx) => retentionPass(ctx, cleanupLeveling))
    const state = await t.run((ctx) =>
        ctx.db
            .query("levelingSettings")
            .withIndex("by_server", (q) => q.eq("serverId", "200"))
            .unique(),
    )
    assert.equal(state!.sweepAfterUserId, "1019")
    assert.equal(state!.sweepPending, true)
    // The chain finishes the sweep in the same run
    await step(t)
    const done = await t.run((ctx) =>
        ctx.db
            .query("levelingSettings")
            .withIndex("by_server", (q) => q.eq("serverId", "200"))
            .unique(),
    )
    assert.equal(done!.sweepPending, false)
})

test("One run forgets every due suggestion, not only the first", async () => {
    const t = backend()
    await t.run(async (ctx) => {
        await insertDocument(ctx, "suggestionSettings", "10", { suggestions: 2 })
        for (const suggestionNo of [1, 2])
            await insertDocument(ctx, "suggestions", "10", {
                suggestionNo,
                state: "withdrawn",
                cleanupAt: now - 1,
                voters: 0,
                up: 0,
                down: 0,
            })
    })
    assert.deepEqual((await step(t)).result.next, "idle")
    assert.equal(await count(t, "suggestions"), 0)
})

test("Retention expires watchlist rows after 365 days, settled anti-nuke incidents after 180 days and cached invite lists after 24 hours", async () => {
    const t = backend()
    const DAY = 86400000
    await t.run(async (ctx) => {
        // Watchlist: one expired, one active, one legacy without expiresAt
        await ctx.db.insert("securityWatchlist", {
            serverId: "10",
            userId: "101",
            reason: "Old entry",
            createdAt: now - 365 * DAY,
            expiresAt: now - 1,
        })
        await ctx.db.insert("securityWatchlist", {
            serverId: "10",
            userId: "102",
            reason: "Fresh entry",
            createdAt: now,
            expiresAt: now + 365 * DAY,
        })
        await ctx.db.insert("securityWatchlist", {
            serverId: "10",
            userId: "103",
            reason: "Legacy entry",
            createdAt: now - 400 * DAY,
        })
        // Anti-nuke incidents: old settled (deleted), old pending/uncertain (kept), recent settled (kept)
        await insertDocument(ctx, "antiNukeIncidents", "10", {
            incidentNo: 1,
            outcome: "succeeded",
            createdAt: now - 180 * DAY - 1,
        })
        await insertDocument(ctx, "antiNukeIncidents", "10", {
            incidentNo: 2,
            outcome: "pending",
            createdAt: now - 200 * DAY,
        })
        await insertDocument(ctx, "antiNukeIncidents", "10", {
            incidentNo: 3,
            outcome: "uncertain",
            createdAt: now - 200 * DAY,
        })
        await insertDocument(ctx, "antiNukeIncidents", "10", {
            incidentNo: 4,
            outcome: "alert",
            createdAt: now - 10 * DAY,
        })
        // Alert settings cached invite lists: one expired, one fresh
        await insertDocument(ctx, "alertSettings", "10", {
            invites: true,
            inviteList: { readAt: now - DAY, more: false, invites: [] },
            inviteListExpiresAt: now - 1,
        })
        await insertDocument(ctx, "alertSettings", "11", {
            invites: true,
            inviteList: { readAt: now, more: false, invites: [] },
            inviteListExpiresAt: now + DAY,
        })
    })
    const runResult = await step(t)
    assert.deepEqual(runResult.result.failed, [])
    assert.equal(runResult.result.next, "idle")
    const after = await t.run(async (ctx) => ({
        watchlist: (await ctx.db.query("securityWatchlist").collect()).map((row) => row.userId).sort(),
        incidents: (await ctx.db.query("antiNukeIncidents").collect())
            .map((row) => [row.incidentNo, row.outcome])
            .sort((a, b) => Number(a[0]) - Number(b[0])),
        alerts: (await ctx.db.query("alertSettings").collect())
            .map((row) => ({
                serverId: row.serverId,
                invites: row.invites,
                hasList: row.inviteList !== undefined,
                hasExpiry: row.inviteListExpiresAt !== undefined,
            }))
            .sort((a, b) => a.serverId.localeCompare(b.serverId)),
    }))
    assert.deepEqual(after.watchlist, ["102", "103"])
    assert.deepEqual(after.incidents, [
        [2, "pending"],
        [3, "uncertain"],
        [4, "alert"],
    ])
    assert.deepEqual(after.alerts, [
        { serverId: "10", invites: true, hasList: false, hasExpiry: false },
        { serverId: "11", invites: true, hasList: true, hasExpiry: true },
    ])
})

test("Protected ticket tombstones cannot hold up later ones with the same expiry", async (tc) => {
    const t = backend()
    await t.run(async (ctx) => {
        for (let ticketNo = 1; ticketNo <= 10; ticketNo++)
            await insertDocument(ctx, "tickets", "10", {
                ticketNo,
                state: "retired",
                retiredAt: now - 86400000,
                erased: true,
                nativeProtected: ticketNo <= 4,
                tombstoneExpiresAt: ticketNo === 10 ? now + 1 : now,
            })
    })
    await step(t)
    await t.finishAllScheduledFunctions(() => tc.mock.timers.tick(0))
    const remaining = () => t.run(async (ctx) => (await ctx.db.query("tickets").collect()).map((row) => row.ticketNo))
    assert.deepEqual(await remaining(), [1, 2, 3, 4, 10])
    await t.run(async (ctx) => {
        for (const row of await ctx.db.query("tickets").collect())
            await ctx.db.patch(row._id, { nativeProtected: false })
    })
    now += RETENTION_INTERVAL_MS
    await step(t)
    await t.finishAllScheduledFunctions(() => tc.mock.timers.tick(0))
    assert.deepEqual(await remaining(), [])
})
