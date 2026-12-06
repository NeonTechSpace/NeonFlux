import assert from "node:assert/strict"
import { api } from "../convex/_generated/api.js"
import type { DashboardConfigurationOperationMap } from "@neonflux/contracts/dashboard"
import { evaluateConfigurationMerge } from "../convex/configurationMerge.ts"
import { HELPDESK_DEFAULT_GREETING, HELPDESK_DEFAULT_NUDGE_HOURS } from "../convex/helpDeskDomain.ts"
import { LFG_DEFAULTS } from "../convex/lfgDomain.ts"
import { convexBackend } from "./convex-backend.ts"
import { botCall } from "./bot-service.ts"
import { scopedTest } from "./test-env.ts"

const modules = Object.fromEntries(
    [
        "dashboard",
        "dashboardConfiguration",
        "dashboardRoles",
        "dashboardMetadata",
        "dashboardMcp",
        "dashboardViews",
        "generalSettings",
        "analytics",
        "moderation",
        "publishing",
        "reminders",
        "alerts",
        "helpDesk",
        "lfg",
        "roles",
        "metadataLogs",
        "configurationReload",
        "leveling",
        "workSignal",
        "workDispatch",
        "botService",
        "_generated/api",
        "_generated/server",
    ].map((name) => [
        `../convex/${name}.${name.startsWith("_generated") ? "js" : "ts"}`,
        () => import(`../convex/${name}.${name.startsWith("_generated") ? "js" : "ts"}`),
    ]),
)

const baseNow = Date.parse("2026-01-01T00:00:00Z")
const secret = "synthetic-configuration-merge-test-secret"
let clock = baseNow
let msgSeq = 1000

const admin = {
    originServerId: "10",
    userId: "20",
    roleIds: [],
    isOwner: false,
    isAdministrator: true,
    nativePermissionAuthorized: true,
}

const test = scopedTest({
    env: {
        NEONFLUX_SERVER_ID: "10",
        FLUXER_CLIENT_ID: "30",
        NEONFLUX_BOT_API_SECRET: secret,
        NEONFLUX_SERVER_MODE: undefined,
    },
    setup: (t) => {
        clock = baseNow
        msgSeq = 1000
        t.mock.timers.enable({ apis: ["setTimeout"] })
        t.mock.method(Date, "now", () => clock)
        t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
            const url = String(input)
            if (url === "https://fluxer.com/.well-known/fluxer")
                return Response.json({ endpoints: { api_public: "https://fluxer.com/api" } })
            if (url.endsWith("/v1/oauth2/@me"))
                return Response.json({
                    application: { id: "30" },
                    scopes: ["identify", "guilds"],
                    user: { id: "20", username: "Manager", bot: false, system: false },
                })
            if (url.endsWith("/v1/users/@me/guilds?limit=100"))
                return Response.json([{ id: "10", name: "Synthetic server", owner_id: "99", permissions: "32" }])
            throw new Error(`Unexpected synthetic provider request: ${url}`)
        })
    },
})

async function admit(backend: ReturnType<typeof convexBackend>) {
    const admitted = await backend.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    return { sessionToken: admitted.sessionToken, serverId: "10" }
}

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const nextMsg = () => String(++msgSeq)

test("Bug 2: claim acquires a 45s lease and claimToken, skips leased jobs in ready, enforces claimToken in execute, and re-offers after lease expiry", async () => {
    const backend = convexBackend(modules)
    const session = await admit(backend)

    // Bot-routed moderation operation (defcon requires owner/admin check) stays queued for claim/execute
    const queued = await backend.action(api.dashboardConfiguration.queue, {
        ...session,
        family: "moderation",
        expectedConfigRevision: 0,
        requestId: uuid(1),
        operation: { type: "settings", patch: { defcon: 2 } },
    })
    assert.equal(queued.queued, true)
    assert.ok(queued.jobId)

    const readyBefore = (await (
        await botCall(backend, "/dashboard-configuration/ready", { serverId: "10" })
    ).json()) as {
        jobs: Array<{ id: string }>
    }
    assert.deepEqual(
        readyBefore.jobs.map((j) => j.id),
        [queued.jobId],
    )

    // First claim succeeds with claimToken
    const claim1Res = await botCall(backend, "/dashboard-configuration/claim", { serverId: "10", jobId: queued.jobId })
    assert.equal(claim1Res.status, 200)
    const claim1 = (await claim1Res.json()) as { job: { state: string }; claimToken?: string }
    assert.equal(claim1.job.state, "queued")
    assert.equal(typeof claim1.claimToken, "string")

    // Second concurrent claim gets no claimToken and ready skips the leased job
    const claim2 = (await (
        await botCall(backend, "/dashboard-configuration/claim", { serverId: "10", jobId: queued.jobId })
    ).json()) as { job: { state: string }; claimToken?: string }
    assert.equal(claim2.job.state, "queued")
    assert.equal(claim2.claimToken, undefined)

    const readyWhileLeased = (await (
        await botCall(backend, "/dashboard-configuration/ready", { serverId: "10" })
    ).json()) as { jobs: Array<{ id: string }> }
    assert.deepEqual(readyWhileLeased.jobs, [])

    // Execute with wrong claimToken is rejected with 409
    const badExec = await botCall(backend, "/dashboard-configuration/execute", {
        serverId: "10",
        originServerId: "10",
        jobId: queued.jobId,
        claimToken: "wrong-token",
        actorId: "20",
        actor: admin,
        managerAuthorized: true,
        observedAt: clock,
    })
    assert.equal(badExec.status, 409)

    // After the 45s lease expires (still within 60s grant), job becomes ready again and re-claims with a fresh token
    clock += 46_000
    const readyAfterLease = (await (
        await botCall(backend, "/dashboard-configuration/ready", { serverId: "10" })
    ).json()) as { jobs: Array<{ id: string }> }
    assert.deepEqual(
        readyAfterLease.jobs.map((j) => j.id),
        [queued.jobId],
    )

    const claim3 = (await (
        await botCall(backend, "/dashboard-configuration/claim", { serverId: "10", jobId: queued.jobId })
    ).json()) as { job: { state: string }; claimToken?: string }
    assert.ok(claim3.claimToken && claim3.claimToken !== claim1.claimToken)

    // Old token still rejected; new token applies cleanly
    const oldTokenExec = await botCall(backend, "/dashboard-configuration/execute", {
        serverId: "10",
        originServerId: "10",
        jobId: queued.jobId,
        claimToken: claim1.claimToken,
        actorId: "20",
        actor: admin,
        managerAuthorized: true,
        observedAt: clock,
    })
    assert.equal(oldTokenExec.status, 409)

    const okExec = await botCall(backend, "/dashboard-configuration/execute", {
        serverId: "10",
        originServerId: "10",
        jobId: queued.jobId,
        claimToken: claim3.claimToken,
        actorId: "20",
        actor: admin,
        managerAuthorized: true,
        observedAt: clock,
    })
    assert.equal(okExec.status, 200)
    const applied = (await okExec.json()) as { job: { state: string } }
    assert.equal(applied.job.state, "applied")
})

test("Bug 3: chat writes never fail from wall-clock skew and only overlapping active dashboard scopes block chat", async () => {
    const backend = convexBackend(modules)
    const session = await admit(backend)

    // Direct-commit a dashboard moderation setting at clock = baseNow
    const direct = await backend.action(api.dashboardConfiguration.queue, {
        ...session,
        family: "moderation",
        expectedConfigRevision: 0,
        requestId: uuid(2),
        operation: { type: "settings", patch: { appealsEnabled: true } },
    })
    assert.equal(direct.applied, true)
    assert.equal(direct.queued, false)

    // A chat write whose snowflake timestamp is 60 seconds earlier than Convex clock succeeds cleanly
    const chatEarlier = await botCall(backend, "/moderation/manage", {
        serverId: "10",
        messageId: nextMsg(),
        createdAt: clock - 60_000,
        actor: admin,
        operation: { type: "settings", patch: { watchlistEnabled: true } },
    })
    assert.equal(chatEarlier.status, 200)

    // Now queue a bot-routed moderation settings job (scope: ["settings"])
    const queuedSettings = await backend.action(api.dashboardConfiguration.queue, {
        ...session,
        family: "moderation",
        expectedConfigRevision: 2,
        requestId: uuid(3),
        operation: { type: "settings", patch: { logChannelId: "77" } },
    })
    assert.equal(queuedSettings.queued, true)

    // Chat write on overlapping scope ["settings"] is refused with 409
    const overlappingChat = await botCall(backend, "/moderation/manage", {
        serverId: "10",
        messageId: nextMsg(),
        createdAt: clock + 5_000,
        actor: admin,
        operation: { type: "settings", patch: { appealsEnabled: false } },
    })
    assert.equal(overlappingChat.status, 409)

    // Chat write on disjoint scope ["watchlist:400"] in the same family succeeds!
    const disjointChat = await botCall(backend, "/moderation/manage", {
        serverId: "10",
        messageId: nextMsg(),
        createdAt: clock + 5_000,
        actor: admin,
        operation: { type: "watchlist-add", userId: "400", reason: "Disjoint scope check" },
    })
    assert.equal(disjointChat.status, 200)

    // Nickname CAS rejects stale expectedRevision deterministically (no clock check)
    const nick1 = await botCall(backend, "/general/nickname", {
        serverId: "10",
        originServerId: "10",
        actorId: "20",
        managerAuthorized: true,
        createdAt: clock,
        nickname: "FirstNick",
        expectedRevision: 0,
    })
    assert.equal(nick1.status, 200)
    const nickStale = await botCall(backend, "/general/nickname", {
        serverId: "10",
        originServerId: "10",
        actorId: "20",
        managerAuthorized: true,
        createdAt: clock + 5_000,
        nickname: "SecondNick",
        expectedRevision: 0,
    })
    assert.equal(nickStale.status, 409)
})

test("Bug 4: direct general and analytics dashboard saves mark unified serverRuntimeReloads and fence ack by seq", async () => {
    const backend = convexBackend(modules)
    const session = await admit(backend)

    const saved = await backend.action(api.dashboard.save, {
        ...session,
        section: "general",
        expectedRevision: 0,
        prefix: "?",
        replyStyle: "embed",
    })
    assert.equal(saved.saved, true)

    const pending1 = (await (await botCall(backend, "/runtime-reload/pending", { serverId: "10" })).json()) as {
        families: string[]
        seq: number
    }
    assert.deepEqual(pending1.families, ["general"])
    assert.equal(pending1.seq, 1)

    // Concurrent analytics save bumps seq before bot acks seq 1
    const analyticsSaved = await backend.action(api.analytics.save, {
        ...session,
        expectedRevision: 0,
        enabled: true,
    })
    assert.equal(analyticsSaved.saved, true)

    const staleAck = (await (
        await botCall(backend, "/runtime-reload/ack", { serverId: "10", seq: pending1.seq })
    ).json()) as { cleared: boolean }
    assert.equal(staleAck.cleared, false)

    const pending2 = (await (await botCall(backend, "/runtime-reload/pending", { serverId: "10" })).json()) as {
        families: string[]
        seq: number
    }
    assert.deepEqual(pending2.families.sort(), ["analytics", "general"])
    assert.equal(pending2.seq, 2)

    const freshAck = (await (
        await botCall(backend, "/runtime-reload/ack", { serverId: "10", seq: pending2.seq })
    ).json()) as { cleared: boolean }
    assert.equal(freshAck.cleared, true)

    const afterAck = (await (await botCall(backend, "/runtime-reload/pending", { serverId: "10" })).json()) as {
        families: string[]
        seq: number
    }
    assert.deepEqual(afterAck.families, [])
})

test("Bug 8: roles withdraw-next skips spurious dashboardRevision bumps, dashboardRoles dedupes requestId, and scoped locks allow parallel disjoint work", async () => {
    const backend = convexBackend(modules)
    const session = await admit(backend)

    // Create a reaction panel, seed two active grants, and start withdrawing
    const created = await botCall(backend, "/roles/manage", {
        serverId: "10",
        messageId: nextMsg(),
        createdAt: clock,
        actor: admin,
        operation: {
            type: "panel-create",
            kind: "reaction",
            name: "colors",
            exclusive: false,
            mappings: [
                {
                    emoji: "🔴",
                    roleId: "300",
                    prerequisiteRoleIds: [],
                    exclusionRoleIds: [],
                },
            ],
            roles: [
                {
                    roleId: "300",
                    permissions: "0",
                    botCanManage: true,
                    actorCanManage: true,
                },
            ],
        },
    })
    assert.equal(created.status, 200)

    // Seed two active ownership rows so withdrawal has more than one step
    await backend.run(async (ctx) => {
        for (const userId of ["501", "502"]) {
            const ownershipId = await ctx.db.insert("roleOwnership", {
                serverId: "10",
                userId,
                joinedAt: "2025-01-01T00:00:00.000Z",
                roleId: "300",
                generation: 1,
                owned: true,
                protected: false,
                status: "idle",
                updatedAt: clock,
            })
            await ctx.db.insert("roleReferences", {
                serverId: "10",
                consumerKey: "panel:colors:1",
                roleId: "300",
                configuration: false,
                desired: true,
                ownershipId,
                userId,
                joinedAt: "2025-01-01T00:00:00.000Z",
                createdAt: clock,
            })
        }
    })

    const withdrawRes = await botCall(backend, "/roles/manage", {
        serverId: "10",
        messageId: nextMsg(),
        createdAt: clock,
        actor: admin,
        operation: { type: "withdraw", name: "colors", revision: 1, deletePanel: false },
    })
    assert.equal(withdrawRes.status, 200)
    const withdrawBody = (await withdrawRes.json()) as { withdrawal: { withdrawalId: string; step: number } }
    const revBeforeStep = (await backend.query(api.dashboardViews.roles, session)).roles.revision

    // Intermediate withdraw-departed for one member (still leaving 502) does NOT bump dashboardRevision
    const departed = await botCall(backend, "/roles/manage", {
        serverId: "10",
        messageId: nextMsg(),
        createdAt: clock,
        actor: admin,
        operation: {
            type: "withdraw-departed",
            originServerId: "10",
            withdrawalId: withdrawBody.withdrawal.withdrawalId,
            userId: "501",
            joinedAt: "2025-01-01T00:00:00.000Z",
            currentJoinedAt: null,
            observedAt: clock,
        },
    })
    assert.equal(departed.status, 200)
    assert.equal((await backend.query(api.dashboardViews.roles, session)).roles.revision, revBeforeStep)

    // dashboardRoles.queue dedupes identical requestId UUID and rejects mismatched operation with 409
    const roleReq1 = await backend.action(api.dashboardRoles.queue, {
        ...session,
        section: "autorole",
        requestId: uuid(10),
        expectedRevision: revBeforeStep,
        operation: { type: "settings", patch: { autoroleEnabled: true } },
    })
    assert.equal(roleReq1.queued, true)
    const roleReplay = await backend.action(api.dashboardRoles.queue, {
        ...session,
        section: "autorole",
        requestId: uuid(10),
        expectedRevision: revBeforeStep,
        operation: { type: "settings", patch: { autoroleEnabled: true } },
    })
    assert.equal(roleReplay.jobId, roleReq1.jobId)

    await assert.rejects(
        backend.action(api.dashboardRoles.queue, {
            ...session,
            section: "autorole",
            requestId: uuid(10),
            expectedRevision: revBeforeStep,
            operation: { type: "settings", patch: { autoroleEnabled: false } },
        }),
    )

    // Disjoint role scope (settings:verification) enqueues concurrently alongside settings:autorole!
    const roleDisjoint = await backend.action(api.dashboardRoles.queue, {
        ...session,
        section: "verification",
        requestId: uuid(11),
        expectedRevision: revBeforeStep,
        operation: { type: "settings", patch: { verificationEnabled: true } },
    })
    assert.equal(roleDisjoint.queued, true)
    assert.notEqual(roleDisjoint.jobId, roleReq1.jobId)

    // Overlapping role scope (settings:autorole again with new requestId) is blocked!
    await assert.rejects(
        backend.action(api.dashboardRoles.queue, {
            ...session,
            section: "autorole",
            requestId: uuid(12),
            expectedRevision: revBeforeStep,
            operation: { type: "settings", patch: { autoroleEnabled: false } },
        }),
    )

    // Disjoint metadata scopes (route:membership vs route:resources) enqueue concurrently without family lockout!
    const meta1 = await backend.action(api.dashboardMetadata.queue, {
        ...session,
        requestId: uuid(13),
        expectedConfigRevision: 0,
        operation: {
            type: "route",
            category: "membership",
            expectedRevision: 0,
            enabled: true,
            channelId: "60",
            ownerId: "20",
        },
    })
    assert.equal(meta1.queued, true)
    const meta2 = await backend.action(api.dashboardMetadata.queue, {
        ...session,
        requestId: uuid(14),
        expectedConfigRevision: 0,
        operation: {
            type: "route",
            category: "resources",
            expectedRevision: 0,
            enabled: true,
            channelId: "61",
            ownerId: "20",
        },
    })
    assert.equal(meta2.queued, true)
    assert.notEqual(meta2.jobId, meta1.jobId)

    // Overlapping metadata scope (route:membership again) is blocked!
    await assert.rejects(
        backend.action(api.dashboardMetadata.queue, {
            ...session,
            requestId: uuid(15),
            expectedConfigRevision: 0,
            operation: {
                type: "route",
                category: "membership",
                expectedRevision: 0,
                enabled: true,
                channelId: "62",
                ownerId: "20",
            },
        }),
    )
})

test("Phase 2: server-side expectedBase 3-way merge auto-merges disjoint fields and returns structured conflicts on collision", async () => {
    const backend = convexBackend(modules)
    const session = await admit(backend)

    // General: Tab B edits replyStyle (rev 0 -> 1); Tab A edits prefix against rev 0 with expectedBase { prefix: "!" }
    const tabB = await backend.action(api.dashboard.save, {
        ...session,
        section: "general",
        expectedRevision: 0,
        prefix: "!",
        replyStyle: "text",
        expectedBase: { replyStyle: "embed" },
    })
    assert.equal(tabB.saved, true)
    assert.equal(tabB.revision, 1)

    const tabA = await backend.action(api.dashboard.save, {
        ...session,
        section: "general",
        expectedRevision: 0,
        prefix: "?",
        replyStyle: "embed",
        expectedBase: { prefix: "!" },
    })
    assert.equal(tabA.saved, true)
    assert.equal(tabA.revision, 2)
    assert.equal(tabA.mergedFromRevision, 0)

    const generalView = await backend.query(api.dashboardViews.general, session)
    assert.equal(generalView.prefix, "?")
    assert.equal(generalView.replyStyle, "text")

    // True collision on prefix returns structured conflict detail
    const collision = await backend.action(api.dashboard.save, {
        ...session,
        section: "general",
        expectedRevision: 1,
        prefix: "$",
        replyStyle: "text",
        expectedBase: { prefix: "!" },
    })
    assert.equal(collision.saved, false)
    assert.equal(collision.conflict, true)
    assert.deepEqual(collision.conflicts, [
        {
            key: "prefix",
            currentValue: "?",
            meta: {
                actorId: "20",
                actorName: "Manager",
                at: clock,
                rev: 2,
                source: "dashboard",
            },
        },
    ])

    // Moderation pure-DB scalar 3-way merge via dashboardConfiguration.queue
    const mod1 = await backend.action(api.dashboardConfiguration.queue, {
        ...session,
        family: "moderation",
        expectedConfigRevision: 0,
        requestId: uuid(20),
        operation: { type: "settings", patch: { appealsEnabled: true } },
        expectedBase: { appealsEnabled: false },
    })
    assert.equal(mod1.applied, true)
    assert.equal(mod1.revision, 1)

    const mod2 = await backend.action(api.dashboardConfiguration.queue, {
        ...session,
        family: "moderation",
        expectedConfigRevision: 0,
        requestId: uuid(21),
        operation: { type: "settings", patch: { watchlistEnabled: true } },
        expectedBase: { watchlistEnabled: false },
    })
    assert.equal(mod2.applied, true)
    assert.equal(mod2.revision, 2)
    assert.equal(mod2.mergedFromRevision, 0)

    // Same-field collision on moderation appealsEnabled fails with conflict detail
    const modCollision = await backend.action(api.dashboardConfiguration.queue, {
        ...session,
        family: "moderation",
        expectedConfigRevision: 0,
        requestId: uuid(22),
        operation: { type: "settings", patch: { appealsEnabled: false } },
        expectedBase: { appealsEnabled: false },
    })
    assert.equal(modCollision.conflict, true)
    assert.equal(modCollision.applied, undefined)
    assert.deepEqual(modCollision.conflicts, [
        {
            key: "appealsEnabled",
            currentValue: true,
            meta: {
                actorId: "20",
                actorName: "Manager",
                at: clock,
                rev: 1,
                source: "dashboard",
            },
        },
    ])
})

test("Phase 2 security boundary: pure-DB OAuth ops direct-commit while admin/native ops and ALL MCP writes remain bot-routed", async () => {
    const backend = convexBackend(modules)
    const session = await admit(backend)

    // 1. Pure-DB live OAuth ops direct-commit immediately (reminders, metadata module)
    const rem = await backend.action(api.dashboardConfiguration.queue, {
        ...session,
        family: "reminders",
        expectedConfigRevision: 0,
        requestId: uuid(30),
        operation: { type: "settings", patch: { enabled: false } },
    })
    assert.equal(rem.applied, true)
    assert.equal(rem.queued, false)

    // UUID idempotency works on direct-commit rows too!
    const remReplay = await backend.action(api.dashboardConfiguration.queue, {
        ...session,
        family: "reminders",
        expectedConfigRevision: 0,
        requestId: uuid(30),
        operation: { type: "settings", patch: { enabled: false } },
    })
    assert.equal(remReplay.applied, true)
    assert.equal(remReplay.jobId, rem.jobId)

    const metaModule = await backend.action(api.dashboardMetadata.queue, {
        ...session,
        requestId: uuid(31),
        expectedConfigRevision: 0,
        operation: { type: "module", expectedRevision: 1, enabled: false },
    })
    assert.equal(metaModule.applied, true)
    assert.equal(metaModule.queued, false)

    // 2. Security-sensitive / native OAuth ops MUST stay bot-routed (queued: true)
    const botRoutedCases: Array<{ family: keyof DashboardConfigurationOperationMap; op: unknown; req: number }> = [
        { family: "moderation", op: { type: "settings", patch: { staffRoleIds: { moderation: ["90"] } } }, req: 32 },
        { family: "moderation", op: { type: "settings", patch: { logChannelId: "91" } }, req: 33 },
        { family: "moderation", op: { type: "settings", patch: { defcon: 2 } }, req: 34 },
        { family: "alerts", op: { type: "action", action: "kickBots", enabled: true }, req: 35 },
    ]
    for (const item of botRoutedCases) {
        const res = await backend.action(api.dashboardConfiguration.queue, {
            ...session,
            family: item.family,
            expectedConfigRevision: 0,
            requestId: uuid(item.req),
            operation: item.op as never,
        })
        assert.equal(res.queued, true, `${item.family} ${JSON.stringify(item.op)} must stay bot-routed`)
        assert.equal(res.applied, undefined)
        // Clear the job so subsequent moderation cases don't collide on scope
        await backend.run(async (ctx) => {
            if (res.jobId) {
                const id = ctx.db.normalizeId("dashboardConfigurationJobs", res.jobId)
                if (id) await ctx.db.patch(id, { state: "failed" })
            }
        })
    }

    // 3. ALL MCP writes MUST remain bot-routed even for pure-DB families like reminders
    const minted = await backend.action(api.dashboardMcp.create, {
        ...session,
        name: "CI Check",
        scope: "read-write",
        ttlDays: 7,
    })
    const mcpQueued = await backend.mutation(api.dashboardMcp.queueConfig, {
        bearerToken: minted.token,
        family: "reminders",
        requestId: uuid(40),
        expectedConfigRevision: 1,
        operation: { type: "settings", patch: { enabled: true } },
    })
    assert.equal(mcpQueued.queued, true)
    assert.ok(mcpQueued.jobId)

    // 4. DEFCON 1 blocks non-critical direct-commit pure-DB ops with 403
    await backend.run(async (ctx) => {
        const mod = await ctx.db
            .query("moderationSettings")
            .withIndex("by_server", (q) => q.eq("serverId", "10"))
            .unique()
        if (mod) await ctx.db.patch(mod._id, { config: { ...mod.config, defcon: 1 } })
    })
    await assert.rejects(
        backend.action(api.dashboardConfiguration.queue, {
            ...session,
            family: "reminders",
            expectedConfigRevision: 1,
            requestId: uuid(41),
            operation: { type: "settings", patch: { enabled: true } },
        }),
    )
})

test("Help desk 3-way merge uses publicHelpDesk defaults including autoArchive without false conflicts", async () => {
    const backend = convexBackend(modules)
    const session = await admit(backend)

    // Even before any helpDeskSettings row exists, defaults match publicHelpDesk(null)
    const emptyMerge = await backend.run((ctx) =>
        evaluateConfigurationMerge(
            ctx,
            "10",
            "helpdesk",
            { type: "settings", autoArchive: true, nudgeHours: 48, greeting: "Custom greeting" },
            {
                autoArchive: false,
                nudgeHours: HELPDESK_DEFAULT_NUDGE_HOURS,
                greeting: HELPDESK_DEFAULT_GREETING,
            },
        ),
    )
    assert.equal(emptyMerge.mergeable, true)

    // Tab B changes solvedTag (revision 0 -> 1)
    const tabB = await backend.action(api.dashboardConfiguration.queue, {
        ...session,
        family: "helpdesk",
        expectedConfigRevision: 0,
        requestId: uuid(50),
        operation: { type: "settings", solvedTag: "Resolved" },
        expectedBase: { solvedTag: "Solved" },
    })
    assert.equal(tabB.applied, true)
    assert.equal(tabB.revision, 1)

    // Tab A toggles autoArchive against stale revision 0 with default expectedBase { autoArchive: false } -> merges cleanly
    const tabA = await backend.action(api.dashboardConfiguration.queue, {
        ...session,
        family: "helpdesk",
        expectedConfigRevision: 0,
        requestId: uuid(51),
        operation: { type: "settings", autoArchive: true },
        expectedBase: { autoArchive: false },
    })
    assert.equal(tabA.applied, true)
    assert.equal(tabA.revision, 2)
    assert.equal(tabA.mergedFromRevision, 0)

    // Tab C edits nudgeHours against stale revision 0 using default nudgeHours (24) -> merges cleanly
    const tabC = await backend.action(api.dashboardConfiguration.queue, {
        ...session,
        family: "helpdesk",
        expectedConfigRevision: 0,
        requestId: uuid(52),
        operation: { type: "settings", nudgeHours: 48 },
        expectedBase: { nudgeHours: HELPDESK_DEFAULT_NUDGE_HOURS },
    })
    assert.equal(tabC.applied, true)
    assert.equal(tabC.revision, 3)
    assert.equal(tabC.mergedFromRevision, 0)

    // True collision on autoArchive still reports a structured conflict
    const collision = await backend.action(api.dashboardConfiguration.queue, {
        ...session,
        family: "helpdesk",
        expectedConfigRevision: 0,
        requestId: uuid(53),
        operation: { type: "settings", autoArchive: false },
        expectedBase: { autoArchive: false },
    })
    assert.equal(collision.conflict, true)
    assert.equal(collision.applied, undefined)
    assert.equal(collision.conflicts?.[0]?.key, "autoArchive")
    assert.equal(collision.conflicts?.[0]?.currentValue, true)
})

test("LFG 3-way merge includes memberGroups and serverGroups from readLfgSettings without false conflicts", async () => {
    const backend = convexBackend(modules)
    const session = await admit(backend)

    // Before any lfgSettings row exists, defaults match readLfgSettings including memberGroups and serverGroups
    const emptyMerge = await backend.run((ctx) =>
        evaluateConfigurationMerge(
            ctx,
            "10",
            "lfg",
            { type: "settings", patch: { memberGroups: 3, serverGroups: 30 } },
            { memberGroups: LFG_DEFAULTS.memberGroups, serverGroups: LFG_DEFAULTS.serverGroups },
        ),
    )
    assert.equal(emptyMerge.mergeable, true)

    // Tab B edits expiryMinutes (revision 0 -> 1)
    const tabB = await backend.action(api.dashboardConfiguration.queue, {
        ...session,
        family: "lfg",
        expectedConfigRevision: 0,
        requestId: uuid(60),
        operation: { type: "settings", patch: { expiryMinutes: 120 } },
        expectedBase: { expiryMinutes: LFG_DEFAULTS.expiryMinutes },
    })
    assert.equal(tabB.applied, true)
    assert.equal(tabB.revision, 1)

    // Tab A edits memberGroups against stale revision 0 with default expectedBase -> merges cleanly
    const tabA = await backend.action(api.dashboardConfiguration.queue, {
        ...session,
        family: "lfg",
        expectedConfigRevision: 0,
        requestId: uuid(61),
        operation: { type: "settings", patch: { memberGroups: 3 } },
        expectedBase: { memberGroups: LFG_DEFAULTS.memberGroups },
    })
    assert.equal(tabA.applied, true)
    assert.equal(tabA.revision, 2)
    assert.equal(tabA.mergedFromRevision, 0)

    // Tab C edits serverGroups against stale revision 0 with default expectedBase -> merges cleanly
    const tabC = await backend.action(api.dashboardConfiguration.queue, {
        ...session,
        family: "lfg",
        expectedConfigRevision: 0,
        requestId: uuid(62),
        operation: { type: "settings", patch: { serverGroups: 35 } },
        expectedBase: { serverGroups: LFG_DEFAULTS.serverGroups },
    })
    assert.equal(tabC.applied, true)
    assert.equal(tabC.revision, 3)
    assert.equal(tabC.mergedFromRevision, 0)

    // True collision on memberGroups still reports a structured conflict
    const collision = await backend.action(api.dashboardConfiguration.queue, {
        ...session,
        family: "lfg",
        expectedConfigRevision: 0,
        requestId: uuid(63),
        operation: { type: "settings", patch: { memberGroups: 4 } },
        expectedBase: { memberGroups: LFG_DEFAULTS.memberGroups },
    })
    assert.equal(collision.conflict, true)
    assert.equal(collision.applied, undefined)
    assert.equal(collision.conflicts?.[0]?.key, "memberGroups")
    assert.equal(collision.conflicts?.[0]?.currentValue, 3)
})
