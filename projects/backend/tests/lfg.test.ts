import assert from "node:assert/strict"
import { convexBackend } from "./convex-backend.ts"
import { botCall } from "./bot-service.ts"
import { scopedTest } from "./test-env.ts"

const now = Date.parse("2026-01-01T00:00:00Z"),
    secret = "synthetic-lfg-test-secret-not-a-credential-00000"
let clock = now
const test = scopedTest({
    env: { NEONFLUX_SERVER_ID: "10", NEONFLUX_BOT_API_SECRET: secret, NEONFLUX_SERVER_MODE: undefined },
    setup: (t) => {
        clock = now
        t.mock.timers.enable({ apis: ["setTimeout"] })
        t.mock.method(Date, "now", () => clock)
    },
})
const modules = Object.fromEntries(
    ["lfg", "voice", "botService", "_generated/api", "_generated/server"].map((name) => [
        `../convex/${name}.${name.startsWith("_generated") ? "js" : "ts"}`,
        () => import(`../convex/${name}.${name.startsWith("_generated") ? "js" : "ts"}`),
    ]),
)
const member = (userId: string) => ({
    originServerId: "10",
    userId,
    roleIds: [],
    isOwner: false,
    isAdministrator: false,
    nativePermissionAuthorized: false,
})
const manager = { ...member("99"), isOwner: true, nativePermissionAuthorized: true }
const host = "21",
    other = "22",
    third = "23"

async function fixture() {
    const t = convexBackend(modules)
    let sequence = 1000
    const post = async (path: string, body: unknown, expected = 200) => {
        const response = await botCall(t, path, body)
        const result = await response.json()
        assert.equal(response.status, expected, JSON.stringify(result))
        assert(!JSON.stringify(result).includes(secret))
        return result
    }
    const manage = (operation: unknown, who: ReturnType<typeof member> = member(host), expected = 200) =>
        post(
            "/lfg/manage",
            {
                serverId: "10",
                messageId: String(++sequence),
                createdAt: clock,
                actor: who,
                managerAuthorized: who === manager,
                operation,
            },
            expected,
        )
    const settings = (patch: Record<string, unknown>, expected = 200) =>
        manage({ type: "settings", patch }, manager, expected)
    const generator = (channelId = "50") =>
        t.run(async (ctx) => {
            await ctx.db.insert("voiceGenerators", {
                serverId: "10",
                channelId,
                categoryId: "40",
                template: "{owner}'s room",
                userLimit: null,
                region: null,
                revision: 1,
                createdAt: now,
                updatedAt: now,
            })
        })
    const create = (who = host, fields: Record<string, unknown> = {}) =>
        manage({ type: "create", activity: "Deep Rock", size: 3, ...fields }, member(who))
    const count = (table: "lfgGroups" | "lfgMembers" | "voiceRooms" | "auditLogEntries") =>
        t.run(async (ctx) => (await ctx.db.query(table).collect()).length)
    const ready = async () => {
        await generator()
        await settings({ enabled: true, channelId: "60", generatorChannelId: "50" })
    }
    return { t, post, manage, settings, generator, create, count, ready }
}

test("Settings need a manager, check their bounds and generator, and share one audited revision", async () => {
    const f = await fixture()
    await f.manage({ type: "settings", patch: { enabled: true } }, member(host), 403)
    for (const patch of [
        {},
        { expiryMinutes: 9 },
        { expiryMinutes: 1441 },
        { maxSize: 1 },
        { maxSize: 26 },
        { memberGroups: 6 },
        { serverGroups: 51 },
        { enabled: "yes" },
    ])
        await f.settings(patch, 400)
    // A generator is checked when it is chosen
    await f.settings({ generatorChannelId: "50" }, 404)
    await f.generator()
    const saved = await f.settings({ enabled: true, channelId: "60", generatorChannelId: "50", maxSize: 5 })
    assert.deepEqual(saved, {
        type: "settings",
        revision: 1,
        settings: {
            enabled: true,
            channelId: "60",
            generatorChannelId: "50",
            expiryMinutes: 60,
            maxSize: 5,
            memberGroups: 1,
            serverGroups: 20,
        },
    })
    assert.equal((await f.settings({ generatorChannelId: null })).revision, 2)
    assert.equal(await f.count("auditLogEntries"), 2)
    const listed = await f.post("/lfg/query", { serverId: "10", operation: { type: "list" } })
    assert.deepEqual([listed.revision, listed.settings.generatorChannelId, listed.groups], [2, null, []])
})

test("Groups follow the size and open group limits, and members join and leave", async () => {
    const f = await fixture()
    assert.deepEqual(await f.create(), { type: "refused", reason: "off" })
    await f.ready()
    assert.deepEqual(await f.create(host, { size: 11 }), { type: "refused", reason: "size", limit: 10 })
    const { group } = await f.create(host, { note: "Haz 5", startsInMinutes: 30 })
    // An open group with a start time stays open for the expiry time after it
    assert.deepEqual(group, {
        groupNo: 1,
        hostId: host,
        activity: "Deep Rock",
        size: 3,
        note: "Haz 5",
        startsAt: now + 1800000,
        channelId: "60",
        messageId: null,
        memberIds: [host],
        expiresAt: now + 5400000,
        createdAt: now,
    })
    assert.deepEqual(await f.create(), { type: "refused", reason: "member-limit", limit: 1 })
    await f.settings({ serverGroups: 2 })
    assert.equal((await f.create(other)).group.groupNo, 2)
    assert.deepEqual(await f.create(third), { type: "refused", reason: "server-limit", limit: 2 })
    for (const invalid of [
        { activity: "" },
        { activity: "x".repeat(51) },
        { activity: "Two\nlines" },
        { size: 1 },
        { note: "x".repeat(201) },
        { startsInMinutes: 10081 },
    ])
        await f.manage({ type: "create", activity: "Game", size: 3, ...invalid }, member(third), 400)

    assert.deepEqual(await f.manage({ type: "join", groupNo: 1 }), { type: "refused", reason: "joined" })
    assert.deepEqual((await f.manage({ type: "join", groupNo: 1 }, member(other))).group.memberIds, [host, other])
    assert.deepEqual(await f.manage({ type: "join", groupNo: 1 }, member(other)), { type: "refused", reason: "joined" })
    assert.deepEqual(await f.manage({ type: "leave", groupNo: 1 }), { type: "refused", reason: "host" })
    assert.deepEqual(await f.manage({ type: "leave", groupNo: 1 }, member(third)), {
        type: "refused",
        reason: "not-joined",
    })
    assert.deepEqual((await f.manage({ type: "leave", groupNo: 1 }, member(other))).group.memberIds, [host])
    assert.deepEqual((await f.manage({ type: "card", groupNo: 1, messageId: "700" })).group.messageId, "700")
    assert.deepEqual(await f.manage({ type: "join", groupNo: 9 }), { type: "refused", reason: "missing" })

    // Only the host or a manager cancels, and a cancelled group leaves no rows
    await f.manage({ type: "join", groupNo: 1 }, member(third))
    assert.deepEqual(await f.manage({ type: "cancel", groupNo: 1 }, member(third)), {
        type: "refused",
        reason: "permission",
    })
    const closed = await f.manage({ type: "cancel", groupNo: 1 }, manager)
    assert.deepEqual([closed.type, closed.group.memberIds, closed.group.messageId], ["closed", [host, third], "700"])
    assert.deepEqual([await f.count("lfgGroups"), await f.count("lfgMembers")], [1, 0])
})

test("A full group or its host starts it, and the room is recorded as the host's temporary voice room", async () => {
    const f = await fixture()
    await f.ready()
    await f.create()
    await f.manage({ type: "join", groupNo: 1 }, member(other))
    const preview = await f.post("/lfg/query", { serverId: "10", operation: { type: "start", groupNo: 1 } })
    assert.deepEqual(
        [preview.group.memberIds, preview.generator.channelId, preview.generator.categoryId],
        [[host, other], "50", "40"],
    )
    assert.deepEqual(await f.manage({ type: "start", groupNo: 1, channelId: "800" }, member(other)), {
        type: "refused",
        reason: "permission",
    })
    // The last free seat fills the group, and then any member may start it
    await f.manage({ type: "join", groupNo: 1 }, member(third))
    assert.deepEqual(await f.manage({ type: "join", groupNo: 1 }, member("24")), { type: "refused", reason: "full" })
    const started = await f.manage({ type: "start", groupNo: 1, channelId: "800" }, member(third))
    assert.deepEqual(
        [started.type, started.created, started.room, started.group.memberIds],
        [
            "started",
            true,
            { channelId: "800", ownerId: host, generatorChannelId: "50", createdAt: now },
            [host, other, third],
        ],
    )
    assert.deepEqual([await f.count("lfgGroups"), await f.count("lfgMembers"), await f.count("voiceRooms")], [0, 0, 1])
    assert.deepEqual(await f.manage({ type: "start", groupNo: 1, channelId: "801" }), {
        type: "refused",
        reason: "missing",
    })

    // A host who already owns a room keeps it for the next group, so the new channel is not recorded
    await f.create()
    const again = await f.manage({ type: "start", groupNo: 2, channelId: "802" })
    assert.deepEqual([again.type, again.created, again.room.channelId], ["started", false, "800"])
    assert.equal(await f.count("voiceRooms"), 1)

    // A removed generator stops rooms, and the group stays open
    await f.create(other)
    await f.t.run(async (ctx) => {
        for (const row of await ctx.db.query("voiceGenerators").collect()) await ctx.db.delete(row._id)
    })
    assert.deepEqual(await f.manage({ type: "start", groupNo: 3, channelId: "803" }, member(other)), {
        type: "refused",
        reason: "generator",
    })
    // Turning the feature off pauses joining and starting
    await f.settings({ enabled: false })
    assert.deepEqual(await f.manage({ type: "join", groupNo: 3 }), { type: "refused", reason: "off" })
    assert.deepEqual(await f.manage({ type: "start", groupNo: 3, channelId: "803" }, member(other)), {
        type: "refused",
        reason: "off",
    })
    assert.equal(await f.count("lfgGroups"), 1)
})

test("Groups close when their time runs out, ten per work request", async () => {
    const f = await fixture()
    await f.ready()
    await f.settings({ memberGroups: 5, serverGroups: 50 })
    for (let index = 0; index < 12; index++) await f.create(String(30 + Math.floor(index / 5)))
    await f.manage({ type: "join", groupNo: 1 }, member(other))
    assert.deepEqual(await f.post("/lfg/work", { serverId: "10" }), { groups: [] })
    clock = now + 3600000
    assert.deepEqual(await f.manage({ type: "join", groupNo: 2 }, member(other)), {
        type: "refused",
        reason: "missing",
    })
    const first = await f.post("/lfg/work", { serverId: "10" })
    assert.equal(first.groups.length, 10)
    assert.deepEqual(first.groups[0].memberIds, ["30", other])
    assert.equal((await f.post("/lfg/work", { serverId: "10" })).groups.length, 2)
    assert.deepEqual([await f.count("lfgGroups"), await f.count("lfgMembers")], [0, 0])
})

test("A full group with a start time waits for it, frees its place when someone leaves and is handed to the bot five minutes before", async () => {
    const f = await fixture()
    await f.ready()
    const work = () => f.post("/lfg/work", { serverId: "10", rooms: true })
    await f.create(host, { size: 2, startsInMinutes: 60 })
    await f.manage({ type: "join", groupNo: 1 }, member(other))
    // Only its host or a manager opens it early
    assert.deepEqual(await f.manage({ type: "start", groupNo: 1, channelId: "800" }, member(other)), {
        type: "refused",
        reason: "permission",
    })
    // A place given back before the time leaves nothing to open
    await f.manage({ type: "leave", groupNo: 1 }, member(other))
    clock = now + 56 * 60000
    assert.deepEqual(await work(), { groups: [], rooms: [] })
    // Filled again within the last five minutes, any member may start it at once
    await f.manage({ type: "join", groupNo: 1 }, member(third))
    assert.deepEqual(await work(), { groups: [], rooms: [] })
    assert.equal((await f.manage({ type: "start", groupNo: 1, channelId: "800" }, member(third))).type, "started")

    clock = now
    await f.create(other, { size: 2, startsInMinutes: 60 })
    await f.manage({ type: "join", groupNo: 2 }, member(third))
    clock = now + 55 * 60000 - 1
    assert.deepEqual((await work()).rooms, [])
    clock++
    // A bot that does not ask for rooms gets the answer it knows
    assert.deepEqual(await f.post("/lfg/work", { serverId: "10" }), { groups: [] })
    await f.settings({ enabled: false })
    assert.deepEqual((await work()).rooms, [])
    await f.settings({ enabled: true })
    assert.deepEqual(
        (await work()).rooms.map((group: { groupNo: number; memberIds: string[] }) => [group.groupNo, group.memberIds]),
        [[2, [other, third]]],
    )
    // A room that did not open is due again only after a while
    assert.deepEqual((await work()).rooms, [])
    clock += 300000
    assert.equal((await work()).rooms.length, 1)
})

test("A member who left the server gives their places back, and the groups they host close", async () => {
    const f = await fixture()
    await f.ready()
    await f.create()
    await f.create(other, { size: 2, startsInMinutes: 60 })
    await f.manage({ type: "join", groupNo: 2 }, member(host))
    await f.manage({ type: "join", groupNo: 1 }, member(third))
    const gone = await f.post("/lfg/work", { serverId: "10", left: host })
    assert.deepEqual(
        [gone.groups, gone.left].map((groups: { groupNo: number; memberIds: string[] }[]) =>
            groups.map((group) => [group.groupNo, group.memberIds]),
        ),
        [[[1, [host, third]]], [[2, [other]]]],
    )
    assert.deepEqual([await f.count("lfgGroups"), await f.count("lfgMembers")], [1, 0])
    clock = now + 55 * 60000
    assert.deepEqual((await f.post("/lfg/work", { serverId: "10", rooms: true })).rooms, [])
})

test("Joining a group enforces timeout, DEFCON, jail, quarantine and verification fences", async () => {
    const f = await fixture()
    await f.ready()
    await f.create()
    const joinedAt = new Date(now - 60000).toISOString()
    const cardJoin = (
        userId: string,
        overrides: Partial<{
            roleIds: string[]
            isBot: boolean
            timeoutUntil: string | null
            canView: boolean
            canReadHistory: boolean
        }> = {},
        operation: unknown = { type: "join", groupNo: 1 },
    ) =>
        f.post("/lfg/manage", {
            serverId: "10",
            messageId: "700",
            createdAt: clock,
            actor: member(userId),
            managerAuthorized: false,
            member: {
                originServerId: "10",
                userId,
                joinedAt,
                roleIds: [],
                isBot: false,
                timeoutUntil: null,
                canView: true,
                canReadHistory: true,
                ...overrides,
            },
            operation,
        })
    // Timed-out member or one who cannot view/read history is refused
    assert.deepEqual(await cardJoin(other, { timeoutUntil: new Date(now + 60000).toISOString() }), {
        type: "refused",
        reason: "ineligible",
    })
    assert.deepEqual(await cardJoin(other, { canView: false }), { type: "refused", reason: "ineligible" })
    assert.deepEqual(await cardJoin(other, { canReadHistory: false }), { type: "refused", reason: "ineligible" })
    // Raised DEFCON blocks joining
    await f.t.run(async (ctx) => {
        await ctx.db.insert("moderationSettings", {
            serverId: "10",
            nextCaseNo: 1,
            nextAppealNo: 1,
            config: {
                staffRoleIds: { moderation: [], cases: [], automod: [], security: [], appeals: [] },
                logChannelId: null,
                manualModerationEnabled: true,
                automodEnabled: false,
                automodMode: "dry-run",
                automodBotMessagesEnabled: false,
                securityEnabled: false,
                securityMode: "dry-run",
                joinEnabled: false,
                joinThreshold: 5,
                joinWindowSeconds: 10,
                joinDefcon2: false,
                honeypotEnabled: false,
                honeypotChannelIds: [],
                watchlistEnabled: false,
                appealsEnabled: true,
                defcon: 2,
            },
        })
    })
    assert.deepEqual(await cardJoin(other), { type: "refused", reason: "ineligible" })
    // Restore DEFCON 3 and require verification
    await f.t.run(async (ctx) => {
        const mod = (await ctx.db.query("moderationSettings").first())!
        await ctx.db.patch(mod._id, { config: { ...mod.config, defcon: 3 } })
        await ctx.db.insert("roleSettings", {
            serverId: "10",
            dashboardRevision: 1,
            nextPanelRevision: 2,
            config: {
                revision: 1,
                autoroleEnabled: false,
                autoroleIds: [],
                humansOnly: true,
                panelsEnabled: false,
                verificationEnabled: true,
            },
        })
        const mapping = { emoji: "✅", roleId: "888", prerequisiteRoleIds: [], exclusionRoleIds: [] }
        await ctx.db.insert("rolePanels", {
            serverId: "10",
            name: "verify",
            kind: "verification",
            revision: 1,
            enabled: true,
            exclusive: false,
            withdrawing: false,
            mappings: [mapping],
            published: {
                revision: 1,
                publishedAt: now,
                postNo: 1,
                postGeneration: 1,
                channelId: "60",
                messageId: "701",
                botId: "999",
                content: { content: "Verify" },
                mappings: [mapping],
                exclusive: false,
            },
        })
    })
    // Unverified member is refused; once acknowledged with verified ownership and role, join succeeds
    assert.deepEqual(await cardJoin(other), { type: "refused", reason: "ineligible" })
    // Posting a group asks the same
    assert.deepEqual(await cardJoin(other, {}, { type: "create", activity: "Chess", size: 2 }), {
        type: "refused",
        reason: "ineligible",
    })
    await f.t.run(async (ctx) => {
        await ctx.db.insert("roleAcknowledgments", {
            serverId: "10",
            userId: other,
            joinedAt,
            panelName: "verify",
            rulesRevision: 1,
            acknowledgedAt: now,
            advancedVerified: true,
        })
        const ownershipId = await ctx.db.insert("roleOwnership", {
            serverId: "10",
            userId: other,
            joinedAt,
            roleId: "888",
            generation: 1,
            owned: true,
            protected: true,
            status: "idle",
            updatedAt: now,
        })
        await ctx.db.insert("roleReferences", {
            serverId: "10",
            consumerKey: "panel:verify:1",
            roleId: "888",
            configuration: false,
            desired: true,
            ownershipId,
            createdAt: now,
        })
    })
    const joined = await cardJoin(other, { roleIds: ["888"] })
    assert.equal(joined.type, "group")
    assert.deepEqual(joined.group.memberIds, [host, other])
})
