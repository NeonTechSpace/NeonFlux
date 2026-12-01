import assert from "node:assert/strict"
import { test } from "node:test"
import type { BackupConfigObject, BackupItem, BackupManifest } from "@neonflux/contracts/backup"
import { levelingState } from "../convex/levelingStore.ts"
import { binding, fixture, installBackupEnv, read } from "./backup-fixture.ts"

installBackupEnv()

test("1,200 XP profiles export in pages, plan as twelve pages of members and restore, and a member changed since the check is left", async (t) => {
    const f = await fixture(t)
    await f.db.run(async (ctx) => {
        await levelingState(ctx, "1")
        for (let n = 1; n <= 1200; n++)
            await ctx.db.insert("levelingProfiles", {
                serverId: "1",
                userId: String(n),
                xp: n,
                scoreEpoch: 1,
                adjustmentRevision: 0,
                digests: [],
            })
    })
    // Every profile comes out, 500 to a page, and settings come out apart from XP
    const pages = []
    for (let cursor: string | undefined, page = 0; page < 10; page++) {
        const body = await read(await f.snapshotPage(["xp"], cursor))
        pages.push(body.xp.length)
        if (body.cursor === null) break
        cursor = body.cursor
    }
    assert.deepEqual(pages, [500, 500, 200])
    const xp = (await read(await f.snapshot(["xp"]))).xp as BackupManifest["xp"]
    assert.equal(xp.length, 1200)
    assert.deepEqual((await read(await f.snapshot(["config"]))).xp, [])
    // The archive gives every member one more XP than now
    const planned = await f.plan(
        f.manifest(
            [],
            xp.map((x) => ({ ...x, xp: x.xp + 1 })),
        ),
    )
    // A page holds 100 members, so applying one stays within a function's reads
    assert.equal(planned.plan.itemCount, 12)
    const items: BackupItem[] = []
    for (let cursor: string | undefined, page = 0; page < 5; page++) {
        const body = await read(
            await f.query({ type: "items", binding: binding(planned.plan), ...(cursor ? { cursor } : {}) }),
        )
        items.push(...body.items)
        if (!body.nextCursor) break
        cursor = body.nextCursor
    }
    assert.deepEqual(
        [...new Set(items.map((x) => `${x.category} ${x.disposition} ${x.name?.split(",")[0]}`))],
        ["xp update 100 members"],
    )
    // One member's XP changes after the check, so the restore leaves that member and says so
    await f.db.run(async (ctx) => {
        const row = (await ctx.db.query("levelingProfiles").collect()).find((x) => x.userId === "7")!
        await ctx.db.patch(row._id, { xp: 70000 })
    })
    await f.confirm(planned.plan)
    const applied = []
    for (const item of items) applied.push((await read(await f.apply(item))).item as BackupItem)
    assert.deepEqual([...new Set(applied.map((x) => x.state))], ["updated"])
    assert.deepEqual(
        applied.flatMap((x) => (x.reason ? [x.reason] : [])),
        ["1 member was left alone, since their XP changed after the check"],
    )
    const after = new Map(
        ((await read(await f.snapshot(["xp"]))).xp as BackupManifest["xp"]).map((x) => [x.userId, x.xp]),
    )
    assert.equal(after.get("7"), 70000)
    assert.equal(after.get("1"), 2)
    assert.equal(after.get("1200"), 1201)
})

test("A plan of 501 members' XP and 499 settings is planned and confirmed", async (t) => {
    const f = await fixture(t),
        config: BackupConfigObject[] = Array.from({ length: 499 }, (_, n) => ({
            family: "draft",
            sourceId: `template_t${n}`,
            value: { kind: "template", name: `t${n}`, content: { content: "Synthetic template" } },
        })),
        xp = Array.from({ length: 501 }, (_, n) => ({ sourceId: String(n + 1), userId: String(n + 1), xp: n }))
    const planned = await f.plan(f.manifest(config, xp))
    // Every setting is an item, and the members are six pages of XP
    assert.deepEqual([planned.plan.itemCount, planned.plan.counts.create], [505, 505])
    assert.equal((await f.confirm(planned.plan)).plan.confirmedAt, f.now())
})

test("A plan of 500 items previews in one segment, stores its items and changes, and the next preview replaces it", async (t) => {
    const f = await fixture(t),
        drafts = (text: string): BackupConfigObject[] =>
            Array.from({ length: 500 }, (_, i) => ({
                family: "draft",
                sourceId: `draft_d${i}`,
                value: { kind: "draft", name: `d${i}`, content: { content: text } },
            }))
    const first = await f.plan(f.manifest(drafts("one")))
    assert.equal(first.plan.itemCount, 500)
    const count = (table: "backupItems" | "backupChanges") =>
        f.db.run(async (ctx) => (await ctx.db.query(table).collect()).length)
    assert.deepEqual([await count("backupItems"), await count("backupChanges")], [500, 500])
    // The next preview forgets the first plan, which retention removes in pages, and stores its own
    const second = await f.plan(f.manifest(drafts("two")))
    assert.notEqual(second.plan.planId, first.plan.planId)
    assert.equal((await read(await f.query({ type: "plan", binding: binding(first.plan) }))).plan.forgotten, true)
    assert.deepEqual([await count("backupItems"), await count("backupChanges")], [1000, 1000])
})

test("A backup of 100 custom commands with the longest replies previews within one transaction", async (t) => {
    const f = await fixture(t)
    await f.db.run(async (ctx) => {
        for (let i = 0; i < 100; i++)
            await ctx.db.insert("responseDefinitions", {
                serverId: "1",
                kind: "custom",
                name: `probe${i}`,
                reply: { type: "text", text: "x".repeat(2000) },
                channelIds: [],
                roleIds: [],
                cooldownSeconds: 0,
                priority: 0,
                enabled: true,
                createdAt: 1,
                updatedAt: 1,
            })
    })
    const { config } = await read(await f.snapshot(["config"])),
        responses = (config as BackupConfigObject[]).filter((x) => x.family === "response")
    assert.equal(responses.length, 100)
    const planned = await f.plan(f.manifest(responses))
    assert.deepEqual(planned.plan.counts, { create: 0, update: 0, delete: 0, skip: 100, blocked: 0 })
})

test("600 templates export in pages and plan across two segments of settings", async (t) => {
    const f = await fixture(t)
    await f.db.run(async (ctx) => {
        await levelingState(ctx, "1")
        for (let i = 0; i < 600; i++)
            await ctx.db.insert("publishingDrafts", {
                serverId: "1",
                kind: "template",
                name: `t${i}`,
                revision: 1,
                content: { content: "x" },
                canonicalContent: { content: "x" },
                createdAt: 1,
                updatedAt: 1,
            })
    })
    const config = ((await read(await f.snapshot(["config"]))).config as BackupConfigObject[]).filter(
        (x) => x.family === "draft",
    )
    assert.equal(config.length, 600)
    assert.deepEqual((await read(await f.snapshot(["xp"]))).config, [])
    const changed = config.map((x) =>
        x.family === "draft" ? { ...x, value: { ...x.value, content: { content: "y" } } } : x,
    )
    const planned = await f.plan(f.manifest(changed))
    assert.deepEqual([planned.plan.itemCount, planned.plan.counts.update], [600, 600])
    const row = await f.db.run((ctx) => ctx.db.get(planned.plan.planId as never))
    assert.equal((row as { segmentDigests: string[] }).segmentDigests.length, 2)
})
