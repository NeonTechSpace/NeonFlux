import assert from "node:assert/strict"
import { afterEach, beforeEach, mock, test } from "node:test"
import { api } from "../convex/_generated/api.js"
import {
    cleanupEditingPresence,
    MAX_TABS_PER_SESSION,
    PRESENCE_LIST_LIMIT,
    PRESENCE_TTL_MS,
} from "../convex/dashboardPresence.ts"
import { convexBackend } from "./convex-backend.ts"

const modules = Object.fromEntries(
    ["dashboard", "dashboardPresence", "retention", "workSignal", "_generated/api", "_generated/server"].map((name) => [
        `../convex/${name}.${name.startsWith("_generated") ? "js" : "ts"}`,
        () => import(`../convex/${name}.${name.startsWith("_generated") ? "js" : "ts"}`),
    ]),
)

const prior = { ...process.env }
const baseNow = Date.parse("2026-01-01T00:00:00Z")
let clock = baseNow

beforeEach(() => {
    clock = baseNow
    mock.timers.enable({ apis: ["setTimeout"] })
    mock.method(Date, "now", () => clock)
    process.env.NEONFLUX_SERVER_ID = "10"
    process.env.FLUXER_CLIENT_ID = "30"
    delete process.env.NEONFLUX_SERVER_MODE
    mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url === "https://fluxer.app/.well-known/fluxer")
            return Response.json({ endpoints: { api_public: "https://api.fluxer.app" } })
        if (url.endsWith("/v1/oauth2/@me"))
            return Response.json({
                application: { id: "30" },
                scopes: ["identify", "guilds"],
                user: { id: "20", username: "Alice", bot: false, system: false },
            })
        if (url.endsWith("/v1/users/@me/guilds?limit=100"))
            return Response.json([{ id: "10", name: "Synthetic server", owner_id: "99", permissions: "32" }])
        throw new Error(`Unexpected synthetic provider request: ${url}`)
    })
})

afterEach(() => {
    mock.restoreAll()
    mock.timers.reset()
    for (const key of ["NEONFLUX_SERVER_ID", "NEONFLUX_SERVER_MODE", "FLUXER_CLIENT_ID"])
        if (prior[key] === undefined) delete process.env[key]
        else process.env[key] = prior[key]
})

const tabUuid = (n: number) => `00000000-0000-4000-a000-${String(n).padStart(12, "0")}`

test("Phase 3 presence: heartbeat sets 60s TTL, list filters expiry, clear removes immediately, and logout scrubs session rows", async () => {
    const backend = convexBackend(modules)
    const admitted = await backend.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    const auth = { sessionToken: admitted.sessionToken, serverId: "10" }

    // Heartbeat tab 1 on general
    const beat = await backend.mutation(api.dashboardPresence.heartbeat, {
        ...auth,
        section: "general",
        tabId: tabUuid(1),
        dirty: true,
        scopeKey: "General",
    })
    assert.equal(beat.expiresAt, clock + PRESENCE_TTL_MS)

    const listed = await backend.query(api.dashboardPresence.list, { ...auth, section: "general" })
    assert.equal(listed.length, 1)
    assert.deepEqual(listed[0], {
        tabId: tabUuid(1),
        userId: "20",
        userName: "Alice",
        dirty: true,
        scopeKey: "General",
        updatedAt: clock,
        expiresAt: clock + PRESENCE_TTL_MS,
    })
    assert.equal("sessionId" in listed[0]!, false)

    // Unrelated section returns empty
    assert.deepEqual(await backend.query(api.dashboardPresence.list, { ...auth, section: "moderation" }), [])

    // Advancing past 60s TTL hides row in list and cleanupEditingPresence deletes it
    clock += PRESENCE_TTL_MS + 1
    assert.deepEqual(await backend.query(api.dashboardPresence.list, { ...auth, section: "general" }), [])
    const cleaned = await backend.run((ctx) => cleanupEditingPresence(ctx, clock))
    assert.equal(cleaned.more, false)
    assert.equal((await backend.run((ctx) => ctx.db.query("editingPresence").collect())).length, 0)

    // Clear removes specific tab immediately
    await backend.mutation(api.dashboardPresence.heartbeat, {
        ...auth,
        section: "general",
        tabId: tabUuid(2),
        dirty: false,
    })
    await backend.mutation(api.dashboardPresence.clear, { ...auth, tabId: tabUuid(2) })
    assert.deepEqual(await backend.query(api.dashboardPresence.list, { ...auth, section: "general" }), [])

    // Logout immediately deletes all active presence rows for the session
    await backend.mutation(api.dashboardPresence.heartbeat, {
        ...auth,
        section: "general",
        tabId: tabUuid(3),
        dirty: true,
    })
    await backend.mutation(api.dashboard.logout, { sessionToken: admitted.sessionToken })
    assert.equal((await backend.run((ctx) => ctx.db.query("editingPresence").collect())).length, 0)
})

test("Phase 3 presence: enforces 5-tab/session cap and bounds list queries to 20 rows", async () => {
    const backend = convexBackend(modules)
    const admitted = await backend.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    const auth = { sessionToken: admitted.sessionToken, serverId: "10" }

    // 7 distinct tabs under one session evicts the 2 oldest and retains 5
    for (let i = 1; i <= MAX_TABS_PER_SESSION + 2; i++) {
        clock += 100
        await backend.mutation(api.dashboardPresence.heartbeat, {
            ...auth,
            section: "moderation",
            tabId: tabUuid(i),
            dirty: false,
        })
    }
    const rows = await backend.run((ctx) => ctx.db.query("editingPresence").collect())
    assert.equal(rows.length, MAX_TABS_PER_SESSION)
    assert.equal(
        rows.some((r) => r.tabId === tabUuid(1) || r.tabId === tabUuid(2)),
        false,
    )

    // Seed 25 active presence rows across different editors to verify .take(20) bound
    const sessionRow = (await backend.run((ctx) => ctx.db.query("dashboardSessions").first()))!
    await backend.run(async (ctx) => {
        for (let i = 0; i < 25; i++) {
            await ctx.db.insert("editingPresence", {
                serverId: "10",
                section: "roles",
                sessionId: sessionRow._id,
                tabId: tabUuid(100 + i),
                userId: String(1000 + i),
                userName: `Editor${i}`,
                dirty: i % 2 === 0,
                updatedAt: clock + i,
                expiresAt: clock + PRESENCE_TTL_MS + i,
            })
        }
    })
    const bounded = await backend.query(api.dashboardPresence.list, { ...auth, section: "roles" })
    assert.equal(bounded.length, PRESENCE_LIST_LIMIT)
})
