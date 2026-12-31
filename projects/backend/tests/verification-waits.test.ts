import assert from "node:assert/strict"
import type { TestContext } from "node:test"
import { defaultRolesSettings } from "../convex/rolesDomain.ts"
import { cleanupVerificationWaits } from "../convex/verificationWaits.ts"
import { botCall } from "./bot-service.ts"
import { convexBackend } from "./convex-backend.ts"
import { scopedTest } from "./test-env.ts"

const modules = {
    "../convex/schema.ts": () => import("../convex/schema.ts"),
    "../convex/botService.ts": () => import("../convex/botService.ts"),
    "../convex/roles.ts": () => import("../convex/roles.ts"),
    "../convex/verificationWaits.ts": () => import("../convex/verificationWaits.ts"),
    "../convex/_generated/api.js": () => import("../convex/_generated/api.js"),
    "../convex/_generated/server.js": () => import("../convex/_generated/server.js"),
}
const test = scopedTest({
    env: { NEONFLUX_SERVER_ID: "1", NEONFLUX_BOT_API_SECRET: "synthetic-waits-service-secret-not-real-000" },
})
const ACCESS = "40",
    ADMIN = "90",
    HOUR = 3600000

async function fixture(test: TestContext) {
    let now = 1700000000000,
        message = 70
    test.mock.timers.enable({ apis: ["setTimeout"] })
    test.mock.method(Date, "now", () => now)
    const t = convexBackend(modules),
        mappings = [{ emoji: "✅", roleId: ACCESS, prerequisiteRoleIds: [], exclusionRoleIds: [] }]
    await t.run(async (ctx) => {
        await ctx.db.insert("roleSettings", {
            dashboardRevision: 0,
            serverId: "1",
            config: { ...defaultRolesSettings(), verificationEnabled: true },
            nextPanelRevision: 3,
        })
        await ctx.db.insert("serverStaff", { serverId: "1", ownerId: "10", adminRoleIds: [ADMIN] })
        await ctx.db.insert("rolePanels", {
            serverId: "1",
            name: "rules",
            kind: "verification",
            revision: 2,
            enabled: true,
            exclusive: false,
            mappings,
            withdrawing: false,
            published: {
                revision: 2,
                publishedAt: now - 1000,
                postNo: 1,
                postGeneration: 1,
                channelId: "30",
                messageId: "50",
                botId: "999",
                content: { content: "Synthetic rules" },
                mappings,
                exclusive: false,
            },
        })
    })
    const http = async (path: string, body: object) => {
        const response = await botCall(t, path, { serverId: "1", ...body })
        return { status: response.status, body: (await response.json()) as any }
    }
    const at = (ms: number) => new Date(ms).toISOString()
    const waits = async (operation: object) => {
        const { status, body } = await http("/verification/waits", { operation })
        assert.equal(status, 200, JSON.stringify(body))
        return body
    }
    return {
        t,
        http,
        at,
        now: () => now,
        advance: (ms: number) => {
            now += ms
        },
        settings: async (patch: object) =>
            assert.equal(
                (
                    await http("/roles/manage", {
                        messageId: String(message++),
                        createdAt: now,
                        actor: {
                            originServerId: "1",
                            userId: "10",
                            roleIds: [],
                            isOwner: true,
                            isAdministrator: false,
                            nativePermissionAuthorized: true,
                        },
                        operation: { type: "settings", patch },
                    })
                ).status,
                200,
            ),
        join: (userId: string, joinedAt = at(now), roleIds: string[] = []) =>
            waits({ type: "add", members: [{ userId, joinedAt, roleIds }] }),
        due: async () => (await waits({ type: "due" })).members.map((row: { userId: string }) => row.userId),
        judge: async (userId: string, joinedAt: string, rest: object = {}) =>
            (
                await waits({
                    type: "judge",
                    context: {
                        originServerId: "1",
                        userId,
                        joinedAt,
                        roleIds: [],
                        isBot: false,
                        timeoutUntil: null,
                        botId: "999",
                        botAuthorized: true,
                        roles: [],
                        ...rest,
                    },
                })
            ).hours,
        settle: (userId: string, joinedAt: string, outcome: string) =>
            waits({ type: "settle", userId, joinedAt, outcome }),
        rows: () => t.run((ctx) => ctx.db.query("verificationWaits").collect()),
        panel: (patch: object) =>
            t.run(async (ctx) => {
                const panel = await ctx.db.query("rolePanels").first()
                await ctx.db.patch(panel!._id, patch)
            }),
    }
}

test("Nobody is kicked until a server turns it on, and then only who joins from then on, 24 hours after joining", async (test) => {
    const f = await fixture(test)
    assert.deepEqual(await f.join("20"), { type: "added", added: 0, since: null, roleId: null })
    const before = f.at(f.now() - 1000)
    await f.settings({ verificationKickEnabled: true })
    // Who was there before stays, however long that is ago and however often the bot names them
    assert.deepEqual(await f.join("20", before), { type: "added", added: 0, since: f.now(), roleId: ACCESS })
    f.advance(60000)
    const joined = f.at(f.now())
    assert.equal((await f.join("21")).added, 1)
    assert.equal((await f.join("21", joined)).added, 0)
    // Who never has to verify, and who came with the role, waits for nothing
    for (const [userId, roleIds] of [
        ["10", []],
        ["22", [ADMIN]],
        ["23", [ACCESS]],
    ] as const)
        assert.equal((await f.join(userId, joined, [...roleIds])).added, 0, userId)
    f.advance(24 * HOUR - 1)
    assert.deepEqual(await f.due(), [])
    assert.equal(await f.judge("21", joined), null)
    f.advance(1)
    assert.deepEqual(await f.due(), ["21"])
    // Only this membership counts
    assert.equal(await f.judge("21", f.at(f.now())), null)
    assert.equal(await f.judge("21", joined), 24)
    await f.settle("21", joined, "kicked")
    assert.deepEqual(await f.rows(), [])
    const [, entry] = await f.t.run((ctx) => ctx.db.query("auditLogEntries").collect())
    assert.deepEqual(
        [entry!.source, entry!.summary],
        ["system", "Kicked member 21, who did not verify within 24 hours"],
    )
})

test("A server chooses the time, and a change of it leaves those who are waiting the time they joined with", async (test) => {
    const f = await fixture(test)
    await f.settings({ verificationKickEnabled: true, verificationKickHours: 3 })
    const joined = f.at(f.now())
    await f.join("20")
    await f.settings({ verificationKickHours: 1 })
    await f.join("21")
    f.advance(HOUR)
    assert.deepEqual(await f.due(), ["21"])
    assert.equal(await f.judge("21", joined), 1)
    f.advance(2 * HOUR)
    assert.equal(await f.judge("20", joined), 3)
    for (const hours of [0, 721, 1.5])
        assert.equal(
            (
                await f.http("/roles/manage", {
                    messageId: "99",
                    createdAt: f.now(),
                    actor: {
                        originServerId: "1",
                        userId: "10",
                        roleIds: [],
                        isOwner: true,
                        isAdministrator: false,
                        nativePermissionAuthorized: true,
                    },
                    operation: { type: "settings", patch: { verificationKickHours: hours } },
                })
            ).status,
            400,
        )
})

test("Someone who got in some other way, or is in the middle of it, is not kicked", async (test) => {
    const f = await fixture(test)
    await f.settings({ verificationKickEnabled: true, verificationKickHours: 1 })
    const joined = f.at(f.now())
    for (const userId of ["20", "21", "22", "23", "24", "25"]) await f.join(userId)
    f.advance(HOUR)
    // The role by hand, a role that makes an administrator, and a bot
    assert.equal(await f.judge("20", joined, { roleIds: [ACCESS] }), null)
    assert.equal(await f.judge("21", joined, { roleIds: [ADMIN] }), null)
    assert.equal(await f.judge("22", joined, { isBot: true }), null)
    assert.deepEqual(
        (await f.rows()).map((row) => row.userId),
        ["23", "24", "25"],
    )
    // A timeout gives the whole time again once it is over
    const free = f.now() + 5 * HOUR
    assert.equal(await f.judge("23", joined, { timeoutUntil: f.at(free) }), null)
    assert.equal((await f.rows())[0]!.kickAt, free + HOUR)
    // An open link and a passed check that waits for its role
    for (const [userId, status] of [
        ["24", "issued"],
        ["25", "solved"],
    ] as const)
        await f.t.run((ctx) =>
            ctx.db.insert("verificationLinks", {
                serverId: "1",
                userId,
                joinedAt: joined,
                panelName: "rules",
                rulesRevision: 2,
                publishedMessageId: "50",
                linkHash: userId,
                sourceId: `verify_${userId}`,
                createdAt: f.now(),
                linkExpiresAt: f.now() + 600000,
                expiresAt: f.now() + 24 * HOUR,
                status,
                attempts: 0,
            }),
        )
    assert.equal(await f.judge("24", joined), null)
    assert.equal(await f.judge("25", joined), null)
    assert.deepEqual(await f.due(), [])
    f.advance(600000)
    // The link ran out unused
    assert.equal(await f.judge("24", joined), 1)
    assert.equal(await f.judge("25", joined), null)
})

test("While nobody can verify nobody is kicked, and everyone whose time ran out meanwhile gets all of it again", async (test) => {
    const f = await fixture(test)
    await f.settings({ verificationKickEnabled: true, verificationKickHours: 2 })
    const joined = f.at(f.now())
    await f.join("20")
    for (const [close, open] of [
        [() => f.settings({ verificationEnabled: false }), () => f.settings({ verificationEnabled: true })],
        [() => f.panel({ enabled: false }), () => f.panel({ enabled: true })],
        [() => f.panel({ withdrawing: true }), () => f.panel({ withdrawing: false })],
    ] as const) {
        await close()
        f.advance(2 * HOUR)
        assert.equal(await f.judge("20", joined), null)
        assert.equal((await f.rows())[0]!.kickAt, f.now() + 2 * HOUR)
        await open()
        assert.deepEqual(await f.due(), [])
        f.advance(2 * HOUR)
        assert.deepEqual(await f.due(), ["20"])
        await close()
        assert.deepEqual(await f.due(), [])
        assert.equal((await f.rows())[0]!.kickAt, f.now() + 2 * HOUR)
        await open()
    }
    f.advance(2 * HOUR)
    assert.equal(await f.judge("20", joined), 2)
})

test("Turning it off ends every wait, turning it on again starts over, and a member who cannot be kicked is looked at later", async (test) => {
    const f = await fixture(test)
    await f.settings({ verificationKickEnabled: true, verificationKickHours: 1 })
    const joined = f.at(f.now())
    await f.join("20")
    await f.join("21")
    f.advance(HOUR)
    await f.settle("21", joined, "wait")
    assert.deepEqual(await f.due(), ["20"])
    // Off and on again: Who joined before the new start stays
    await f.settings({ verificationKickEnabled: false })
    await f.settings({ verificationKickEnabled: true })
    assert.equal(await f.judge("20", joined), null)
    f.advance(HOUR)
    assert.deepEqual(await f.due(), ["21"])
    await f.settings({ verificationKickEnabled: false })
    assert.deepEqual(await f.due(), [])
    assert.deepEqual(await f.rows(), [])
})

test("A new membership starts over, and rows nobody could settle go a month after their time", async (test) => {
    const f = await fixture(test)
    await f.settings({ verificationKickEnabled: true, verificationKickHours: 1 })
    const first = f.at(f.now())
    await f.join("20")
    f.advance(HOUR / 2)
    const second = f.at(f.now())
    await f.join("20")
    f.advance(HOUR / 2)
    assert.deepEqual(await f.due(), [])
    // A late word about the first membership changes nothing about the second
    await f.settle("20", first, "gone")
    f.advance(HOUR / 2)
    assert.equal(await f.judge("20", second), 1)
    f.advance(30 * 24 * HOUR - 1)
    await f.t.run((ctx) => cleanupVerificationWaits(ctx, f.now()))
    assert.equal((await f.rows()).length, 1)
    f.advance(1)
    await f.t.run((ctx) => cleanupVerificationWaits(ctx, f.now()))
    assert.deepEqual(await f.rows(), [])
})
