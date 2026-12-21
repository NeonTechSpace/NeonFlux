import assert from "node:assert/strict"
import { api, internal } from "../convex/_generated/api.js"
import {
    CATALOG_FRESH_MS,
    CATALOG_INTERVAL_MS,
    CATALOG_JOB_MS,
    cleanupDashboardCatalogs,
} from "../convex/dashboardCatalog.ts"
import { tokenHash } from "../convex/dashboard.ts"
import { botCall } from "./bot-service.ts"
import { convexBackend } from "./convex-backend.ts"
import { fluxerDiscovery, fluxerGuild, fluxerOAuthMe, scopedTest, setTestEnv } from "./test-env.ts"

const modules = {
    "../convex/dashboard.ts": () => import("../convex/dashboard.ts"),
    "../convex/dashboardCatalog.ts": () => import("../convex/dashboardCatalog.ts"),
    "../convex/templates.ts": () => import("../convex/templates.ts"),
    "../convex/installations.ts": () => import("../convex/installations.ts"),
    "../convex/auditLog.ts": () => import("../convex/auditLog.ts"),
    "../convex/configurationReload.ts": () => import("../convex/configurationReload.ts"),
    "../convex/botService.ts": () => import("../convex/botService.ts"),
    "../convex/_generated/api.js": () => import("../convex/_generated/api.js"),
    "../convex/_generated/server.js": () => import("../convex/_generated/server.js"),
}

const SESSION = "a".repeat(64)
const SERVER_ID = "10"
const OWNER_ID = "20"

const test = scopedTest()

async function seedSession(t: ReturnType<typeof convexBackend>, serverId = SERVER_ID, userId = OWNER_ID) {
    const now = Date.now()
    const hash = await tokenHash(SESSION)
    await t.run(async (ctx) => {
        const sessionId = await ctx.db.insert("dashboardSessions", {
            tokenHash: hash,
            userId,
            userName: "Owner",
            servers: [{ id: serverId, name: "Guild" }],
            memberServers: [],
            expiresAt: now + 300000,
            lifetimeAt: now + 86400000,
        })
        await ctx.db.insert("dashboardSessionSecrets", {
            sessionId,
            accessToken: "synthetic-token",
        })
    })
}

test("Bot-supplied dashboard catalog queues once, reuses fresh snapshots, clears on access denial and cleans up", async () => {
    setTestEnv({
        NEONFLUX_SERVER_MODE: "single",
        NEONFLUX_SERVER_ID: SERVER_ID,
        NEONFLUX_BOT_API_SECRET: "synthetic-secret-value-at-least-32-chars",
    })
    const t = convexBackend(modules)
    await seedSession(t)

    assert.equal(await t.query(api.dashboardCatalog.view, { sessionToken: SESSION, serverId: SERVER_ID }), null)

    const queued = await t.mutation(api.dashboardCatalog.request, { sessionToken: SESSION, serverId: SERVER_ID })
    assert.equal(queued.status, "queued")

    // Second concurrent request is a no-op returning the same queued request
    const deduped = await t.mutation(api.dashboardCatalog.request, { sessionToken: SESSION, serverId: SERVER_ID })
    assert.equal(deduped.status, "queued")
    assert.equal(deduped.requestedAt, queued.requestedAt)

    const readyResponse = await botCall(t, "/dashboard-catalog/ready", { serverId: SERVER_ID })
    assert.equal(readyResponse.status, 200)
    assert.deepEqual(await readyResponse.json(), { jobs: [{ userId: OWNER_ID, requestedAt: queued.requestedAt }] })

    // Bot answers with forum (15) and media (16) channels and ManageThreads (1n << 34n) role permissions
    const manageThreads = String(1n << 34n)
    const answerResponse = await botCall(t, "/dashboard-catalog/answer", {
        originServerId: SERVER_ID,
        serverId: SERVER_ID,
        userId: OWNER_ID,
        requestedAt: queued.requestedAt,
        ok: true,
        snapshot: {
            serverId: SERVER_ID,
            serverName: "Guild",
            ownerId: OWNER_ID,
            channels: [
                { id: "100", name: "general", type: 0 },
                { id: "101", name: "help-forum", type: 15 },
                { id: "102", name: "showcase-media", type: 16 },
            ],
            roles: [
                {
                    id: "200",
                    name: "Thread Mod",
                    position: 3,
                    hoist: true,
                    hoistPosition: 1,
                    permissions: manageThreads,
                    managed: true,
                },
            ],
        },
    })
    assert.equal(answerResponse.status, 200)
    assert.deepEqual(await answerResponse.json(), { recorded: true })

    const snapshot = await t.query(internal.dashboardCatalog.readSnapshot, {
        serverId: SERVER_ID,
        userId: OWNER_ID,
        maxAgeMs: CATALOG_FRESH_MS,
    })
    assert.equal(snapshot?.roles[0]?.managed, true)

    // View returns forum/media channels and omits raw role permissions
    const view = await t.query(api.dashboardCatalog.view, { sessionToken: SESSION, serverId: SERVER_ID })
    assert.equal(view?.state, "done")
    assert.deepEqual(view?.catalog, {
        serverId: SERVER_ID,
        ownerId: OWNER_ID,
        channels: [
            { id: "100", name: "general", type: 0 },
            { id: "101", name: "help-forum", type: 15 },
            { id: "102", name: "showcase-media", type: 16 },
        ],
        roles: [{ id: "200", name: "Thread Mod", position: 3, hoist: true, hoistPosition: 1 }],
    })

    // Non-forced request within CATALOG_FRESH_MS reuses the existing snapshot without re-queuing
    const reused = await t.mutation(api.dashboardCatalog.request, { sessionToken: SESSION, serverId: SERVER_ID })
    assert.equal(reused.status, "fresh")
    const readyAfterReuse = await botCall(t, "/dashboard-catalog/ready", { serverId: SERVER_ID })
    assert.deepEqual(await readyAfterReuse.json(), { jobs: [] })

    // Age past cooldown, force refresh, and verify access failure clears stored channels
    await t.run(async (dbCtx) => {
        const row = await dbCtx.db.query("dashboardCatalogJobs").first()
        await dbCtx.db.patch(row!._id, {
            createdAt: Date.now() - CATALOG_INTERVAL_MS - 1000,
            checkedAt: Date.now() - CATALOG_FRESH_MS - 1000,
        })
    })
    const forced = await t.mutation(api.dashboardCatalog.request, {
        sessionToken: SESSION,
        serverId: SERVER_ID,
        force: true,
    })
    assert.equal(forced.status, "queued")
    const denyResponse = await botCall(t, "/dashboard-catalog/answer", {
        originServerId: SERVER_ID,
        serverId: SERVER_ID,
        userId: OWNER_ID,
        requestedAt: forced.requestedAt,
        ok: false,
        failure: "access",
    })
    assert.equal(denyResponse.status, 200)
    const deniedView = await t.query(api.dashboardCatalog.view, { sessionToken: SESSION, serverId: SERVER_ID })
    assert.equal(deniedView?.state, "failed")
    assert.equal(deniedView?.failure, "access")
    assert.equal(deniedView?.catalog, null)

    // Retention cleanup marks stuck expired queued jobs failed and deletes past-cleanup rows
    await t.run(async (dbCtx) => {
        const row = await dbCtx.db.query("dashboardCatalogJobs").first()
        const past = Date.now() - CATALOG_JOB_MS - 5000
        await dbCtx.db.patch(row!._id, {
            state: "queued",
            createdAt: past,
            expiresAt: past + CATALOG_JOB_MS,
            cleanupAt: Date.now() + 60000,
        })
        await cleanupDashboardCatalogs(dbCtx, Date.now())
        const afterExpire = await dbCtx.db.get(row!._id)
        assert.equal(afterExpire?.state, "failed")
        assert.equal(afterExpire?.failure, "unanswered")
        await dbCtx.db.patch(row!._id, { cleanupAt: Date.now() - 1 })
        await cleanupDashboardCatalogs(dbCtx, Date.now())
        assert.equal(await dbCtx.db.get(row!._id), null)
    })
})

test("Templates use the fresh bot catalog for forums and block managed roles in autorole previews", async () => {
    setTestEnv({
        NEONFLUX_SERVER_MODE: "single",
        NEONFLUX_SERVER_ID: SERVER_ID,
        FLUXER_CLIENT_ID: "30",
    })
    const t = convexBackend(modules)
    await seedSession(t)

    // Pre-populate a fresh bot catalog containing a forum channel (15) and ManageThreads (1n << 34n) role
    const now = Date.now()
    const manageThreads = String(1n << 34n)
    await t.run(async (dbCtx) => {
        await dbCtx.db.insert("helpDeskSettings", {
            serverId: SERVER_ID,
            forumIds: ["150"],
            greeting: null,
            solvedTag: "Solved",
            nudgeHours: null,
            guardChannelId: null,
            autoArchive: false,
            revision: 1,
            updatedAt: now,
            updatedBy: OWNER_ID,
        })
        await dbCtx.db.insert("dashboardCatalogJobs", {
            serverId: SERVER_ID,
            userId: OWNER_ID,
            state: "done",
            createdAt: now,
            expiresAt: now + CATALOG_JOB_MS,
            cleanupAt: now + 86400000,
            checkedAt: now,
            snapshot: {
                serverId: SERVER_ID,
                serverName: "Bot Guild Name",
                ownerId: OWNER_ID,
                channels: [
                    { id: "100", name: "general", type: 0 },
                    { id: "150", name: "help-forum", type: 15 },
                ],
                roles: [
                    {
                        id: SERVER_ID,
                        name: "@everyone",
                        position: 0,
                        hoist: false,
                        hoistPosition: null,
                        permissions: "0",
                    },
                    {
                        id: "200",
                        name: "Thread Helper",
                        position: 2,
                        hoist: false,
                        hoistPosition: null,
                        permissions: manageThreads,
                    },
                    {
                        id: "201",
                        name: "Integration",
                        position: 1,
                        hoist: false,
                        hoistPosition: null,
                        permissions: "0",
                        managed: true,
                    },
                    { id: "202", name: "Member", position: 1, hoist: false, hoistPosition: null, permissions: "0" },
                ],
            },
        })
    })

    // Provider fetch deliberately omits /v1/guilds/:id to prove templates used the bot catalog instead of user OAuth
    let guildFetchCount = 0
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url === "https://fluxer.com/.well-known/fluxer") {
            return new Response(JSON.stringify(fluxerDiscovery()), {
                status: 200,
            })
        }
        if (url === "https://fluxer.com/api/v1/oauth2/@me") {
            return new Response(
                JSON.stringify(
                    fluxerOAuthMe({ clientId: "30", user: { id: OWNER_ID, username: "owner", global_name: "Owner" } }),
                ),
                { status: 200 },
            )
        }
        if (url.startsWith("https://fluxer.com/api/v1/users/@me/guilds")) {
            return new Response(
                JSON.stringify([
                    fluxerGuild({ id: SERVER_ID, name: "Guild", owner_id: OWNER_ID, permissions: "8", icon: null }),
                ]),
                { status: 200 },
            )
        }
        if (url.includes(`/v1/guilds/${SERVER_ID}`)) {
            guildFetchCount += 1
            return new Response("should not be called", { status: 500 })
        }
        return new Response("not found", { status: 404 })
    }) as typeof fetch

    try {
        const exported = await t.action(api.templates.exportTemplate, {
            sessionToken: SESSION,
            serverId: SERVER_ID,
        })
        assert.equal(guildFetchCount, 0)
        assert.equal(exported.sourceServerName, "Bot Guild Name")
        assert.deepEqual(exported.channels, [{ id: "150", name: "help-forum", type: 15 }])

        const preview = await t.action(api.templates.preview, {
            sessionToken: SESSION,
            serverId: SERVER_ID,
            template: exported,
            mapping: { roles: {}, channels: { "150": "150" } },
        })
        assert.equal(guildFetchCount, 0)
        assert.equal(preview.canApply, true)
        assert.equal(preview.summary.blocked, 0)
        const autorolePreview = (target: string) =>
            t.action(api.templates.preview, {
                sessionToken: SESSION,
                serverId: SERVER_ID,
                template: {
                    ...exported,
                    channels: [],
                    roles: [{ id: "202", name: "Member", isEveryone: false }],
                    items: [
                        {
                            family: "roles",
                            sourceId: "roles",
                            value: {
                                panelsEnabled: false,
                                verificationEnabled: false,
                                autoroleEnabled: true,
                                humansOnly: true,
                                autoroleIds: ["202"],
                            },
                        },
                    ],
                },
                mapping: { roles: { "202": target }, channels: {} },
            })
        assert.equal((await autorolePreview("201")).summary.blocked, 1)
        assert.equal((await autorolePreview("202")).summary.blocked, 0)
        assert.equal(guildFetchCount, 0)
    } finally {
        globalThis.fetch = originalFetch
    }
})

test("Expired catalog reads do not hide live work before retention runs", async () => {
    setTestEnv({
        NEONFLUX_SERVER_MODE: "single",
        NEONFLUX_SERVER_ID: SERVER_ID,
        NEONFLUX_BOT_API_SECRET: "synthetic-secret-value-at-least-32-chars",
    })
    const t = convexBackend(modules)
    await seedSession(t)
    await t.run(async (ctx) => {
        const now = Date.now()
        for (let i = 0; i < 125; i++)
            await ctx.db.insert("dashboardCatalogJobs", {
                serverId: SERVER_ID,
                userId: String(100 + i),
                state: "queued",
                createdAt: now - CATALOG_JOB_MS,
                expiresAt: now,
                cleanupAt: now + 86400000,
            })
    })
    const queued = await t.mutation(api.dashboardCatalog.request, { sessionToken: SESSION, serverId: SERVER_ID })
    const dispatch = await (await botCall(t, "/service/work", { cursor: null, requestedAt: Date.now() })).json()
    assert.deepEqual(dispatch.dashboard, { [SERVER_ID]: ["catalog"] })
    assert.equal(dispatch.cursor, null)
    const ready = await botCall(t, "/dashboard-catalog/ready", { serverId: SERVER_ID })
    assert.deepEqual(await ready.json(), { jobs: [{ userId: OWNER_ID, requestedAt: queued.requestedAt }] })
})
