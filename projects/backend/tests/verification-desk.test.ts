import assert from "node:assert/strict"
import type { TestContext } from "node:test"
import { api } from "../convex/_generated/api.js"
import { tokenHash } from "../convex/dashboard.ts"
import { defaultRolesSettings } from "../convex/rolesDomain.ts"
import { rulesStanding } from "../convex/rulesStanding.ts"
import { cleanupVerificationDesk } from "../convex/verificationDesk.ts"
import { botCall } from "./bot-service.ts"
import { convexBackend } from "./convex-backend.ts"
import { scopedTest } from "./test-env.ts"

const modules = {
    "../convex/schema.ts": () => import("../convex/schema.ts"),
    "../convex/botService.ts": () => import("../convex/botService.ts"),
    "../convex/verification.ts": () => import("../convex/verification.ts"),
    "../convex/verificationDesk.ts": () => import("../convex/verificationDesk.ts"),
    "../convex/dashboard.ts": () => import("../convex/dashboard.ts"),
    "../convex/roleParticipation.ts": () => import("../convex/roleParticipation.ts"),
    "../convex/roleLifecycle.ts": () => import("../convex/roleLifecycle.ts"),
    "../convex/greetingLifecycle.ts": () => import("../convex/greetingLifecycle.ts"),
    "../convex/_generated/api.js": () => import("../convex/_generated/api.js"),
    "../convex/_generated/server.js": () => import("../convex/_generated/server.js"),
}
const test = scopedTest({
    env: { NEONFLUX_SERVER_ID: "1", NEONFLUX_BOT_API_SECRET: "synthetic-desk-service-secret-not-real-0000" },
})
const manager = "a".repeat(64),
    member = "b".repeat(64),
    ACCESS = "40",
    ADMIN = "90"

async function fixture(test: TestContext) {
    let now = 1700000000000
    test.mock.timers.enable({ apis: ["setTimeout"] })
    test.mock.method(Date, "now", () => now)
    const t = convexBackend(modules),
        joinedAt = new Date(now - 86400000 * 30).toISOString(),
        mappings = [{ emoji: "✅", roleId: ACCESS, prerequisiteRoleIds: [], exclusionRoleIds: [] }]
    await t.run(async (ctx) => {
        await ctx.db.insert("roleSettings", {
            dashboardRevision: 0,
            serverId: "1",
            config: { ...defaultRolesSettings(), verificationEnabled: true },
            nextPanelRevision: 3,
        })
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
    for (const [token, userId, servers] of [
        [manager, "10", [{ id: "1", name: "Guild" }]],
        [member, "20", []],
    ] as const) {
        const hash = await tokenHash(token)
        await t.run((ctx) =>
            ctx.db.insert("dashboardSessions", {
                tokenHash: hash,
                userId,
                userName: "Synthetic",
                servers: [...servers],
                memberServers: [{ id: "1", name: "Guild" }],
                expiresAt: now + 3600000,
                lifetimeAt: now + 3600000,
            }),
        )
    }
    const http = async (path: string, body: object) => {
        const response = await botCall(t, path, { serverId: "1", ...body })
        return { status: response.status, body: (await response.json()) as any }
    }
    const context = (userId: string, roleIds: string[] = []) => ({
        originServerId: "1",
        userId,
        joinedAt,
        roleIds,
        isBot: false,
        timeoutUntil: null,
        botId: "999",
        botAuthorized: true,
        roles: [{ roleId: ACCESS, permissions: "0", botCanManage: true, actorCanManage: true }],
    })
    const scope = { sessionToken: manager, serverId: "1" }
    return {
        t,
        http,
        context,
        joinedAt,
        standing: async (userId: string, roleIds: string[] = []) =>
            (await t.run((ctx) => rulesStanding(ctx, "1", { userId, joinedAt, roleIds }))).standing,
        view: () => t.query(api.verificationDesk.view, scope),
        list: (sessionToken = manager) =>
            t.mutation(api.verificationDesk.list, { ...scope, sessionToken, filter: "waiting", text: "", offset: 0 }),
        change: (memberId: string, kind: "grant" | "revoke") =>
            t.mutation(api.verificationDesk.change, { ...scope, memberId, kind }),
        jobs: async () => (await http("/verification/desk/ready", {})).body.jobs as any[],
        evaluate: (sourceId: string, userId: string, roleIds: string[], operation: object, actor?: object) =>
            http("/roles/evaluate", { sourceId, createdAt: now, context: context(userId, roleIds), operation, actor }),
        advance: (ms: number) => {
            now += ms
        },
        now: () => now,
    }
}

test("The owner, administrators and people whom staff gave the role never have to accept the rules", async (test) => {
    const f = await fixture(test)
    assert.equal(await f.standing("10"), "none")
    assert.equal((await f.http("/roles/staff", { ownerId: "10", adminRoleIds: [ADMIN] })).status, 200)
    assert.equal(await f.standing("10"), "staff")
    assert.equal(await f.standing("11", [ADMIN]), "staff")
    assert.equal(await f.standing("11", ["91"]), "none")
    assert.equal(await f.standing("20", [ACCESS]), "given")
    // A role NeonFlux gave for earlier rules is no proof for the current ones
    await f.t.run(async (ctx) => {
        await ctx.db.insert("roleOwnership", {
            serverId: "1",
            userId: "20",
            joinedAt: f.joinedAt,
            roleId: ACCESS,
            generation: 1,
            owned: true,
            protected: false,
            status: "idle",
            updatedAt: 1,
        })
        await ctx.db.insert("roleAcknowledgments", {
            serverId: "1",
            userId: "20",
            joinedAt: f.joinedAt,
            rulesRevision: 1,
            panelName: "rules",
            acknowledgedAt: 1,
            advancedVerified: true,
        })
    })
    assert.equal(await f.standing("20", [ACCESS]), "earlier")
    // Another owner takes the place of the one before
    const told = await f.http("/roles/staff", { ownerId: "12", adminRoleIds: [] })
    assert.deepEqual(told.body, { roleId: ACCESS })
    assert.deepEqual([await f.standing("10"), await f.standing("11", [ADMIN])], ["none", "none"])
})

test("Turning verification on asks the bot to give its role to those who never have to verify", async (test) => {
    const f = await fixture(test)
    const turn = (verificationEnabled: boolean, messageId: string) =>
        f.http("/roles/manage", {
            messageId,
            createdAt: f.now(),
            actor: {
                originServerId: "1",
                userId: "10",
                roleIds: [],
                isOwner: true,
                isAdministrator: false,
                nativePermissionAuthorized: true,
            },
            operation: { type: "settings", patch: { verificationEnabled } },
        })
    assert.equal((await turn(false, "70")).status, 200)
    // Without the check there is nothing to show
    assert.deepEqual((await f.http("/roles/staff", { ownerId: "10", adminRoleIds: [ADMIN] })).body, { roleId: null })
    assert.deepEqual(await f.jobs(), [])
    assert.equal((await turn(true, "71")).status, 200)
    const jobs = await f.jobs()
    assert.deepEqual(
        jobs.map(({ kind, roleId }) => [kind, roleId]),
        [["staff", ACCESS]],
    )
    await f.http("/verification/desk/finish", { id: jobs[0].id })
    assert.deepEqual(await f.jobs(), [])
})

test("Someone who manages the server marks a member as verified, and the bot gives the role on that word", async (test) => {
    const f = await fixture(test)
    await assert.rejects(f.list(member), /Manage community/)
    await f.list()
    const [job] = await f.jobs()
    assert.deepEqual([job.kind, job.filter, job.offset, job.roleId, job.actorId], ["list", "waiting", 0, ACCESS, "10"])
    await f.http("/verification/desk/answer", {
        id: job.id,
        answer: { ok: true, members: [{ id: "20", name: "Mara", username: "mara", role: false }], next: 25 },
    })
    const listed = (await f.view()).list!
    assert.deepEqual([listed.state, listed.next, listed.members[0]!.standing], ["done", 25, "none"])

    await f.change("20", "grant")
    await assert.rejects(f.change("20", "grant"), /changing this member/)
    const [grant] = await f.jobs()
    const begun = await f.http("/verification/desk/begin", { id: grant.id, allowed: true, context: f.context("20") })
    assert.equal(begun.body.type, "grant")
    const { challengeId } = begun.body.request
    const claimed = await f.http("/verification/claim", {
        challengeId,
        context: f.context("20"),
        panelVerified: true,
    })
    assert.equal(claimed.body.claimed, true)
    const given = await f.evaluate(claimed.body.sourceId, "20", [], {
        type: "verify",
        name: "rules",
        revision: 2,
        messageId: "50",
        panelVerified: true,
        reactionPresent: true,
    })
    assert.deepEqual([given.body.status, given.body.grant.action, given.body.grant.roleId], ["reserved", "add", ACCESS])
    await f.http("/verification/desk/finish", { id: grant.id })
    const after = await f.view()
    assert.equal(after.list!.members[0]!.standing, "verified")
    assert.deepEqual([after.changes[0]!.memberId, after.changes[0]!.state], ["20", "done"])
    const [entry] = await f.t.run((ctx) => ctx.db.query("auditLogEntries").collect())
    assert.deepEqual([entry!.actorId, entry!.summary], ["10", "Marked member 20 as verified"])
    // Nothing of who is in the server stays
    f.advance(600001)
    await f.t.run((ctx) => cleanupVerificationDesk(ctx, f.now()))
    assert.deepEqual(await f.t.run((ctx) => ctx.db.query("dashboardVerifyJobs").collect()), [])
})

test("A revoke takes the acceptance and the role of that member only, and nobody else gets the right to do it", async (test) => {
    const f = await fixture(test)
    await f.t.run(async (ctx) => {
        const ownershipId = await ctx.db.insert("roleOwnership", {
            serverId: "1",
            userId: "20",
            joinedAt: f.joinedAt,
            roleId: ACCESS,
            generation: 1,
            owned: true,
            protected: false,
            status: "idle",
            updatedAt: 1,
        })
        await ctx.db.insert("roleReferences", {
            serverId: "1",
            consumerKey: "panel:rules:2",
            roleId: ACCESS,
            configuration: false,
            desired: true,
            ownershipId,
            createdAt: 1,
        })
        await ctx.db.insert("roleAcknowledgments", {
            serverId: "1",
            userId: "20",
            joinedAt: f.joinedAt,
            rulesRevision: 2,
            panelName: "rules",
            acknowledgedAt: 1,
            advancedVerified: true,
        })
    })
    assert.equal(await f.standing("20", [ACCESS]), "accepted")
    await f.change("20", "revoke")
    const [job] = await f.jobs(),
        take = (sourceId: string, userId: string) =>
            f.evaluate(
                sourceId,
                userId,
                [ACCESS],
                { type: "withdraw-member", consumerKey: "panel:rules:2", roleId: ACCESS, jobId: job.id },
                {
                    originServerId: "1",
                    userId: "10",
                    roleIds: [],
                    isOwner: false,
                    isAdministrator: false,
                    nativePermissionAuthorized: true,
                },
            )
    assert.equal((await take("revoke_early", "20")).status, 403, "the bot has not checked who asks yet")
    const begun = await f.http("/verification/desk/begin", {
        id: job.id,
        allowed: true,
        context: f.context("20", [ACCESS]),
    })
    assert.deepEqual(begun.body, {
        type: "revoke",
        roleId: ACCESS,
        consumerKeys: ["panel:rules:2"],
        message: { channelId: "30", messageId: "50", emoji: "✅" },
    })
    assert.equal(await f.standing("20", [ACCESS]), "earlier")
    assert.equal((await take("revoke_other", "21")).status, 403)
    const taken = await take("revoke_0", "20")
    assert.deepEqual([taken.body.grant.action, taken.body.grant.roleId], ["remove", ACCESS])
    await f.http("/verification/desk/finish", { id: job.id })
    assert.equal((await take("revoke_late", "20")).status, 403, "the right ends with the change")
})

test("A change stops with a reason when its person does not manage the server any more or the member is held back", async (test) => {
    const f = await fixture(test)
    const asks = async (memberId: string, allowed: boolean, context: object) => {
        await f.change(memberId, "grant")
        const [job] = await f.jobs()
        const begun = await f.http("/verification/desk/begin", { id: job.id, allowed, context })
        assert.equal(begun.body.type, "ended")
        return (await f.view()).changes.find((row) => row.memberId === memberId)!.error
    }
    assert.match((await asks("20", false, f.context("20")))!, /Manage community/)
    const timedOut = { ...f.context("21"), timeoutUntil: new Date(f.now() + 60000).toISOString() }
    assert.match((await asks("21", true, timedOut))!, /timeout/)
    assert.deepEqual(await f.t.run((ctx) => ctx.db.query("verificationLinks").collect()), [])
    // Someone who already has the role from staff needs nothing more
    await f.change("22", "grant")
    const [job] = await f.jobs()
    await f.http("/verification/desk/begin", { id: job.id, allowed: true, context: f.context("22", [ACCESS]) })
    assert.equal((await f.view()).changes.find((row) => row.memberId === "22")!.state, "done")
})
