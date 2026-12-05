import assert from "node:assert/strict"
import { api } from "../convex/_generated/api.js"
import {
    MCP_ALLOWED_FAMILIES,
    MCP_BLOCKED_FAMILIES,
    MCP_MAX_TOKENS_PER_SERVER,
    MCP_TOKEN_PREFIX,
    mcpChannelAllowed,
} from "@neonflux/contracts/mcp"
import { cleanupMcpTokens } from "../convex/dashboardMcp.ts"
import { convexBackend } from "./convex-backend.ts"
import { botCall } from "./bot-service.ts"
import { scopedTest } from "./test-env.ts"

const modules = Object.fromEntries(
    [
        "dashboard",
        "dashboardMcp",
        "dashboardConfiguration",
        "dashboardRoles",
        "dashboardMetadata",
        "dashboardMessages",
        "generalSettings",
        "setupCheck",
        "auditLog",
        "leveling",
        "suggestions",
        "metadataLogs",
        "botService",
        "_generated/api",
        "_generated/server",
    ].map((name) => [
        `../convex/${name}.${name.startsWith("_generated") ? "js" : "ts"}`,
        () => import(`../convex/${name}.${name.startsWith("_generated") ? "js" : "ts"}`),
    ]),
)

let now = Date.parse("2026-02-01T00:00:00Z")
const secret = "synthetic-dashboard-mcp-test-secret"

const test = scopedTest({
    env: {
        NEONFLUX_SERVER_ID: "10",
        FLUXER_CLIENT_ID: "30",
        NEONFLUX_BOT_API_SECRET: secret,
        NEONFLUX_SERVER_MODE: undefined,
    },
    setup: (t) => {
        now = Date.parse("2026-02-01T00:00:00Z")
        t.mock.timers.enable({ apis: ["setTimeout"] })
        t.mock.method(Date, "now", () => now)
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
            throw new Error(`Unexpected provider request: ${url}`)
        })
    },
})

const manager = {
    originServerId: "10",
    userId: "20",
    roleIds: [],
    isOwner: false,
    isAdministrator: false,
    nativePermissionAuthorized: true,
}

async function setupSession() {
    const backend = convexBackend(modules)
    const session = await backend.action(api.dashboard.admit, { accessToken: "synthetic-fluxer-oauth-token" })
    return { backend, sessionToken: session.sessionToken }
}

test("mints hashed per-server MCP tokens, records audit logs, and enforces active cap", async () => {
    const { backend, sessionToken } = await setupSession()
    const created = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "Claude Desktop",
        scope: "read",
        ttlDays: 30,
    })
    assert.ok(created.token.startsWith(MCP_TOKEN_PREFIX))
    assert.equal(created.token.length, MCP_TOKEN_PREFIX.length + 64)
    assert.equal(created.record.name, "Claude Desktop")
    assert.equal(created.record.scope, "read")

    // Raw token is never stored in Convex
    const stored = await backend.run((ctx) => ctx.db.query("dashboardMcpTokens").collect())
    assert.equal(stored.length, 1)
    assert.notEqual(stored[0]!.tokenHash, created.token)
    assert.equal(stored[0]!.tokenHash.length, 64)

    const listed = await backend.query(api.dashboardMcp.list, { sessionToken, serverId: "10" })
    assert.equal(listed.tokens.length, 1)
    assert.equal(listed.tokens[0]!.id, created.record.id)

    const audit = await backend.query(api.auditLog.page, {
        sessionToken,
        serverId: "10",
        feature: "mcp",
        cursor: null,
    })
    assert.equal(audit.entries.length, 1)
    assert.match(audit.entries[0]!.summary, /Created read MCP token "Claude Desktop"/)

    // Active cap enforcement
    for (let index = 1; index < MCP_MAX_TOKENS_PER_SERVER; index++) {
        await backend.action(api.dashboardMcp.create, {
            sessionToken,
            serverId: "10",
            name: `Client ${index}`,
            scope: "read",
            ttlDays: 7,
        })
    }
    await assert.rejects(
        () =>
            backend.action(api.dashboardMcp.create, {
                sessionToken,
                serverId: "10",
                name: "Over cap",
                scope: "read",
                ttlDays: 7,
            }),
        /at most 10 active MCP tokens/,
    )
})

test("enforces read-only scope and blocks all security-sensitive families even for read-write tokens", async () => {
    const { backend, sessionToken } = await setupSession()
    const readOnly = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "Read Client",
        scope: "read",
        ttlDays: 30,
    })
    const readWrite = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "Write Client",
        scope: "read-write",
        ttlDays: 30,
    })

    const overview = await backend.query(api.dashboardMcp.readOverview, { bearerToken: readOnly.token })
    assert.equal(overview.serverId, "10")
    assert.equal(overview.scope, "read")

    await assert.rejects(
        () =>
            backend.mutation(api.dashboardMcp.updateGeneral, {
                bearerToken: readOnly.token,
                expectedRevision: 0,
                prefix: "?",
            }),
        /read-only/,
    )
    await assert.rejects(
        () =>
            backend.mutation(api.dashboardMcp.queueConfig, {
                bearerToken: readOnly.token,
                family: "leveling",
                requestId: "11111111-1111-4111-8111-111111111111",
                expectedConfigRevision: 0,
                operation: { type: "settings", expectedRevision: 1, patch: { rewardMode: "replace" } },
            }),
        /read-only/,
    )

    // Every blocked security family is rejected on both reads and writes
    for (const family of MCP_BLOCKED_FAMILIES) {
        await assert.rejects(
            () => backend.query(api.dashboardMcp.readConfig, { bearerToken: readWrite.token, family }),
            /blocked over MCP/,
        )
        await assert.rejects(
            () =>
                backend.mutation(api.dashboardMcp.queueConfig, {
                    bearerToken: readWrite.token,
                    family,
                    requestId: "22222222-2222-4222-8222-222222222222",
                    expectedConfigRevision: 0,
                    operation: { type: "off" },
                }),
            /blocked over MCP/,
        )
    }
})

test("executes MCP queued configuration jobs through liveGrant and invalidates immediately on revoke", async () => {
    const { backend, sessionToken } = await setupSession()
    const rw = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "T3 Code",
        scope: "read-write",
        ttlDays: 30,
    })

    // General settings update with optimistic revision check
    const updated = await backend.mutation(api.dashboardMcp.updateGeneral, {
        bearerToken: rw.token,
        expectedRevision: 0,
        prefix: "?",
        replyStyle: "text",
    })
    assert.equal(updated.saved, true)
    assert.equal(updated.revision, 1)

    // Queue a leveling config job via MCP and run it through bot claim + execute
    const queued = await backend.mutation(api.dashboardMcp.queueConfig, {
        bearerToken: rw.token,
        family: "leveling",
        requestId: "33333333-3333-4333-8333-333333333333",
        expectedConfigRevision: 0,
        operation: { type: "settings", expectedRevision: 1, patch: { rewardMode: "replace" } },
    })
    assert.equal(queued.queued, true)
    assert.ok(queued.jobId)

    const readyRes = await botCall(backend, "/dashboard-configuration/ready", { serverId: "10" })
    const ready = (await readyRes.json()) as { jobs: Array<{ id: string }> }
    assert.equal(readyRes.status, 200)
    assert.equal(ready.jobs.length, 1)
    assert.equal(ready.jobs[0]!.id, queued.jobId)

    const claimRes = await botCall(backend, "/dashboard-configuration/claim", {
        serverId: "10",
        jobId: queued.jobId,
    })
    const claimed = (await claimRes.json()) as { job: { state: string }; claimToken?: string }
    assert.equal(claimRes.status, 200)
    assert.equal(claimed.job.state, "queued")
    assert.equal(typeof claimed.claimToken, "string")

    const execRes = await botCall(backend, "/dashboard-configuration/execute", {
        serverId: "10",
        originServerId: "10",
        jobId: queued.jobId,
        claimToken: claimed.claimToken,
        actorId: "20",
        actor: manager,
        managerAuthorized: true,
        observedAt: now,
    })
    const executed = (await execRes.json()) as { job: { state: string } }
    assert.equal(execRes.status, 200, JSON.stringify(executed))
    assert.equal(executed.job.state, "applied")

    const jobView = await backend.query(api.dashboardMcp.readJob, { bearerToken: rw.token, jobId: queued.jobId })
    assert.equal(jobView?.state, "applied")

    // Audit log attributes the change to the creator + MCP token label
    const audit = await backend.query(api.dashboardMcp.readAuditLog, { bearerToken: rw.token, limit: 10 })
    assert.ok(audit.entries.some((entry) => entry.actorName === "Manager (MCP: T3 Code)"))

    // Queue a second job, then revoke the token before the bot claims it
    const queued2 = await backend.mutation(api.dashboardMcp.queueConfig, {
        bearerToken: rw.token,
        family: "leveling",
        requestId: "44444444-4444-4444-8444-444444444444",
        expectedConfigRevision: 1,
        operation: { type: "settings", expectedRevision: 2, patch: { rewardMode: "stack" } },
    })
    assert.equal(queued2.queued, true)

    const revoked = await backend.action(api.dashboardMcp.revoke, {
        sessionToken,
        serverId: "10",
        tokenId: rw.record.id,
    })
    assert.equal(revoked.revoked, true)

    // Revoked token cannot read or write, and its in-flight job fails on claim
    await assert.rejects(
        () => backend.query(api.dashboardMcp.readOverview, { bearerToken: rw.token }),
        /expired or revoked/,
    )
    const claimAfterRevokeRes = await botCall(backend, "/dashboard-configuration/claim", {
        serverId: "10",
        jobId: queued2.jobId,
    })
    const claimedAfterRevoke = (await claimAfterRevokeRes.json()) as { job: { state: string } }
    assert.equal(claimAfterRevokeRes.status, 200)
    assert.equal(claimedAfterRevoke.job.state, "failed")
})

test("retention pass removes expired MCP tokens after the 30-day grace window", async () => {
    const { backend, sessionToken } = await setupSession()
    await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "Short lived",
        scope: "read",
        ttlDays: 1,
    })
    const stillKept = await backend.run((ctx) => cleanupMcpTokens(ctx, now + 15 * 86400000))
    assert.equal(stillKept.more, false)
    assert.equal((await backend.run((ctx) => ctx.db.query("dashboardMcpTokens").collect())).length, 1)

    await backend.run((ctx) => cleanupMcpTokens(ctx, now + 35 * 86400000))
    assert.equal((await backend.run((ctx) => ctx.db.query("dashboardMcpTokens").collect())).length, 0)
})

test("enforces read-only message tokens, whitelist/blacklist filter rules, and bot-backed message read jobs", async () => {
    // Filter rules: empty allowlist or denylist allows everything; non-empty checks channel or parent ID
    assert.equal(mcpChannelAllowed("allowlist", [], ["100", "200"]), true)
    assert.equal(mcpChannelAllowed("denylist", [], ["100", "200"]), true)
    assert.equal(mcpChannelAllowed("allowlist", ["200"], ["100", "200"]), true)
    assert.equal(mcpChannelAllowed("allowlist", ["300"], ["100", "200"]), false)
    assert.equal(mcpChannelAllowed("denylist", ["200"], ["100", "200"]), false)
    assert.equal(mcpChannelAllowed("denylist", ["300"], ["100", "200"]), true)

    const { backend, sessionToken } = await setupSession()

    // Anti-injection wall: cannot combine readMessages with read-write
    await assert.rejects(
        () =>
            backend.action(api.dashboardMcp.create, {
                sessionToken,
                serverId: "10",
                name: "Unsafe Combo",
                scope: "read-write",
                ttlDays: 30,
                readMessages: true,
                channelFilterMode: "denylist",
                channelIds: ["500"],
            }),
        /must be read-only/,
    )

    // Plain read token without readMessages cannot request channel/message reads
    const plainRead = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "Config Reader",
        scope: "read",
        ttlDays: 30,
    })
    await assert.rejects(
        () => backend.mutation(api.dashboardMcp.requestChannelRead, { bearerToken: plainRead.token }),
        /does not allow reading channel messages/,
    )

    // Message-reading token with blacklist
    const msgToken = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "Chat Reader",
        scope: "read",
        ttlDays: 30,
        readMessages: true,
        channelFilterMode: "denylist",
        channelIds: ["500"],
    })
    assert.equal(msgToken.record.readMessages, true)
    assert.equal(msgToken.record.channelFilterMode, "denylist")
    assert.deepEqual(msgToken.record.channelIds, ["500"])

    const queued = await backend.mutation(api.dashboardMcp.requestMessageRead, {
        bearerToken: msgToken.token,
        channelId: "100",
        limit: 10,
    })
    const readyRes = await botCall(backend, "/dashboard-mcp/read-ready", { serverId: "10" })
    const ready = (await readyRes.json()) as {
        jobs: Array<{
            id: string
            filterMode: string
            channelIds: string[]
            work: { type: string; channelId?: string }
        }>
    }
    assert.equal(readyRes.status, 200)
    assert.equal(ready.jobs.length, 1)
    assert.equal(ready.jobs[0]!.id, queued.jobId)
    assert.equal(ready.jobs[0]!.filterMode, "denylist")
    assert.deepEqual(ready.jobs[0]!.channelIds, ["500"])

    const answerRes = await botCall(backend, "/dashboard-mcp/read-answer", {
        serverId: "10",
        jobId: queued.jobId,
        ok: true,
        result: {
            type: "messages",
            channelId: "100",
            channelName: "lounge",
            messages: [
                {
                    id: "900",
                    channelId: "100",
                    authorId: "77",
                    authorName: "Alex",
                    authorBot: false,
                    content: "Hello NeonSpace",
                    createdAt: "2026-02-01T00:00:00Z",
                    attachmentCount: 0,
                    embedCount: 0,
                },
            ],
            hasMore: false,
        },
    })
    assert.equal(answerRes.status, 200)

    const jobView = await backend.query(api.dashboardMcp.readReadJob, {
        bearerToken: msgToken.token,
        jobId: queued.jobId,
    })
    assert.equal(jobView?.state, "done")
    assert.equal(jobView?.result?.type, "messages")
})

test("MCP readAuditLog blocks sensitive families and private-data, filters them from unfiltered reads, and normalizes sources", async () => {
    const backend = convexBackend(modules)
    const { sessionToken } = await backend.action(api.dashboard.admit, {
        accessToken: "synthetic-mcp-provider-token",
    })
    const created = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "Audit Reader",
        scope: "read",
        ttlDays: 30,
    })
    await backend.run(async (ctx) => {
        const base = { serverId: "10", actorId: "20", createdAt: Date.now(), expiresAt: Date.now() + 86400000 }
        await ctx.db.insert("auditLogEntries", {
            ...base,
            kind: "setting",
            source: "website",
            feature: "leveling",
            setting: "settings",
            summary: "xpPerMessage: 15 → 20",
        })
        await ctx.db.insert("auditLogEntries", {
            ...base,
            kind: "setting",
            source: "command",
            feature: "moderation",
            setting: "watchlist-add 77",
            summary: "watchlist: added 1 entry (reason redacted)",
        })
        await ctx.db.insert("auditLogEntries", {
            ...base,
            kind: "private-data-viewed",
            source: "dashboard",
            feature: "private-data",
            setting: "Case 1",
            summary: "Member 77",
        })
        await ctx.db.insert("auditLogEntries", {
            ...base,
            kind: "private-data-viewed",
            source: "dashboard",
            feature: "private-data",
            setting: "Timeline unmask",
            summary: "Unmasked 3 moderation cases on timeline",
        })
        await ctx.db.insert("moderationCases", {
            serverId: "10",
            caseNo: 1,
            sourceId: "manual:1",
            action: "ban",
            origin: "manual",
            targetId: "77",
            actorId: "99",
            reason: "Private moderation text MCP must never read",
            outcome: "succeeded",
            logOutcome: "none",
            notificationOutcome: "none",
            erased: false,
            voided: false,
            blocksPublic: false,
            correctionCount: 0,
            createdAt: Date.now(),
            expiresAt: Number.MAX_SAFE_INTEGER,
        })
        await ctx.db.insert("auditLogEntries", {
            ...base,
            kind: "setting",
            source: "dashboard",
            feature: "antinuke",
            setting: "settings",
            summary: "enabled: off → on",
        })
    })
    for (const blocked of [...MCP_BLOCKED_FAMILIES, "private-data"]) {
        await assert.rejects(
            () => backend.query(api.dashboardMcp.readAuditLog, { bearerToken: created.token, feature: blocked }),
            /blocked over MCP/,
        )
    }
    const auditPage = await backend.query(api.dashboardMcp.readAuditLog, {
        bearerToken: created.token,
        limit: 20,
    })
    assert.deepEqual(
        auditPage.entries.map((e) => [e.feature, e.source, e.kind]),
        [
            ["leveling", "dashboard", "setting"],
            ["mcp", "dashboard", "setting"],
        ],
    )
    assert.ok(!JSON.stringify(auditPage).includes("Private moderation text"))
    assert.ok(!JSON.stringify(auditPage).includes("Timeline unmask"))
})

test("MCP queueConfig blocks temproles grants, leveling XP/resets, tickets panel-post and publishing edit, and readJob blocks private-action", async () => {
    const backend = convexBackend(modules)
    const { sessionToken } = await backend.action(api.dashboard.admit, {
        accessToken: "synthetic-mcp-provider-token",
    })
    const rw = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "RW Agent",
        scope: "read-write",
        ttlDays: 30,
    })
    const blockedCases: Array<[string, Record<string, unknown>]> = [
        ["temproles", { type: "add", userId: "55", roleId: "40", durationSeconds: 3600 }],
        ["temproles", { type: "set", userId: "55", roleId: "40", durationSeconds: 3600 }],
        ["temproles", { type: "remove", userId: "55", roleId: "40" }],
        ["leveling", { type: "adjust", userId: "55", xp: 100, reason: "MCP attempt" }],
        ["leveling", { type: "reset-member", userId: "55", confirm: "reset-member", reason: "MCP attempt" }],
        ["leveling", { type: "reset-server", confirm: "reset-server", reason: "MCP attempt" }],
        ["tickets", { type: "panel-post", categoryName: "support", channelId: "50" }],
        [
            "publishing",
            { type: "edit", kind: "draft", name: "news", expectedRevision: 1, postNo: 1, expectedGeneration: 1 },
        ],
    ]
    let idx = 1
    for (const [family, operation] of blockedCases) {
        const requestId = `00000000-0000-4000-8000-0000000003${String(idx++).padStart(2, "0")}`
        await assert.rejects(
            () =>
                backend.mutation(api.dashboardMcp.queueConfig, {
                    bearerToken: rw.token,
                    family,
                    requestId,
                    expectedConfigRevision: 0,
                    operation,
                }),
            /blocked over MCP/,
        )
    }
    // temproles role default operation stays allowed over MCP
    const allowedTempRole = await backend.mutation(api.dashboardMcp.queueConfig, {
        bearerToken: rw.token,
        family: "temproles",
        requestId: "00000000-0000-4000-8000-000000000399",
        expectedConfigRevision: 0,
        operation: { type: "role", roleId: "40", defaultSeconds: 3600, maxSeconds: null },
    })
    assert.equal(allowedTempRole.queued, true)

    // readJob refuses private-action jobs on dashboardConfigurationJobs
    const privateJobId = await backend.run(async (ctx) => {
        const session = await ctx.db.query("dashboardSessions").first()
        return ctx.db.insert("dashboardConfigurationJobs", {
            serverId: "10",
            family: "private-action",
            actorId: "20",
            sessionId: session!._id,
            requestId: "00000000-0000-4000-8000-000000000099",
            expectedConfigRevision: 0,
            operation: { type: "case-void", caseNo: 1 },
            state: "queued",
            createdAt: Date.now(),
            expiresAt: Date.now() + 60000,
            cleanupAt: Date.now() + 86400000,
        })
    })
    await assert.rejects(
        () => backend.query(api.dashboardMcp.readJob, { bearerToken: rw.token, jobId: privateJobId }),
        /blocked over MCP/,
    )
})

test("MCP readConfig and readJob isolate blocked leveling adjust and temproles add operations queued from the dashboard", async () => {
    const backend = convexBackend(modules)
    const { sessionToken } = await backend.action(api.dashboard.admit, {
        accessToken: "synthetic-mcp-provider-token",
    })
    const ro = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "Read Agent",
        scope: "read",
        ttlDays: 30,
    })
    // Queue blocked operations (leveling adjust with member ID + reason, temproles add) and allowed operations via dashboard
    const [adjustJob, tempAddJob, tempRoleJob] = await backend.run(async (ctx) => {
        const session = await ctx.db.query("dashboardSessions").first()
        const now = Date.now()
        const adjustId = await ctx.db.insert("dashboardConfigurationJobs", {
            serverId: "10",
            family: "leveling",
            actorId: "20",
            sessionId: session!._id,
            requestId: "00000000-0000-4000-8000-000000000501",
            expectedConfigRevision: 0,
            operation: { type: "adjust", userId: "777", xp: 500, reason: "Confidential bonus note" },
            state: "queued",
            createdAt: now,
            expiresAt: now + 60000,
            cleanupAt: now + 86400000,
        })
        const addId = await ctx.db.insert("dashboardConfigurationJobs", {
            serverId: "10",
            family: "temproles",
            actorId: "20",
            sessionId: session!._id,
            requestId: "00000000-0000-4000-8000-000000000502",
            expectedConfigRevision: 0,
            operation: { type: "add", userId: "888", roleId: "40", durationSeconds: 3600 },
            state: "queued",
            createdAt: now + 1,
            expiresAt: now + 60000,
            cleanupAt: now + 86400000,
        })
        const roleId = await ctx.db.insert("dashboardConfigurationJobs", {
            serverId: "10",
            family: "temproles",
            actorId: "20",
            sessionId: session!._id,
            requestId: "00000000-0000-4000-8000-000000000503",
            expectedConfigRevision: 0,
            operation: { type: "role", roleId: "40", defaultSeconds: 3600, maxSeconds: null },
            state: "queued",
            createdAt: now + 2,
            expiresAt: now + 60000,
            cleanupAt: now + 86400000,
        })
        return [adjustId, addId, roleId] as const
    })

    // readConfig omits blocked operations while keeping allowed ones
    const levelingCfg = await backend.query(api.dashboardMcp.readConfig, {
        bearerToken: ro.token,
        family: "leveling",
    })
    assert.ok("jobs" in levelingCfg)
    assert.equal(levelingCfg.jobs.length, 0)
    assert.ok(!JSON.stringify(levelingCfg).includes("Confidential bonus note"))

    const temprolesCfg = await backend.query(api.dashboardMcp.readConfig, {
        bearerToken: ro.token,
        family: "temproles",
    })
    assert.ok("jobs" in temprolesCfg)
    assert.deepEqual(
        temprolesCfg.jobs.map((j) => j.id),
        [tempRoleJob],
    )
    assert.ok(!JSON.stringify(temprolesCfg).includes("888"))

    // readJob rejects both blocked operations with 403 while permitting allowed temproles role job
    await assert.rejects(
        () => backend.query(api.dashboardMcp.readJob, { bearerToken: ro.token, jobId: adjustJob }),
        /blocked over MCP/,
    )
    await assert.rejects(
        () => backend.query(api.dashboardMcp.readJob, { bearerToken: ro.token, jobId: tempAddJob }),
        /blocked over MCP/,
    )
    const allowed = await backend.query(api.dashboardMcp.readJob, { bearerToken: ro.token, jobId: tempRoleJob })
    assert.equal(allowed?.id, tempRoleJob)
})

test("presets family is blocked over MCP for read, queue, audit and readJob", async () => {
    assert.ok(MCP_BLOCKED_FAMILIES.includes("presets"))
    assert.ok(!MCP_ALLOWED_FAMILIES.includes("presets" as never))

    const { backend, sessionToken } = await setupSession()
    const rw = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "Preset Guard",
        scope: "read-write",
        ttlDays: 30,
    })

    await assert.rejects(
        () => backend.query(api.dashboardMcp.readConfig, { bearerToken: rw.token, family: "presets" }),
        /blocked over MCP/,
    )
    await assert.rejects(
        () =>
            backend.mutation(api.dashboardMcp.queueConfig, {
                bearerToken: rw.token,
                family: "presets",
                requestId: "00000000-0000-4000-8000-000000000701",
                expectedConfigRevision: 0,
                operation: { type: "apply", name: "gaming", token: "a".repeat(32) },
            }),
        /blocked over MCP/,
    )
    await assert.rejects(
        () => backend.query(api.dashboardMcp.readAuditLog, { bearerToken: rw.token, feature: "presets" }),
        /blocked over MCP/,
    )

    const presetJobId = await backend.run(async (ctx) => {
        const session = await ctx.db.query("dashboardSessions").first()
        await ctx.db.insert("auditLogEntries", {
            serverId: "10",
            actorId: "20",
            kind: "setting",
            source: "dashboard",
            feature: "presets",
            setting: "apply",
            summary: "Applied security preset",
            createdAt: now,
            expiresAt: now + 86400000,
        })
        return ctx.db.insert("dashboardConfigurationJobs", {
            serverId: "10",
            family: "presets",
            actorId: "20",
            sessionId: session!._id,
            requestId: "00000000-0000-4000-8000-000000000702",
            expectedConfigRevision: 0,
            operation: { type: "apply", name: "gaming", token: "a".repeat(32) },
            state: "queued",
            createdAt: now,
            expiresAt: now + 60000,
            cleanupAt: now + 86400000,
        })
    })
    const audit = await backend.query(api.dashboardMcp.readAuditLog, { bearerToken: rw.token, limit: 20 })
    assert.ok(!audit.entries.some((entry) => entry.feature === "presets"))
    await assert.rejects(
        () => backend.query(api.dashboardMcp.readJob, { bearerToken: rw.token, jobId: presetJobId }),
        /blocked over MCP/,
    )
})

test("revoked MCP tokens clean up after 30 days from revokedAt, stay behind active tokens in list, and never bypass active mint cap", async () => {
    const { backend, sessionToken } = await setupSession()
    const activeA = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "Active A",
        scope: "read",
        ttlDays: 90,
    })
    now += 1000
    const activeB = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "Active B",
        scope: "read",
        ttlDays: 90,
    })
    now += 1000
    const revokedSoon = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "Revoked 90d",
        scope: "read",
        ttlDays: 90,
    })
    await backend.action(api.dashboardMcp.revoke, {
        sessionToken,
        serverId: "10",
        tokenId: revokedSoon.record.id,
    })

    // Revoked 90-day token is kept at +15d and removed at +31d from revokedAt while active tokens stay
    await backend.run((ctx) => cleanupMcpTokens(ctx, now + 15 * 86400000))
    assert.equal((await backend.run((ctx) => ctx.db.query("dashboardMcpTokens").collect())).length, 3)
    await backend.run((ctx) => cleanupMcpTokens(ctx, now + 31 * 86400000))
    const remaining = await backend.run((ctx) => ctx.db.query("dashboardMcpTokens").collect())
    assert.deepEqual(remaining.map((row) => row.name).sort(), ["Active A", "Active B"])

    // Seed 120 newer revoked and expired tokens so older active tokens would be buried past 30 and 100 rows
    await backend.run(async (ctx) => {
        for (let index = 0; index < 120; index++) {
            const revoked = index < 80
            await ctx.db.insert("dashboardMcpTokens", {
                serverId: "10",
                name: `History ${index}`,
                tokenHash: String(index).padStart(64, "0"),
                tokenPrefix: `${MCP_TOKEN_PREFIX}${String(index).padStart(8, "0")}`,
                scope: "read",
                createdByUserId: "20",
                createdByUserName: "Manager",
                createdAt: now + 1000 + index,
                expiresAt: revoked ? now + 90 * 86400000 : now - 1000,
                ...(revoked ? { revokedAt: now + 1000 + index } : {}),
            })
        }
    })

    // list always puts active tokens first, never hidden behind 30+ revoked rows
    const listed = await backend.query(api.dashboardMcp.list, { sessionToken, serverId: "10" })
    assert.equal(listed.tokens.length, 30)
    assert.deepEqual(
        listed.tokens.slice(0, 2).map((row) => row.id),
        [activeB.record.id, activeA.record.id],
    )

    // Minting 8 more active tokens reaches cap (2 + 8 = 10), and the 11th fails even with 120 inactive rows present
    for (let index = 2; index < MCP_MAX_TOKENS_PER_SERVER; index++) {
        await backend.action(api.dashboardMcp.create, {
            sessionToken,
            serverId: "10",
            name: `Active ${index}`,
            scope: "read",
            ttlDays: 30,
        })
    }
    await assert.rejects(
        () =>
            backend.action(api.dashboardMcp.create, {
                sessionToken,
                serverId: "10",
                name: "Over cap past history",
                scope: "read",
                ttlDays: 30,
            }),
        /at most 10 active MCP tokens/,
    )
})
