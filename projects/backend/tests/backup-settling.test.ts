import assert from "node:assert/strict"
import { mock, test } from "node:test"
import { snowflakes } from "@neontechspace/fluxerly/core"
import type { BackupConfigObject, BackupItem, BackupStructureObject } from "@neonflux/contracts/backup"
import { backupManifestHeader, backupSegments } from "@neonflux/contracts/backup"
import { BACKUP_STAGES_SINCE, backupHash } from "../convex/backupDomain.ts"
import { BACKUP_OPEN_MS } from "../convex/backupStore.ts"
import { memberDataDelete } from "../convex/memberData.ts"
import { binding, fixture, installBackupEnv, read, status, summarize } from "./backup-fixture.ts"

// What a restore does when something in the archive, on the server or on the way does not fit: it leaves out, settles or explains only that,
// and everything else comes back
installBackupEnv()

const MINUTE = 60000,
    DAY = 86400000
type Fixture = Awaited<ReturnType<typeof fixture>>
/** A text channel of the server that settings may name */
const textChannel = (f: Fixture, id: string, exists = true) => ({
    ...f.ref(id, "category", exists ? {} : { exists: false, actorCanAccess: false, botCanAccess: false }),
    type: "text" as const,
})
const gone = (f: Fixture, id: string) =>
    f.ref(id, "role", { exists: false, actorCanAccess: false, botCanAccess: false, botCanManage: false })
const only = <T>(rows: readonly T[]) => {
    assert.equal(rows.length, 1)
    return rows[0]!
}
const refuse = (f: Fixture, item: BackupItem, reason: string) =>
    f.work({
        type: "refuse",
        binding: { ...binding(item), itemNo: item.itemNo, generation: 1 },
        context: f.context(),
        reason,
    })
const follow = (accountId: string): BackupConfigObject => ({
    family: "feeds",
    sourceId: `bluesky_${accountId.replaceAll(":", "_")}`,
    value: { provider: "bluesky", accountId, channelId: "100" },
})
const DID = (letter: string) => `did:plc:synthetic${letter.repeat(15)}`

test("A setting its feature refuses is left alone with the reason, and the restore goes on behind it", async (t) => {
    const f = await fixture(t),
        previous = process.env.NEONFLUX_FEED_SOURCE_LIMIT
    process.env.NEONFLUX_FEED_SOURCE_LIMIT = "1"
    t.after(() => {
        if (previous === undefined) delete process.env.NEONFLUX_FEED_SOURCE_LIMIT
        else process.env.NEONFLUX_FEED_SOURCE_LIMIT = previous
    })
    await f.db.run(async (ctx) => {
        await ctx.db.insert("feedPoller", { generation: 1, sourceCount: 1, xMonth: "2026-01", xReads: 0 })
    })
    const proof = f.proof([], [textChannel(f, "100")]),
        planned = await f.plan(f.manifest([follow(DID("a"))], [{ sourceId: "500", userId: "500", xp: 10 }]), proof)
    await f.confirm(planned.plan)
    const [item, xp] = planned.items as [BackupItem, BackupItem]
    const refused = await f.apply(item, proof)
    assert.equal(refused.status, 507)
    const { code, error } = (await refused.json()) as { code: string; error: string }
    // Only a refusal with this code carries a sentence the bot may show and send back
    assert.equal(code, "REFUSED")
    // The step was undone as a whole, so the item still waits and no follow is stored
    assert.equal((await f.db.run((ctx) => ctx.db.query("feedSubscriptions").collect())).length, 0)
    const settled = (await read(await refuse(f, item, error))).item as BackupItem
    assert.deepEqual([settled.state, settled.reason], ["conflict", error])
    assert.equal((await read(await f.apply(xp))).item.state, "created")
    await status(await refuse(f, xp, "Not a setting"), 200)
})

test("The preview blocks a game store the server follows for another country", async (t) => {
    const f = await fixture(t)
    await f.db.run(async (ctx) => {
        await ctx.db.insert("feedSubscriptions", {
            serverId: "1",
            provider: "steam",
            accountId: "games:us",
            channelId: "100",
            enabled: true,
            createdAt: 1,
            updatedAt: 1,
            updatedBy: "10",
        })
    })
    const store = (provider: "steam" | "epic"): BackupConfigObject => ({
        family: "feeds",
        sourceId: `${provider}_games_de`,
        value: { provider, accountId: "games:de", channelId: "100" },
    })
    const { items } = await f.plan(
        f.manifest([store("steam"), store("epic")]),
        f.proof([], [textChannel(f, "100")], [], []),
    )
    const by = Object.fromEntries(items.map((x) => [x.sourceId, x]))
    assert.equal(by["steam_games_de"]!.disposition, "blocked")
    assert.match(by["steam_games_de"]!.reason!, /Steam for US/)
    // A store that is followed again posts what is free now, which the owner reads before confirming
    assert.equal(by["epic_games_de"]!.disposition, "create")
    assert.match(by["epic_games_de"]!.warning!, /<#100>/)
})

test("Deleted roles and channels are left out of lists and named, and a list that limits someone is never emptied", async (t) => {
    const f = await fixture(t)
    const response = (name: string, roleIds: string[]): BackupConfigObject => ({
        family: "response",
        sourceId: `custom_${name}`,
        value: {
            kind: "custom",
            name,
            reply: { type: "text", text: "Hello" },
            enabled: true,
            roleIds,
            channelIds: [],
            cooldownSeconds: 0,
            priority: 0,
        },
    })
    const board: BackupConfigObject = {
        family: "board",
        sourceId: "star",
        value: {
            name: "star",
            emoji: "⭐",
            channelId: "100",
            threshold: 3,
            selfReactions: false,
            bots: false,
            ignoredChannelIds: ["101", "102"],
        },
    }
    const proof = f.proof(
        [],
        [f.ref("5"), gone(f, "6"), textChannel(f, "100"), textChannel(f, "101"), textChannel(f, "102", false)],
    )
    const planned = await f.plan(f.manifest([response("some", ["5", "6"]), response("none", ["6"]), board]), proof),
        by = Object.fromEntries(planned.items.map((x) => [x.sourceId, x]))
    assert.equal(by["custom_some"]!.disposition, "create")
    assert.match(by["custom_some"]!.reason!, /<@&6>/)
    // Without its only role the command would be open to everyone, so it stays blocked
    assert.equal(by["custom_none"]!.disposition, "blocked")
    assert.equal(by["star"]!.disposition, "create")
    assert.match(by["star"]!.reason!, /<#102>/)
    await f.confirm(planned.plan)
    for (const item of [by["custom_some"]!, by["star"]!])
        assert.equal((await read(await f.apply(item, proof))).item.state, "created")
    await f.db.run(async (ctx) => {
        assert.deepEqual(only(await ctx.db.query("responseDefinitions").collect()).roleIds, ["5"])
        assert.deepEqual(only(await ctx.db.query("boards").collect()).ignoredChannelIds, ["101"])
    })
    // The next check of the same backup finds nothing left to change
    const again = await f.plan(f.manifest([response("some", ["5", "6"]), board]), proof)
    assert.deepEqual(
        again.items.map((x) => [x.disposition, x.reason]),
        [
            ["skip", null],
            ["skip", null],
        ],
    )
})

test("Settings and texts follow a channel that an earlier restore made again", async (t) => {
    const f = await fixture(t)
    await f.db.run(async (ctx) => {
        const planId = await ctx.db.insert("backupPlans", {
            serverId: "1",
            ownerId: "10",
            provider: f.provider,
            backupId: "a",
            archiveDigest: "a".repeat(64),
            manifestDigest: "a".repeat(64),
            planHash: "a".repeat(64),
            revision: 1,
            createdAt: 1,
            expiresAt: 2,
            itemCount: 0,
            counts: { create: 0, update: 0, delete: 0, skip: 0, blocked: 0 },
            gain: { items: 0, bits: "0", switches: 0 },
            match: false,
            forgotten: true,
        })
        await ctx.db.insert("backupOrigins", {
            serverId: "1",
            provider: f.provider,
            category: "structure",
            family: "structure",
            sourceId: "100",
            state: "created",
            planId,
            itemNo: 1,
            generation: 1,
            mappedId: "200",
            desiredHash: "a".repeat(64),
        })
    })
    const config: BackupConfigObject[] = [
        {
            family: "counter",
            sourceId: "100",
            value: { channelId: "100", kind: "members", template: "Members {count}" },
        },
        {
            family: "sticky",
            sourceId: "101",
            value: { channelId: "101", content: "Read <#100>, not <#999>", intervalSeconds: 60 },
        },
    ]
    const proof = f.proof([], [textChannel(f, "200"), textChannel(f, "101")]),
        planned = await f.plan(f.manifest(config), proof)
    await f.confirm(planned.plan)
    for (const item of planned.items) assert.equal((await read(await f.apply(item, proof))).item.state, "created")
    await f.db.run(async (ctx) => {
        assert.equal(only(await ctx.db.query("counters").collect()).channelId, "200")
        assert.equal(only(await ctx.db.query("stickyMessages").collect()).content, "Read <#200>, not <#999>")
    })
    const again = await f.plan(f.manifest(config), proof)
    assert.deepEqual(
        again.items.map((x) => x.disposition),
        ["skip", "skip"],
    )
})

test("A match restore leaves stage channels alone when the backup is from before they were saved", async (t) => {
    const f = await fixture(t),
        kept = f.channel("100"),
        stage = { ...f.channel("200", "voice"), type: "stage" as const }
    const decided = async () =>
        (
            await f.plan(
                f.manifest([], [], [{ ...kept, capturedAt: f.now() }]),
                f.proof([], [], [f.seen(kept)], [f.listing(kept), f.listing(stage)]),
                true,
            )
        ).items.find((x) => x.sourceId === "200")!
    const old = await decided()
    assert.equal(old.disposition, "skip")
    assert(old.reason)
    f.advance(BACKUP_STAGES_SINCE - f.now())
    assert.equal((await decided()).disposition, "delete")
})

/** A check of 120 members' XP, sent by hand so a test can stop between two parts */
async function startCheck(f: Fixture, extra: Record<string, unknown> = {}) {
    const archive = f.manifest(
            [],
            Array.from({ length: 120 }, (_, i) => ({ sourceId: String(1000 + i), userId: String(1000 + i), xp: 1 })),
        ),
        segments = backupSegments(archive, summarize)
    const { plan } = await read(
        await f.http("/backup/preview-start", {
            serverId: "1",
            context: f.context(),
            header: backupManifestHeader(archive),
            segmentDigests: await Promise.all(segments.map((segment) => backupHash(segment))),
            archiveDigest: "b".repeat(64),
            archive: { channelId: "90", messageId: "77" },
            match: false,
            ...extra,
        }),
    )
    const send = async (segmentNo: number) =>
        (
            await read(
                await f.http("/backup/preview-segment", {
                    serverId: "1",
                    context: f.context(),
                    planId: plan.planId,
                    segmentNo,
                    segment: segments[segmentNo],
                    native: null,
                }),
            )
        ).plan
    return { plan, send, count: segments.length }
}

test("A check is given up ten minutes after its last part, however long it takes, and keeps nothing it no longer needs", async (t) => {
    const f = await fixture(t),
        check = await startCheck(f)
    assert(check.count >= 3)
    let plan
    for (let no = 0; no < check.count; no++) {
        f.advance(9 * MINUTE)
        plan = await check.send(no)
        // expiresAt is what the bot tells a running check from a stopped one by
        if (no < check.count - 1) assert.deepEqual([plan.state, plan.expiresAt], ["building", f.now() + 10 * MINUTE])
    }
    assert.equal(plan.state, "ready")
    const row = await f.db.run(async (ctx) => only(await ctx.db.query("backupPlans").collect()))
    assert.deepEqual([row.segmentDigests, row.segmentItems], [undefined, undefined])
})

test("A check that breaks off is recorded as failed, and the check before it is the latest again", async (t) => {
    const f = await fixture(t),
        earlier = await f.plan(
            f.manifest([{ family: "publishing", sourceId: "publishing", value: { enabled: true } }]),
        ),
        check = await startCheck(f)
    const jobOf = () => f.db.run(async (ctx) => only(await ctx.db.query("backupPreviewJobs").collect()))
    const { recorded } = await read(
        await f.http("/backup/preview-failed", {
            serverId: "1",
            requestedAt: check.plan.createdAt,
            failure: "error",
        }),
    )
    assert.equal(recorded, true)
    const job = await jobOf()
    assert.deepEqual([job.state, job.failure, job.planId], ["failed", "error", earlier.plan.planId])
    // The broken check frees its place at once, and a part that still arrives is told why it is late
    const plans = (await read(await f.query({ type: "plans" }))).plans as { planId: string; forgotten: boolean }[]
    assert.deepEqual(
        plans.filter((x) => !x.forgotten).map((x) => x.planId),
        [earlier.plan.planId],
    )
})

test("A member who deletes their data leaves the restore checks a server still stores", async (t) => {
    const f = await fixture(t),
        ids = Array.from({ length: 130 }, (_, i) => String(1000 + i))
    await f.plan(
        f.manifest(
            [{ family: "publishing", sourceId: "publishing", value: { enabled: true } }],
            ids.map((id) => ({ sourceId: id, userId: id, xp: 5 })),
        ),
    )
    // A check of nobody but this member is left with nothing to restore
    const alone = await f.plan(f.manifest([], [{ sourceId: "1077", userId: "1077", xp: 5 }]))
    await f.confirm(alone.plan)
    await f.plan(
        f.manifest(
            [],
            ids.map((id) => ({ sourceId: id, userId: id, xp: 6 })),
        ),
    )
    f.advance(1000)
    await f.db.run((ctx) => memberDataDelete(ctx, { userId: "1077" }, "1", null))
    await f.db.finishAllScheduledFunctions(() => mock.timers.runAll())
    const left = await f.db.run(async (ctx) => ({
        items: await ctx.db.query("backupItems").collect(),
        changes: await ctx.db.query("backupChanges").collect(),
    }))
    assert(!JSON.stringify(left).includes("1077"))
    // Everyone else is still there
    const members = left.items.flatMap(
        (x) => (x.object as { members?: { userId: string }[] } | undefined)?.members ?? [],
    )
    assert.equal(new Set(members.map((x) => x.userId)).size, 129)
    const single = left.items.find((x) => x.planId === (alone.plan.planId as never))!
    assert.deepEqual([single.state, single.object], ["blocked", undefined])
})

/** A restore whose creation of one channel got no answer */
async function unanswered(f: Fixture, archive: BackupStructureObject) {
    const proof = f.proof([archive]),
        planned = await f.plan(f.manifest([], [{ sourceId: "500", userId: "500", xp: 5 }], [archive]), proof)
    await f.confirm(planned.plan)
    const item = planned.items.find((x) => x.category === "structure")!
    await read(await f.reserve(item, proof))
    await read(await f.claim(item, proof))
    await read(await f.outcome(item, "uncertain"))
    return { ...planned, item }
}
const settle = async (f: Fixture, archive: BackupStructureObject, native: ReturnType<Fixture["proof"]>) =>
    (
        await read(
            await f.http("/backup/settle-origins", {
                serverId: "1",
                context: f.context(),
                native,
                channels: [{ sourceId: archive.sourceId, name: archive.name, type: archive.type }],
            }),
        )
    ).origins as { state: string; mappedId: string | null }[]

test("A channel creation without an answer settles after a day by the channel it made, or by none", async (t) => {
    const f = await fixture(t),
        archive = f.channel("100"),
        startedAt = f.now()
    const id = (at: number) => String(snowflakes.boundary(new Date(at)))
    const { plan } = await unanswered(f, archive)
    const forget = () => f.manage({ type: "forget", binding: binding(plan) })
    const disposition = async (native: ReturnType<Fixture["proof"]>) =>
        only((await f.plan(f.manifest([], [], [{ ...archive, capturedAt: f.now() }]), native)).items).disposition
    // Within the day the channel may still turn up, so nothing is decided
    assert.equal((await forget()).status, 409)
    assert.equal(await disposition(f.proof([archive])), "blocked")
    const made = { ...archive, sourceId: id(startedAt + 1000) },
        // Another channel with that name was there before, and one of another type came later
        before = { ...archive, sourceId: id(startedAt - DAY) },
        other = { ...f.channel("1", "voice"), name: archive.name, sourceId: id(startedAt + 2000) }
    const listed = [f.listing(before), f.listing(other)]
    assert.deepEqual(
        (await settle(f, archive, f.proof([], [], [], [...listed, f.listing(made)]))).map((x) => x.state),
        ["uncertain"],
    )
    f.advance(BACKUP_OPEN_MS)
    // Without Administrator the channel could be hidden, so none in the list proves nothing
    const limited = { ...f.proof([], [], [], listed), botPermissions: "16" }
    assert.equal(only(await settle(f, archive, limited)).state, "uncertain")
    const found = only(await settle(f, archive, f.proof([], [], [], [...listed, f.listing(made)])))
    assert.deepEqual([found.state, found.mappedId], ["created", made.sourceId])
    assert.equal(await disposition(f.proof([], [], [f.seen(made)])), "skip")
    assert.equal((await forget()).status, 200)
})

test("A channel that a day later is nowhere may be created again, and its old check does not stay stored", async (t) => {
    const f = await fixture(t),
        archive = f.channel("100")
    await unanswered(f, archive)
    f.advance(BACKUP_OPEN_MS)
    const none = only(await settle(f, archive, f.proof([], [], [], [])))
    assert.deepEqual([none.state, none.mappedId], ["failed", null])
    const later = await f.plan(f.manifest([], [], [{ ...archive, capturedAt: f.now() }]), f.proof([archive]))
    assert.equal(only(later.items).disposition, "create")
    // A check from before creations settled on their own has no cleanup time, and goes too
    await f.db.run(async (ctx) => {
        for (const plan of await ctx.db.query("backupPlans").collect())
            await ctx.db.patch(plan._id, { cleanupAt: undefined })
    })
    await f.clean()
    f.advance(30 * DAY)
    for (let pass = 0; pass < 6; pass++) await f.clean()
    assert.deepEqual(
        await f.db.run(async (ctx) => [
            (await ctx.db.query("backupPlans").collect()).length,
            (await ctx.db.query("backupItems").collect()).length,
        ]),
        [0, 0],
    )
})

test("An export names followed accounts only for a bot that can read the names", async (t) => {
    const f = await fixture(t)
    await f.db.run(async (ctx) => {
        await ctx.db.insert("twitchSources", {
            twitchChannelId: "12345",
            login: "streamer",
            title: "The Streamer",
            mode: "subscribe",
            failures: 0,
            createdAt: 1,
        })
        await ctx.db.insert("twitchSubscriptions", {
            serverId: "1",
            twitchChannelId: "12345",
            channelId: "100",
            enabled: true,
            createdAt: 1,
            updatedAt: 1,
            updatedBy: "10",
        })
    })
    const exported = async (names?: true) => {
        let cursor: string | undefined
        for (;;) {
            const page = await read(
                await f.http("/backup/snapshot-page", {
                    serverId: "1",
                    context: f.context(),
                    selected: ["config"],
                    ...(cursor ? { cursor } : {}),
                    ...(names ? { names } : {}),
                }),
            )
            const found = page.config.find((x: BackupConfigObject) => x.family === "twitch")
            if (found) return found as BackupConfigObject
            cursor = page.cursor
        }
    }
    assert(!("name" in (await exported())))
    const named = await exported(true)
    assert.equal(named.name, "The Streamer")
    // The name shows in the check and is no difference by itself
    process.env.NEONFLUX_TWITCH_CLIENT_ID = process.env.NEONFLUX_TWITCH_CLIENT_SECRET = "synthetic"
    t.after(() => {
        delete process.env.NEONFLUX_TWITCH_CLIENT_ID
        delete process.env.NEONFLUX_TWITCH_CLIENT_SECRET
    })
    const item = only((await f.plan(f.manifest([named]), f.proof([], [textChannel(f, "100")]))).items)
    assert.deepEqual([item.name, item.disposition], ["The Streamer", "skip"])
})
