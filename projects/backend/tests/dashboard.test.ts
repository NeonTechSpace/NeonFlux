import { DashboardPublishingReserveResult } from "@neonflux/contracts/dashboard"
import { Schema } from "effect"
import { DashboardOverviewSection } from "@neonflux/contracts/setup"
import assert from "node:assert/strict"
import type { TestContext } from "node:test"
import { ConvexError } from "convex/values"
import { api, internal } from "../convex/_generated/api.js"
import type { Id } from "../convex/_generated/dataModel.js"
import { convexBackend } from "./convex-backend.ts"
import { botCall } from "./bot-service.ts"
import { insertDocument } from "./schema-documents.ts"
import { fluxerDiscovery, fluxerGuild, fluxerOAuthMe, scopedTest, setTestEnv } from "./test-env.ts"
import { defaultSettings } from "../convex/moderationDomain.ts"
import { metadataState } from "../convex/metadataLogsStore.ts"
import { defaultRolesSettings } from "../convex/rolesDomain.ts"
import { cleanupDashboardSessions } from "../convex/dashboard.ts"
import { clearFluxerApiCache } from "../convex/dashboardProvider.ts"
import { RETENTION_PASSES } from "../convex/retention.ts"

const modules = {
    "../convex/dashboard.ts": () => import("../convex/dashboard.ts"),
    "../convex/dashboardCatalog.ts": () => import("../convex/dashboardCatalog.ts"),
    "../convex/dashboardRoles.ts": () => import("../convex/dashboardRoles.ts"),
    "../convex/dashboardMessages.ts": () => import("../convex/dashboardMessages.ts"),
    "../convex/dashboardMetadata.ts": () => import("../convex/dashboardMetadata.ts"),
    "../convex/dashboardViews.ts": () => import("../convex/dashboardViews.ts"),
    "../convex/metadataLogs.ts": () => import("../convex/metadataLogs.ts"),
    "../convex/roles.ts": () => import("../convex/roles.ts"),
    "../convex/publishing.ts": () => import("../convex/publishing.ts"),
    "../convex/events.ts": () => import("../convex/events.ts"),
    "../convex/giveaways.ts": () => import("../convex/giveaways.ts"),
    "../convex/generalSettings.ts": () => import("../convex/generalSettings.ts"),
    "../convex/responses.ts": () => import("../convex/responses.ts"),
    "../convex/botService.ts": () => import("../convex/botService.ts"),
    "../convex/installations.ts": () => import("../convex/installations.ts"),
    "../convex/_generated/api.js": () => import("../convex/_generated/api.js"),
    "../convex/_generated/server.js": () => import("../convex/_generated/server.js"),
}
type FetchHandler = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
let permission = "32",
    userId = "20",
    clientId = "30"
const defaultFetch: FetchHandler = async (input, init) => {
    const url = String(input)
    if (url === "https://fluxer.com/.well-known/fluxer") return Response.json(fluxerDiscovery())
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer synthetic-provider-token")
    if (url.endsWith("/v1/oauth2/@me"))
        return Response.json(fluxerOAuthMe({ clientId, user: { id: userId, username: "Test member" } }))
    if (url.endsWith("/v1/guilds/10"))
        return Response.json({
            id: "10",
            owner_id: "99",
            channels: [{ id: "50", guild_id: "10", name: "general", type: 0 }],
            roles: [{ id: "40", name: "Member", position: 1, hoist: true, hoist_position: 7 }],
        })
    if (url.endsWith("/v1/users/@me/guilds?limit=100"))
        return Response.json([
            fluxerGuild({ id: "10", name: "Test server", icon: "a_icon1", owner_id: "99", permissions: permission }),
        ])
    throw new Error("Unexpected synthetic provider route")
}
let activeFetch: FetchHandler = defaultFetch
let currentTest: TestContext | undefined
const test = scopedTest({
    clearEnv: [
        "NEONFLUX_SERVER_ID",
        "NEONFLUX_SERVER_MODE",
        "NEONFLUX_BOT_API_SECRET",
        "FLUXER_CLIENT_ID",
        "NEONFLUX_SESSION_ENCRYPTION_KEY",
    ],
    env: {
        NEONFLUX_SERVER_ID: "10",
        FLUXER_CLIENT_ID: "30",
        NEONFLUX_BOT_API_SECRET: "synthetic-dashboard-test-secret-000000000",
    },
    setup: (t) => {
        currentTest = t
        activeFetch = defaultFetch
        clearFluxerApiCache()
        t.mock.timers.enable({ apis: ["setTimeout"] })
        permission = "32"
        userId = "20"
        clientId = "30"
        t.mock.method(globalThis, "fetch", (input: RequestInfo | URL, init?: RequestInit) => activeFetch(input, init))
    },
    teardown: () => {
        clearFluxerApiCache()
        currentTest = undefined
    },
})
const backend = () => convexBackend(modules)
const installation = (t: ReturnType<typeof backend>, operation: "join" | "leave", serverId: string) =>
    botCall(t, `/service/installations/${operation}`, { serverId })
const metadataRecipient = (ownerId = "99", channelId = "50") => ({
    originServerId: "10",
    observedAt: Date.now(),
    actor: {
        originServerId: "10",
        userId: ownerId,
        roleIds: [],
        isOwner: true,
        isAdministrator: false,
        nativePermissionAuthorized: true,
    },
    member: {
        originServerId: "10",
        userId: ownerId,
        joinedAt: "2020-01-01T00:00:00Z",
        roleIds: [],
        isBot: false,
        timeoutUntil: null,
        canView: true,
        canReadHistory: true,
    },
    botMember: {
        originServerId: "10",
        userId: "999",
        joinedAt: "2020-01-01T00:00:00Z",
        roleIds: [],
        isBot: true,
        timeoutUntil: null,
        canView: true,
        canReadHistory: true,
    },
    channelId,
    channelType: 0,
    botId: "999",
    botAuthorized: true,
    actorAuthorized: true,
    actorKind: "human",
    botKind: "bot",
})

test("Logging dashboard jobs share reactive configuration revisions and emit one safe settings snapshot", async () => {
    const t = backend(),
        admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }),
        args = { sessionToken: admitted.sessionToken, serverId: "10" }
    const initial = await t.query(api.dashboardMetadata.snapshot, args)
    assert.equal(initial.settings.configRevision, 0)
    assert.deepEqual(initial.settings.eventRoutes, [])
    assert.deepEqual(await t.run((ctx) => ctx.db.query("metadataLogSettings").collect()), [])
    const input = {
        ...args,
        requestId: "00000000-0000-4000-8000-000000000001",
        expectedConfigRevision: 0,
        operation: { type: "module", expectedRevision: 1, enabled: true },
    }
    const committed = await t.action(api.dashboardMetadata.queue, input)
    assert.equal(committed.applied, true)
    assert(committed.jobId)
    assert.equal((await t.action(api.dashboardMetadata.queue, input)).jobId, committed.jobId)
    await assert.rejects(
        t.action(api.dashboardMetadata.queue, { ...input, operation: { ...input.operation, enabled: false } }),
    )
    const recordsUnrouted = await t.run((ctx) => ctx.db.query("metadataLogRecords").collect())
    assert.equal(recordsUnrouted.length, 0)
    await t.run(async (ctx) => {
        const state = (await ctx.db.query("metadataLogSettings").first())!
        await ctx.db.patch(state._id, {
            routes: state.routes.map((route) =>
                route.category === "settings" ? { ...route, enabled: true, channelId: "60", ownerId: "20" } : route,
            ),
        })
    })
    const secondCommit = await t.action(api.dashboardMetadata.queue, {
        ...args,
        requestId: "00000000-0000-4000-8000-000000000011",
        expectedConfigRevision: 1,
        operation: { type: "webhook-posts", expectedRevision: 2, enabled: true },
    })
    assert.equal(secondCommit.applied, true)
    const records = await t.run((ctx) => ctx.db.query("metadataLogRecords").collect())
    assert.equal(records.length, 1)
    assert.equal(records[0]!.event.source.kind, "audit-entry")
    assert.deepEqual(records[0]!.event.actor, { kind: "configuration", userId: "20" })
    assert.equal(records[0]!.event.details?.feature, "logs")
    assert.equal(records[0]!.event.details?.source, "dashboard")
    assert.match(records[0]!.presentation!.embed.title, /Bot Config/)
    assert(!JSON.stringify(committed).includes("synthetic-provider-token"))
    assert.equal((await t.query(api.dashboardMetadata.snapshot, args)).settings.configRevision, 2)
    assert.deepEqual(
        await t.action(api.dashboardMetadata.queue, { ...input, requestId: "00000000-0000-4000-8000-000000000002" }),
        { queued: false, conflict: true, revision: 2 },
    )
    await assert.rejects(
        t.mutation(internal.metadataLogs.admit, { request: { serverId: "10", event: records[0]!.event } }),
    )
})

test("Manage community logging configuration keeps route-owner native authority separate and rejects browser evidence", async () => {
    const t = backend(),
        admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }),
        args = { sessionToken: admitted.sessionToken, serverId: "10" }
    const operation = {
        type: "route",
        category: "membership",
        expectedRevision: 1,
        enabled: true,
        channelId: "50",
        ownerId: "99",
    }
    const input = { ...args, requestId: "00000000-0000-4000-8000-000000000003", expectedConfigRevision: 0, operation }
    await assert.rejects(
        t.action(api.dashboardMetadata.queue, {
            ...input,
            operation: { ...operation, recipientOwner: metadataRecipient() },
        }),
    )
    const queued = await t.action(api.dashboardMetadata.queue, input),
        request = {
            serverId: "10",
            originServerId: "10",
            jobId: queued.jobId,
            actorId: "20",
            managerAuthorized: true,
            observedAt: Date.now(),
        }
    await assert.rejects(t.mutation(internal.dashboardMetadata.execute, { request }))
    const recipientOwner = metadataRecipient()
    for (const invalid of [
        { ...recipientOwner, actor: { ...recipientOwner.actor, isOwner: false } },
        { ...recipientOwner, botAuthorized: false },
        { ...recipientOwner, channelId: "51" },
        { ...recipientOwner, actor: { ...recipientOwner.actor, userId: "20" } },
    ])
        await assert.rejects(
            t.mutation(internal.dashboardMetadata.execute, { request: { ...request, recipientOwner: invalid } }),
        )
    const applied = await t.mutation(internal.dashboardMetadata.execute, { request: { ...request, recipientOwner } })
    assert.equal(applied.job.state, "applied")
    assert.equal(applied.settings!.routes.find((route) => route.category === "membership")!.ownerId, "99")
    assert.equal(applied.settings!.configRevision, 1)
    const disabled = await t.action(api.dashboardMetadata.queue, {
        ...args,
        requestId: "00000000-0000-4000-8000-000000000004",
        expectedConfigRevision: 1,
        operation: { type: "event-route", eventType: "member-add", expectedRevision: 1, enabled: false },
    })
    assert.equal(disabled.applied, true)
    assert.equal((await t.query(api.dashboardMetadata.snapshot, args)).settings.eventRoutes[0]!.enabled, false)
})

test("Logging jobs reject chat drift, revoked sessions, foreign scopes and stale native manager proof", async () => {
    const t = backend(),
        admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }),
        args = { sessionToken: admitted.sessionToken, serverId: "10" }
    const queued = await t.action(api.dashboardMetadata.queue, {
        ...args,
        requestId: "00000000-0000-4000-8000-000000000005",
        expectedConfigRevision: 0,
        operation: {
            type: "route",
            category: "membership",
            expectedRevision: 1,
            enabled: true,
            channelId: "50",
            ownerId: "99",
        },
    })
    assert.equal(queued.queued, true)
    const request = {
        serverId: "10",
        originServerId: "10",
        jobId: queued.jobId,
        actorId: "20",
        managerAuthorized: true,
        observedAt: Date.now(),
        recipientOwner: metadataRecipient(),
    }
    await assert.rejects(
        t.mutation(internal.dashboardMetadata.execute, { request: { ...request, observedAt: Date.now() - 60001 } }),
    )
    await t.mutation(internal.metadataLogs.manage, {
        request: {
            serverId: "10",
            messageId: "100",
            createdAt: Date.now(),
            context: metadataRecipient(),
            operation: { type: "module", expectedRevision: 1, enabled: false },
        },
    })
    assert.equal((await t.mutation(internal.dashboardMetadata.execute, { request })).job.state, "conflict")
    const next = await t.action(api.dashboardMetadata.queue, {
        ...args,
        requestId: "00000000-0000-4000-8000-000000000006",
        expectedConfigRevision: 1,
        operation: {
            type: "route",
            category: "membership",
            expectedRevision: 1,
            enabled: true,
            channelId: "50",
            ownerId: "99",
        },
    })
    assert.equal(next.queued, true)
    await t.mutation(api.dashboard.logout, { sessionToken: admitted.sessionToken })
    assert.equal(
        (await t.mutation(internal.dashboardMetadata.execute, { request: { ...request, jobId: next.jobId } })).job
            .state,
        "failed",
    )
    await assert.rejects(t.query(api.dashboardMetadata.snapshot, args))
    assert.equal((await t.run((ctx) => ctx.db.query("metadataLogSettings").collect()))[0]!.configRevision, 1)
})
test("Manage community admits scoped reactive reads without exposing provider credentials", async () => {
    const t = backend(),
        admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    assert.deepEqual(admitted.servers, [
        {
            id: "10",
            name: "Test server",
            icon: "https://fluxerusercontent.com/icons/10/a_icon1.webp?size=128&animated=false",
        },
    ])
    assert.equal(admitted.mode, "single")
    assert.equal(JSON.stringify(admitted).includes("synthetic-provider-token"), false)
    const state = await t.query(api.dashboardViews.general, { sessionToken: admitted.sessionToken, serverId: "10" })
    assert.deepEqual(state, { serverId: "10", prefix: "!", replyStyle: "embed", revision: 0 })
    await assert.rejects(t.query(api.dashboardViews.general, { sessionToken: admitted.sessionToken, serverId: "11" }))
    await assert.rejects(t.query(api.dashboardViews.general, { sessionToken: "a".repeat(64), serverId: "10" }))
    await t.mutation(api.dashboard.logout, { sessionToken: admitted.sessionToken })
    await assert.rejects(t.query(api.dashboardViews.general, { sessionToken: admitted.sessionToken, serverId: "10" }))
})
test("Rejects a foreign OAuth app and preserves ordinary member verification admission", async () => {
    const t = backend()
    clientId = "31"
    await assert.rejects(t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }))
    clientId = "30"
    permission = "0"
    const admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    assert.deepEqual(admitted.servers, [])
    await assert.rejects(t.query(api.dashboardViews.general, { sessionToken: admitted.sessionToken, serverId: "10" }))
})
test("Prefix chat changes are shared immediately and stale browser saves preserve newer state", async () => {
    const t = backend(),
        admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    const args = { sessionToken: admitted.sessionToken, serverId: "10" }
    const response = await botCall(t, "/general/manage", {
        serverId: "10",
        actorId: "20",
        managerAuthorized: true,
        prefix: "?",
        expectedRevision: 0,
    })
    assert.equal(response.status, 200)
    const generalAfterChat = await t.query(api.dashboardViews.general, args)
    assert.deepEqual(
        {
            serverId: generalAfterChat.serverId,
            prefix: generalAfterChat.prefix,
            replyStyle: generalAfterChat.replyStyle,
            revision: generalAfterChat.revision,
        },
        {
            serverId: "10",
            prefix: "?",
            replyStyle: "embed",
            revision: 1,
        },
    )
    assert.equal(generalAfterChat.fieldMeta?.prefix?.rev, 1)
    assert.equal(generalAfterChat.fieldMeta?.prefix?.source, "chat")
    assert.equal(generalAfterChat.fieldMeta?.prefix?.actorId, "20")
    assert.deepEqual(
        await t.action(api.dashboard.save, { ...args, section: "general", expectedRevision: 0, prefix: "$" }),
        { saved: false, conflict: true, revision: 1 },
    )
    const generalAfterConflict = await t.query(api.dashboardViews.general, args)
    assert.deepEqual(
        {
            serverId: generalAfterConflict.serverId,
            prefix: generalAfterConflict.prefix,
            replyStyle: generalAfterConflict.replyStyle,
            revision: generalAfterConflict.revision,
        },
        {
            serverId: "10",
            prefix: "?",
            replyStyle: "embed",
            revision: 1,
        },
    )
    assert.deepEqual(
        await t.action(api.dashboard.save, { ...args, section: "general", expectedRevision: 1, prefix: "$" }),
        { saved: true, revision: 2 },
    )
    permission = "0"
    await assert.rejects(
        t.action(api.dashboard.save, { ...args, section: "general", expectedRevision: 2, prefix: "!" }),
    )
    await assert.rejects(t.query(api.dashboardViews.general, args))
})
const DAY = 86_400_000
const status = (code: number) => (error: unknown) =>
    error instanceof ConvexError && (error.data as { status?: number }).status === code
const sessionRows = (t: ReturnType<typeof backend>) => t.run((ctx) => ctx.db.query("dashboardSessions").collect())
// One pass of the retention chain's session cleanup
const cleanup = (t: ReturnType<typeof backend>) => t.run((ctx) => cleanupDashboardSessions(ctx, Date.now()))
// The clock the backend reads, which a test moves forward
function sessionClock() {
    const clock = { now: 1_800_000_000_000 }
    currentTest!.mock.method(Date, "now", () => clock.now)
    return Object.assign(clock, { start: clock.now })
}
test("Signing out everywhere ends every sign-in of the person and of nobody else", async () => {
    const t = backend(),
        signIn = () => t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    const [here] = [await signIn(), await signIn()]
    userId = "21"
    await signIn()
    await t.mutation(api.dashboard.logout, { sessionToken: here.sessionToken, everywhere: true })
    assert.deepEqual(
        (await sessionRows(t)).map((row) => row.userId),
        ["21"],
    )
    assert.equal((await t.run((ctx) => ctx.db.query("dashboardSessionSecrets").collect())).length, 1)
    // A sign-in that already ended cannot end others
    userId = "20"
    await signIn()
    await t.mutation(api.dashboard.logout, { sessionToken: here.sessionToken, everywhere: true })
    assert.equal((await sessionRows(t)).length, 2)
})
test("A tab that returns after its read access ran out regains it with a Fluxer check", async () => {
    const clock = sessionClock(),
        t = backend(),
        admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }),
        args = { sessionToken: admitted.sessionToken, serverId: "10" }
    // Cleanup keeps a session whose read access ran out until its idle end
    clock.now = admitted.expiresAt
    await assert.rejects(t.query(api.dashboardViews.general, args), status(401))
    clock.now += 2 * DAY
    assert.deepEqual(await cleanup(t), { more: false })
    assert.equal((await sessionRows(t)).length, 1)
    const renewed = await t.action(api.dashboard.refresh, { sessionToken: admitted.sessionToken })
    assert.equal(renewed.expiresAt, clock.now + 300_000)
    assert.equal((await sessionRows(t))[0]!.idleAt, clock.now + 30 * DAY)
    assert.equal((await t.query(api.dashboardViews.general, args)).prefix, "!")
    // A save checks Fluxer first, so it renews read access too
    clock.now += DAY
    assert.deepEqual(
        await t.action(api.dashboard.save, { ...args, section: "general", expectedRevision: 0, prefix: "?" }),
        { saved: true, revision: 1 },
    )
    assert.equal((await sessionRows(t))[0]!.expiresAt, clock.now + 300_000)
})
test("A session ends after 30 days without use", async () => {
    const clock = sessionClock(),
        t = backend(),
        used = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }),
        unused = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    clock.now = clock.start + 30 * DAY - 1
    await t.action(api.dashboard.refresh, { sessionToken: unused.sessionToken })
    await t.action(api.dashboard.refresh, { sessionToken: used.sessionToken })
    clock.now += 30 * DAY - 1
    await t.action(api.dashboard.refresh, { sessionToken: used.sessionToken })
    clock.now += 2
    await assert.rejects(t.action(api.dashboard.refresh, { sessionToken: unused.sessionToken }), status(401))
    await assert.rejects(
        t.action(api.dashboard.save, {
            sessionToken: unused.sessionToken,
            serverId: "10",
            section: "general",
            expectedRevision: 0,
            prefix: "?",
        }),
        status(401),
    )
    // The retention chain deletes the idle session and keeps the used one
    assert.ok(RETENTION_PASSES.some(([, pass]) => pass === cleanupDashboardSessions))
    await cleanup(t)
    const rows = await sessionRows(t)
    assert.equal(rows.length, 1)
    await t.action(api.dashboard.refresh, { sessionToken: used.sessionToken })
})
test("Daily use keeps a session for 90 days from sign-in and no longer", async () => {
    const clock = sessionClock(),
        t = backend(),
        admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    for (let day = 1; day < 90; day++) {
        clock.now = clock.start + day * DAY
        await t.action(api.dashboard.refresh, { sessionToken: admitted.sessionToken })
    }
    const [row] = await sessionRows(t)
    assert.equal(row!.idleAt, clock.start + 90 * DAY)
    assert.equal(row!.lifetimeAt, clock.start + 90 * DAY)
    clock.now = clock.start + 90 * DAY
    await assert.rejects(t.action(api.dashboard.refresh, { sessionToken: admitted.sessionToken }), status(401))
    await cleanup(t)
    assert.deepEqual(await sessionRows(t), [])
})
test("A sixth sign-in signs out the least recently used session instead of refusing", async (tc) => {
    let now = 1_800_000_000_000
    tc.mock.method(Date, "now", () => now)
    const t = backend(),
        sessions = []
    for (let index = 0; index < 5; index++) {
        sessions.push(await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }))
        now += 1_000
    }
    // The first session is used again, so the second is now the least recently used
    now += 100_000
    await t.action(api.dashboard.refresh, { sessionToken: sessions[0]!.sessionToken })
    const sixth = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    assert.equal((await sessionRows(t)).length, 5)
    await assert.rejects(
        t.query(api.dashboardViews.general, { sessionToken: sessions[1]!.sessionToken, serverId: "10" }),
        status(401),
    )
    for (const session of [sessions[0]!, ...sessions.slice(2), sixth])
        assert.equal(
            (await t.query(api.dashboardViews.general, { sessionToken: session.sessionToken, serverId: "10" })).prefix,
            "!",
        )
})
test("Rotation stores a refreshed access token of the same user and refuses another user's", async () => {
    const owners: Record<string, string> = {
        "synthetic-provider-token": "20",
        "synthetic-rotated-token": "20",
        "synthetic-foreign-token": "21",
    }
    activeFetch = async (input, init) => {
        const url = String(input)
        if (url === "https://fluxer.com/.well-known/fluxer") return Response.json(fluxerDiscovery())
        const user = owners[new Headers(init?.headers).get("Authorization")!.replace("Bearer ", "")]
        if (!user) return new Response(null, { status: 401 })
        if (url.endsWith("/v1/oauth2/@me"))
            return Response.json(fluxerOAuthMe({ clientId, user: { id: user, username: "Test member" } }))
        if (url.endsWith("/v1/users/@me/guilds?limit=100"))
            return Response.json([
                fluxerGuild({ id: "10", name: "Test server", icon: null, owner_id: "99", permissions: "32" }),
            ])
        throw new Error("Unexpected synthetic provider route")
    }
    const t = backend(),
        admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }),
        token = () => t.run(async (ctx) => (await ctx.db.query("dashboardSessionSecrets").first())?.accessToken),
        initialCipher = await token()
    assert.ok(initialCipher?.startsWith("aes-gcm:v1:"))
    assert.equal((await sessionRows(t))[0]!.accessToken, undefined)
    await assert.rejects(
        t.action(api.dashboard.rotate, { sessionToken: admitted.sessionToken, accessToken: "synthetic-foreign-token" }),
        status(403),
    )
    await assert.rejects(
        t.action(api.dashboard.rotate, { sessionToken: admitted.sessionToken, accessToken: "synthetic-unknown-token" }),
        status(401),
    )
    assert.equal(await token(), initialCipher)
    assert.equal(
        await t.action(api.dashboard.rotate, {
            sessionToken: admitted.sessionToken,
            accessToken: "synthetic-rotated-token",
        }),
        null,
    )
    const rotatedCipher = await token()
    assert.ok(rotatedCipher?.startsWith("aes-gcm:v1:"))
    assert.notEqual(rotatedCipher, initialCipher)
    // The old token no longer works, and the session goes on with the new one
    delete owners["synthetic-provider-token"]
    assert.deepEqual((await t.action(api.dashboard.refresh, { sessionToken: admitted.sessionToken })).user, {
        id: "20",
        name: "Test member",
        avatar: "https://fluxerstatic.com/avatars/2.png",
    })
    await t.mutation(api.dashboard.logout, { sessionToken: admitted.sessionToken })
    await assert.rejects(
        t.action(api.dashboard.rotate, { sessionToken: admitted.sessionToken, accessToken: "synthetic-rotated-token" }),
        status(401),
    )
})

test("Dashboard reservations use queued native role safety, fresh manager grants and configuration revisions", async () => {
    const t = backend(),
        admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    const args = {
        sessionToken: admitted.sessionToken,
        serverId: "10",
        section: "autorole" as const,
        expectedRevision: 0,
        operation: {
            type: "settings",
            patch: { reservations: [{ userId: "123", roleIds: ["40"] }], autoroleEnabled: true },
        },
    }
    const queued = await t.action(api.dashboardRoles.queue, args)
    assert.equal(queued.queued, true)
    const request = {
        serverId: "10",
        originServerId: "10",
        jobId: queued.jobId,
        actorId: "20",
        managerAuthorized: true,
        observedAt: Date.now(),
        roles: [{ originServerId: "10", roleId: "40", permissions: "0", botCanManage: true, actorCanManage: true }],
    }
    await assert.rejects(
        t.mutation(internal.dashboardRoles.execute, {
            request: { ...request, roles: request.roles.map((role) => ({ ...role, actorCanManage: false })) },
        }),
    )
    const result = await t.mutation(internal.dashboardRoles.execute, { request })
    assert.equal(result.job.state, "applied")
    const current = await t.query(api.dashboardViews.roles, { sessionToken: admitted.sessionToken, serverId: "10" })
    assert.deepEqual(current.roles.settings.reservations, args.operation.patch.reservations)
    assert.equal(current.roles.revision, 1)
    assert.deepEqual(await t.action(api.dashboardRoles.queue, args), { queued: false, conflict: true, revision: 1 })
    const revoke = await t.action(api.dashboardRoles.queue, {
        ...args,
        expectedRevision: 1,
        operation: { type: "settings", patch: { reservations: [] } },
    })
    const failed = await t.mutation(internal.dashboardRoles.execute, {
        request: { ...request, jobId: revoke.jobId, managerAuthorized: false },
    })
    assert.equal(failed.job.state, "failed")
    assert.deepEqual(
        (await t.query(api.dashboardViews.roles, { sessionToken: admitted.sessionToken, serverId: "10" })).roles
            .settings.reservations,
        args.operation.patch.reservations,
    )
})
test("Dashboard role changes take no daily cap, and one change at a time stays pending", async () => {
    const t = backend(),
        admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    // Two hundred finished changes of the day, which once refused the next
    await t.run(async (ctx) => {
        const session = (await ctx.db.query("dashboardSessions").first())!
        for (let index = 0; index < 200; index++)
            await ctx.db.insert("dashboardRoleJobs", {
                serverId: "10",
                actorId: "20",
                sessionId: session._id,
                section: "autorole",
                expectedRevision: 0,
                operation: { type: "settings", patch: { autoroleEnabled: false } },
                state: "applied",
                createdAt: Date.now() - 1000,
                expiresAt: Date.now() - 1000,
                cleanupAt: Date.now() + 86400000,
            })
    })
    const args = {
        sessionToken: admitted.sessionToken,
        serverId: "10",
        section: "autorole" as const,
        expectedRevision: 0,
        operation: { type: "settings", patch: { autoroleEnabled: true } },
    }
    assert.equal((await t.action(api.dashboardRoles.queue, args)).queued, true)
    await assert.rejects(t.action(api.dashboardRoles.queue, args), status(409))
})
test("A dashboard manager configures and publishes through one exact native publishing claim", async () => {
    const t = backend(),
        admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }),
        args = { sessionToken: admitted.sessionToken, serverId: "10" }
    const queued = await t.action(api.dashboardRoles.queue, {
        ...args,
        section: "verification",
        expectedRevision: 0,
        operation: {
            type: "panel-create",
            name: "rules",
            kind: "verification",
            exclusive: false,
            mappings: [{ emoji: "✅", roleId: "40", prerequisiteRoleIds: [], exclusionRoleIds: [] }],
        },
        publication: {
            channelId: "50",
            content: {
                content: "Read and accept the rules",
                embed: { title: "Rules", fields: [{ name: "Accept", value: "Use the reaction" }] },
            },
        },
    })
    assert.equal(queued.queued, true)
    const post = async (route: string, body: object) => {
        const response = await botCall(t, route, { serverId: "10", ...body })
        assert.equal(response.status, 200, JSON.stringify(await response.clone().json()))
        return response.json()
    }
    const executed = await post("/dashboard-roles/execute", {
        originServerId: "10",
        jobId: queued.jobId,
        actorId: "20",
        managerAuthorized: true,
        observedAt: Date.now(),
        roles: [{ originServerId: "10", roleId: "40", permissions: "0", botCanManage: true, actorCanManage: true }],
    })
    assert.equal(executed.job.state, "configured")
    const context = {
        originServerId: "10",
        jobId: queued.jobId!,
        actorId: "20",
        managerAuthorized: true,
        observedAt: Date.now(),
        botId: "60",
        channelId: "50",
    }
    const reserved = await post("/dashboard-roles/reserve", context),
        grant = reserved.grant
    assert.equal(grant.source.type, "dashboard-role")
    assert.equal(grant.provenance.panelName, "rules")
    assert.equal((await post("/dashboard-roles/reserve", context)).grant, null)
    const binding = {
        serverId: "10",
        postNo: grant.postNo,
        attemptId: grant.attemptId,
        generation: grant.generation,
        sourceId: grant.sourceId,
    }
    await assert.rejects(
        t.mutation(internal.publishing.dispatch, {
            request: { ...binding, claimToken: "a".repeat(32), dashboardContext: { ...context, actorId: "21" } },
        }),
    )
    const claimed = await t.mutation(internal.publishing.dispatch, {
        request: { ...binding, claimToken: "a".repeat(32), dashboardContext: context },
    })
    assert.equal(claimed.claimed, true)
    assert.equal(
        (
            await t.mutation(internal.publishing.dispatch, {
                request: { ...binding, claimToken: "b".repeat(32), dashboardContext: context },
            })
        ).claimed,
        false,
    )
    await t.mutation(internal.publishing.outcome, {
        request: { ...binding, claimToken: "a".repeat(32), outcome: "sent", messageId: "70" },
    })
    assert.equal((await post("/dashboard-roles/complete", { jobId: queued.jobId })).job.state, "applied")
    const snapshot = await t.query(api.dashboardViews.roles, args)
    assert.equal(snapshot.roles.panels[0]!.published!.messageId, "70")
    assert.equal(snapshot.roles.revision, 2)
    assert.equal((await t.run((ctx) => ctx.db.query("roleReferences").collect()))[0]!.postNo, grant.postNo)
})
test("A role message whose sending may have worked asks to check the channel when its time runs out", async () => {
    const clock = sessionClock(),
        t = backend(),
        { sessionToken } = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    const expired = async (sent: boolean) => {
        const id = await t.run(async (ctx) =>
            ctx.db.insert("dashboardRoleJobs", {
                serverId: "10",
                actorId: "20",
                section: "reaction",
                expectedRevision: 0,
                operation: { type: "panel-create", name: "colors", kind: "reaction", mappings: [], exclusive: false },
                state: "configured",
                createdAt: clock.now,
                expiresAt: clock.now + 1000,
                cleanupAt: clock.now + DAY,
                publication: { channelId: "50", content: { content: "Pick" } },
                ...(sent ? { attemptId: await insertDocument(ctx, "publishingAttempts", "10") } : {}),
            }),
        )
        clock.now += 1000
        await t.mutation(internal.dashboardRoles.expire, { id })
        const { roles } = await t.query(api.dashboardViews.roles, { sessionToken, serverId: "10" })
        return roles.jobs[0]!.error
    }
    assert.match((await expired(true))!, /Check the channel before trying again/)
    assert.match((await expired(false))!, /did not finish/)
})
test("A dashboard edit of a posted reaction panel changes its posted message, and a fresh message takes a new revision", async () => {
    const t = backend(),
        admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }),
        args = { sessionToken: admitted.sessionToken, serverId: "10" }
    const post = async (route: string, body: object) => {
        const response = await botCall(t, route, { serverId: "10", ...body })
        assert.equal(response.status, 200, JSON.stringify(await response.clone().json()))
        return response.json()
    }
    const roles = ["40", "41"].map((roleId) => ({
        originServerId: "10",
        roleId,
        permissions: "0",
        botCanManage: true,
        actorCanManage: true,
    }))
    const mapping = (roleId: string, emoji: string) => ({
        emoji,
        roleId,
        prerequisiteRoleIds: [],
        exclusionRoleIds: [],
    })
    // Runs one queued job through the bot's steps, answering its message ID when it delivers one
    const run = async (queued: { jobId?: string }, messageId?: string) => {
        const executed = await post("/dashboard-roles/execute", {
            originServerId: "10",
            jobId: queued.jobId,
            actorId: "20",
            managerAuthorized: true,
            observedAt: Date.now(),
            roles,
        })
        if (!messageId) return executed
        const context = {
            originServerId: "10",
            jobId: queued.jobId!,
            actorId: "20",
            managerAuthorized: true,
            observedAt: Date.now(),
            botId: "60",
            channelId: "50",
        }
        // Read the way the bot does, so what it would refuse fails here
        const grant = Schema.decodeUnknownSync(DashboardPublishingReserveResult)(
            await post("/dashboard-roles/reserve", context),
        ).grant!
        const binding = {
            serverId: "10",
            postNo: grant.postNo,
            attemptId: grant.attemptId,
            generation: grant.generation,
            sourceId: grant.sourceId,
        }
        await t.mutation(internal.publishing.dispatch, {
            request: { ...binding, claimToken: "a".repeat(32), dashboardContext: context },
        })
        await t.mutation(internal.publishing.outcome, {
            request: { ...binding, claimToken: "a".repeat(32), outcome: "sent", messageId },
        })
        return { grant, ...(await post("/dashboard-roles/complete", { jobId: queued.jobId })) }
    }
    const queue = async (operation: object, publication?: { channelId: string; content: object; edit?: true }) =>
        t.action(api.dashboardRoles.queue, {
            ...args,
            section: "reaction",
            expectedRevision: (await t.query(api.dashboardViews.roles, args)).roles.revision,
            operation,
            ...(publication ? { publication } : {}),
        })
    await run(
        await queue(
            {
                type: "panel-create",
                name: "colors",
                kind: "reaction",
                exclusive: false,
                mappings: [mapping("40", "🔵")],
            },
            { channelId: "50", content: { content: "Pick a color" } },
        ),
        "70",
    )
    const first = (await t.query(api.dashboardViews.roles, args)).roles.panels[0]!
    await assert.rejects(
        queue(
            {
                type: "panel-update",
                name: "colors",
                expectedRevision: first.revision,
                patch: { mappings: [mapping("41", "🔵")] },
                inPlace: true,
            },
            { channelId: "51", content: { content: "Pick a new color" }, edit: true },
        ),
    )
    const edited = await run(
        await queue(
            {
                type: "panel-update",
                name: "colors",
                expectedRevision: first.revision,
                patch: { mappings: [mapping("41", "🔵")] },
                inPlace: true,
            },
            { channelId: "50", content: { content: "Pick a new color" }, edit: true },
        ),
        "70",
    )
    assert.equal(edited.grant.action, "edit")
    assert.equal(edited.job.state, "applied")
    assert.equal(edited.result.panel.revision, first.revision)
    assert.deepEqual(edited.result.panel.published.pendingClear, ["🔵"])
    assert.deepEqual(edited.result.panel.published.content, { content: "Pick a new color" })
    assert.equal(edited.result.panel.published.messageId, "70")
    const fresh = await run(
        await queue(
            { type: "panel-update", name: "colors", expectedRevision: first.revision, patch: { enabled: true } },
            { channelId: "50", content: { content: "Pick a color again" } },
        ),
        "71",
    )
    assert.equal(fresh.grant.action, "send")
    assert.ok(fresh.result.panel.published.revision > first.revision)
    assert.equal(fresh.result.panel.published.messageId, "71")
})
test("A panel whose publication fails after its settings were saved reports the job as failed but saved", async () => {
    const t = backend(),
        admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }),
        args = { sessionToken: admitted.sessionToken, serverId: "10" }
    const queue = (name: string) =>
        t.action(api.dashboardRoles.queue, {
            ...args,
            section: "verification",
            expectedRevision: 0,
            operation: {
                type: "panel-create",
                name,
                kind: "verification",
                exclusive: false,
                mappings: [{ emoji: "✅", roleId: "40", prerequisiteRoleIds: [], exclusionRoleIds: [] }],
            },
            publication: { channelId: "50", content: { content: "Read and accept the rules" } },
        })
    const post = async (route: string, body: object) => {
        const response = await botCall(t, route, { serverId: "10", ...body })
        assert.equal(response.status, 200, JSON.stringify(await response.clone().json()))
        return response.json()
    }
    const unsaved = await queue("first")
    await post("/dashboard-roles/fail", { jobId: unsaved.jobId, reason: "No access" })
    const saved = await queue("second")
    await post("/dashboard-roles/execute", {
        originServerId: "10",
        jobId: saved.jobId,
        actorId: "20",
        managerAuthorized: true,
        observedAt: Date.now(),
        roles: [{ originServerId: "10", roleId: "40", permissions: "0", botCanManage: true, actorCanManage: true }],
    })
    await post("/dashboard-roles/fail", { jobId: saved.jobId, reason: "No access" })
    const jobs = (await t.query(api.dashboardViews.roles, args)).roles.jobs
    assert.deepEqual(
        jobs.map((job) => ({ state: job.state, saved: job.saved, error: job.error })),
        [
            {
                state: "failed",
                saved: true,
                error: "The panel was not published: No access. Publish it from the panel's own form",
            },
            { state: "failed", saved: undefined, error: "No access" },
        ],
    )
})
test("Queued roles changes preserve later chat changes and fresh native permission loss", async () => {
    const t = backend(),
        admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }),
        args = { sessionToken: admitted.sessionToken, serverId: "10" }
    const queued = await t.action(api.dashboardRoles.queue, {
        ...args,
        section: "reaction",
        expectedRevision: 0,
        operation: { type: "settings", patch: { panelsEnabled: true } },
    })
    await t.mutation(internal.roles.manage, {
        request: {
            serverId: "10",
            messageId: "80",
            createdAt: Date.now(),
            actor: {
                originServerId: "10",
                userId: "99",
                roleIds: [],
                isOwner: true,
                isAdministrator: false,
                nativePermissionAuthorized: true,
            },
            operation: { type: "settings", patch: { verificationEnabled: true } },
        },
    })
    const executed = await t.mutation(internal.dashboardRoles.execute, {
        request: {
            serverId: "10",
            jobId: queued.jobId,
            actorId: "20",
            managerAuthorized: true,
            observedAt: Date.now(),
            roles: [],
        },
    })
    assert.equal(executed.job.state, "conflict")
    assert.equal((await t.query(api.dashboardViews.roles, args)).roles.settings.panelsEnabled, false)
    const second = await t.action(api.dashboardRoles.queue, {
        ...args,
        section: "reaction",
        expectedRevision: 1,
        operation: { type: "settings", patch: { panelsEnabled: true } },
    })
    assert.equal(
        (
            await t.mutation(internal.dashboardRoles.execute, {
                request: {
                    serverId: "10",
                    jobId: second.jobId,
                    actorId: "20",
                    managerAuthorized: false,
                    observedAt: Date.now(),
                    roles: [],
                },
            })
        ).job.state,
        "failed",
    )
})
test("Dashboard role jobs at DEFCON 1 still switch a role feature off and refuse everything else", async () => {
    const t = backend(),
        admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }),
        args = { sessionToken: admitted.sessionToken, serverId: "10", section: "autorole" as const }
    await t.run((ctx) =>
        ctx.db.insert("moderationSettings", {
            serverId: "10",
            config: { ...defaultSettings(), defcon: 1 },
            nextCaseNo: 1,
            nextAppealNo: 1,
        }),
    )
    const execute = (jobId: string) =>
        t.mutation(internal.dashboardRoles.execute, {
            request: {
                serverId: "10",
                jobId,
                actorId: "20",
                managerAuthorized: true,
                observedAt: Date.now(),
                roles: [],
            },
        })
    const enable = await t.action(api.dashboardRoles.queue, {
        ...args,
        expectedRevision: 0,
        operation: { type: "settings", patch: { autoroleEnabled: true } },
    })
    await assert.rejects(execute(enable.jobId!), /DEFCON restriction/)
    await t.run(async (ctx) => {
        await ctx.db.patch(enable.jobId as never, { state: "failed" })
    })
    const disable = await t.action(api.dashboardRoles.queue, {
        ...args,
        expectedRevision: 0,
        operation: { type: "settings", patch: { autoroleEnabled: false } },
    })
    assert.equal((await execute(disable.jobId!)).job.state, "applied")
})
test("A posted reaction panel can be queued for a fresh message, while the posted rules panel needs a change first", async () => {
    const t = backend(),
        admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }),
        args = { sessionToken: admitted.sessionToken, serverId: "10" }
    const mappings = [{ emoji: "✅", roleId: "40", prerequisiteRoleIds: [], exclusionRoleIds: [] }]
    const insert = (name: string, kind: "reaction" | "verification", messageId: string) =>
        t.run((ctx) =>
            ctx.db.insert("rolePanels", {
                serverId: "10",
                name,
                kind,
                revision: 1,
                enabled: true,
                exclusive: false,
                mappings,
                withdrawing: false,
                published: {
                    revision: 1,
                    publishedAt: Date.now(),
                    postNo: Number(messageId),
                    postGeneration: 1,
                    channelId: "50",
                    messageId,
                    botId: "30",
                    content: { content: "Synthetic panel" },
                    mappings,
                    exclusive: false,
                },
            }),
        )
    await insert("rules", "verification", "60")
    await insert("colors", "reaction", "61")
    const publication = { channelId: "50", content: { content: "Synthetic panel" } }
    await assert.rejects(
        t.action(api.dashboardRoles.queue, {
            ...args,
            section: "verification",
            expectedRevision: 0,
            operation: { type: "panel-update", name: "rules", expectedRevision: 1, patch: { enabled: true } },
            publication,
        }),
        /already posted/,
    )
    const fresh = await t.action(api.dashboardRoles.queue, {
        ...args,
        section: "reaction",
        expectedRevision: 0,
        operation: { type: "panel-update", name: "colors", expectedRevision: 1, patch: { enabled: true } },
        publication,
    })
    assert.equal(fresh.queued, true)
})
test("Custom responses match and render arguments with the current shared prefix", async () => {
    const t = backend(),
        admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    await t.mutation(internal.responses.manage, {
        request: {
            serverId: "10",
            messageId: "90",
            createdAt: Date.now(),
            actorId: "20",
            adminAuthorized: true,
            kind: "custom",
            operation: { type: "create", name: "hello", reply: { type: "text", text: "Hi {args}" } },
        },
    })
    await t.mutation(internal.responses.manage, {
        request: {
            serverId: "10",
            messageId: "901",
            createdAt: Date.now(),
            actorId: "20",
            adminAuthorized: true,
            kind: "custom",
            operation: { type: "module", enabled: true },
        },
    })
    await t.action(api.dashboard.save, {
        sessionToken: admitted.sessionToken,
        serverId: "10",
        section: "general",
        expectedRevision: 0,
        prefix: "??",
    })
    const event = {
        serverId: "10",
        createdAt: Date.now(),
        channelId: "50",
        userId: "20",
        userName: "Test member",
        roleIds: [],
    }
    assert.deepEqual(
        await t.mutation(internal.responses.evaluate, {
            request: { ...event, messageId: "91", content: "!hello friends" },
        }),
        { send: false, autoIdle: true },
    )
    const evaluated = await t.mutation(internal.responses.evaluate, {
        request: { ...event, messageId: "92", content: "??hello friends" },
    })
    assert.equal(evaluated.send, true)
    if (evaluated.send) assert.deepEqual(evaluated.reply, { type: "text", text: "Hi friends" })
})
test("Hosted discovery redirects are bounded and never forward bearer credentials", async () => {
    activeFetch = async (input, init) => {
        if (String(input) === "https://fluxer.com/.well-known/fluxer") {
            assert.equal(new Headers(init?.headers).has("Authorization"), false)
            assert.equal(init?.redirect, "manual")
            return new Response(null, {
                status: 308,
                headers: { Location: "https://api.fluxer.app/.well-known/fluxer" },
            })
        }
        if (String(input) === "https://api.fluxer.app/.well-known/fluxer") {
            assert.equal(new Headers(init?.headers).has("Authorization"), false)
            assert.equal(init?.redirect, "manual")
            return Response.json(fluxerDiscovery("https://api.fluxer.app"))
        }
        assert.equal(init?.redirect, "manual")
        return defaultFetch(input, init)
    }
    assert.equal(
        (await backend().action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })).servers[0]!.id,
        "10",
    )
    // Authenticated provider requests use manual redirects and reject 3xx responses without following them
    activeFetch = async (input, init) => {
        const url = String(input)
        if (url.endsWith("/v1/oauth2/@me")) {
            assert.equal(init?.redirect, "manual")
            return new Response(null, { status: 302, headers: { Location: "https://evil.example/steal" } })
        }
        if (url.endsWith("/v1/users/@me/guilds?limit=100")) {
            assert.equal(init?.redirect, "manual")
            return defaultFetch(input, init)
        }
        throw new Error(`Unexpected redirect follow to ${url}`)
    }
    await assert.rejects(
        backend().action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }),
        status(503),
    )
    // A second redirect hop exceeds the maxRedirects: 1 bound and fails with 503 without following it
    clearFluxerApiCache()
    activeFetch = async (input) => {
        const url = String(input)
        if (url === "https://fluxer.com/.well-known/fluxer") {
            return new Response(null, {
                status: 308,
                headers: { Location: "https://api.fluxer.app/.well-known/fluxer" },
            })
        }
        if (url === "https://api.fluxer.app/.well-known/fluxer") {
            return new Response(null, {
                status: 308,
                headers: { Location: "https://fluxer.com/.well-known/fluxer" },
            })
        }
        throw new Error(`Unexpected redirect follow to ${url}`)
    }
    await assert.rejects(
        backend().action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }),
        status(503),
    )
})

/** Any save, whose first step asks Fluxer whether the person still manages the server */
const saveGeneral = (t: ReturnType<typeof backend>, args: { sessionToken: string; serverId: string }) =>
    t.action(api.dashboard.save, { ...args, section: "general", expectedRevision: 0, prefix: "!" })
test("A save asks Fluxer for the server and the permission first", async () => {
    const t = backend(),
        admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }),
        args = { sessionToken: admitted.sessionToken, serverId: "10" }
    // Out-of-scope server rejects before calling Fluxer and leaves the session active for server 10
    await assert.rejects(saveGeneral(t, { ...args, serverId: "11" }), status(403))
    assert.equal((await t.query(api.dashboardViews.general, args)).serverId, "10")
    const second = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    permission = "0"
    await assert.rejects(saveGeneral(t, { ...args, sessionToken: second.sessionToken }), status(403))
    await assert.rejects(
        t.query(api.dashboardViews.general, { ...args, sessionToken: second.sessionToken }),
        status(403),
    )
})
test("Standalone dashboard content validates and queue retries retain one existing publishing attempt and claim", async () => {
    const t = backend(),
        admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }),
        args = {
            sessionToken: admitted.sessionToken,
            serverId: "10",
            requestId: "00000000-0000-4000-8000-000000000001",
            channelId: "50",
            content: {
                content: "Hello",
                embed: { title: "News", fields: [{ name: "Topic", value: "Details", inline: true }] },
            },
        }
    const queued = await t.action(api.dashboardMessages.queue, args)
    assert.deepEqual(await t.action(api.dashboardMessages.queue, args), queued)
    await assert.rejects(t.action(api.dashboardMessages.queue, { ...args, content: { content: "Different" } }))
    await assert.rejects(
        t.action(api.dashboardMessages.queue, {
            ...args,
            requestId: "00000000-0000-4000-8000-000000000002",
            content: { content: "", embed: { color: 12 } },
        }),
    )
    await assert.rejects(
        t.action(api.dashboardMessages.queue, {
            ...args,
            requestId: "00000000-0000-4000-8000-000000000002",
            content: { content: "", embed: { image: { url: "javascript:alert(1)" } } },
        }),
    )
    assert.equal(
        (await t.query(api.dashboardViews.messages, { sessionToken: args.sessionToken, serverId: "10" })).jobs.length,
        1,
    )
    const context = {
        originServerId: "10",
        jobId: queued.jobId,
        actorId: "20",
        managerAuthorized: true,
        observedAt: Date.now(),
        botId: "60",
        channelId: "50",
    }
    await assert.rejects(
        t.mutation(internal.dashboardMessages.reserve, { request: { serverId: "10", ...context, actorId: "21" } }),
    )
    const reserved = await t.mutation(internal.dashboardMessages.reserve, { request: { serverId: "10", ...context } }),
        grant = reserved.grant!
    assert.deepEqual(grant.content, args.content)
    assert.equal(grant.source?.type, "dashboard-message")
    assert.equal(grant.provenance?.type, "dashboard-message")
    assert.equal(
        (await t.mutation(internal.dashboardMessages.reserve, { request: { serverId: "10", ...context } })).grant,
        null,
    )
    const binding = {
        serverId: "10",
        postNo: grant.postNo,
        attemptId: grant.attemptId,
        generation: grant.generation,
        sourceId: grant.sourceId,
    }
    await assert.rejects(
        t.mutation(internal.publishing.dispatch, {
            request: { ...binding, claimToken: "a".repeat(32), dashboardContext: { ...context, channelId: "51" } },
        }),
    )
    assert.equal(
        (
            await t.mutation(internal.publishing.dispatch, {
                request: { ...binding, claimToken: "a".repeat(32), dashboardContext: context },
            })
        ).claimed,
        true,
    )
    assert.equal(
        (
            await t.mutation(internal.publishing.dispatch, {
                request: { ...binding, claimToken: "b".repeat(32), dashboardContext: context },
            })
        ).claimed,
        false,
    )
    await assert.rejects(
        t.mutation(internal.publishing.outcome, {
            request: { ...binding, claimToken: "b".repeat(32), outcome: "sent", messageId: "70" },
        }),
    )
    await t.mutation(internal.publishing.outcome, {
        request: { ...binding, claimToken: "a".repeat(32), outcome: "sent", messageId: "70" },
    })
    const result = await t.mutation(internal.dashboardMessages.complete, {
        request: { serverId: "10", jobId: queued.jobId },
    })
    assert.equal(result.job.state, "sent")
    assert.equal(result.job.messageId, "70")
    assert.equal((await t.run((ctx) => ctx.db.query("publishingPosts").collect())).length, 1)
    assert.equal((await t.run((ctx) => ctx.db.query("publishingAttempts").collect())).length, 1)
    const tracked = (await t.run((ctx) => ctx.db.query("publishingPosts").collect()))[0]!
    assert.equal(tracked.messageId, "70")
    assert.deepEqual(tracked.confirmedContent, args.content)
})
test("Standalone dashboard jobs reject revoked provider, native authority and logged-out dispatch grants", async () => {
    const t = backend(),
        admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }),
        args = {
            sessionToken: admitted.sessionToken,
            serverId: "10",
            requestId: "00000000-0000-4000-8000-000000000001",
            channelId: "50",
            content: { content: "Hello" },
        }
    permission = "0"
    await assert.rejects(t.action(api.dashboardMessages.queue, args))
    assert.equal((await t.run((ctx) => ctx.db.query("dashboardMessageJobs").collect())).length, 0)
    permission = "32"
    const second = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }),
        queued = await t.action(api.dashboardMessages.queue, { ...args, sessionToken: second.sessionToken })
    const context = {
        jobId: queued.jobId,
        actorId: "20",
        managerAuthorized: true,
        observedAt: Date.now(),
        botId: "60",
        channelId: "50",
    }
    await assert.rejects(
        t.mutation(internal.dashboardMessages.reserve, {
            request: { serverId: "10", ...context, managerAuthorized: false },
        }),
    )
    const { grant } = await t.mutation(internal.dashboardMessages.reserve, { request: { serverId: "10", ...context } })
    await t.mutation(api.dashboard.logout, { sessionToken: second.sessionToken })
    await assert.rejects(
        t.mutation(internal.publishing.dispatch, {
            request: {
                serverId: "10",
                postNo: grant!.postNo,
                attemptId: grant!.attemptId,
                generation: grant!.generation,
                sourceId: grant!.sourceId,
                claimToken: "a".repeat(32),
                dashboardContext: context,
            },
        }),
    )
    assert.equal((await t.run((ctx) => ctx.db.query("publishingAttempts").collect()))[0]!.dispatchedAt, undefined)
})
test("Unknown dashboard delivery expires as uncertain and remains owned without replay", async () => {
    const t = backend(),
        admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }),
        queued = await t.action(api.dashboardMessages.queue, {
            sessionToken: admitted.sessionToken,
            serverId: "10",
            requestId: "00000000-0000-4000-8000-000000000001",
            channelId: "50",
            content: { content: "Hello" },
        })
    const context = {
        jobId: queued.jobId,
        actorId: "20",
        managerAuthorized: true,
        observedAt: Date.now(),
        botId: "60",
        channelId: "50",
    }
    const { grant } = await t.mutation(internal.dashboardMessages.reserve, { request: { serverId: "10", ...context } })
    await t.mutation(internal.publishing.dispatch, {
        request: {
            serverId: "10",
            postNo: grant!.postNo,
            attemptId: grant!.attemptId,
            generation: grant!.generation,
            sourceId: grant!.sourceId,
            claimToken: "a".repeat(32),
            dashboardContext: context,
        },
    })
    currentTest!.mock.method(Date, "now", () => grant!.dispatchExpiresAt + 10000)
    const completed = await t.mutation(internal.dashboardMessages.complete, {
        request: { serverId: "10", jobId: queued.jobId },
    })
    assert.equal(completed.job.state, "uncertain")
    assert.deepEqual(await t.query(internal.dashboardMessages.ready, { request: { serverId: "10" } }), { jobs: [] })
    await assert.rejects(
        t.mutation(internal.dashboardMessages.reserve, {
            request: { serverId: "10", ...context, observedAt: Date.now() },
        }),
    )
    assert.equal((await t.run((ctx) => ctx.db.query("publishingAttempts").collect()))[0]!.unresolved, true)
})
test("Multi-server sessions report their mode and store only well-formed server icons", async () => {
    setTestEnv({ NEONFLUX_SERVER_ID: undefined, NEONFLUX_SERVER_MODE: "multi" })
    activeFetch = async (input, init) =>
        String(input).endsWith("/v1/users/@me/guilds?limit=100")
            ? Response.json([
                  fluxerGuild({ id: "10", name: "Test server", icon: "../escape", owner_id: "99", permissions: "32" }),
                  fluxerGuild({ id: "12", name: "Second server", icon: "b2", owner_id: "20", permissions: "0" }),
                  fluxerGuild({ id: "13", name: "Unlisted", icon: null, owner_id: "20" }),
              ])
            : defaultFetch(input, init)
    const t = backend()
    for (const serverId of ["10", "12"]) assert.equal((await installation(t, "join", serverId)).status, 200)
    const admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    assert.equal(admitted.mode, "multi")
    assert.deepEqual(admitted.servers, [
        { id: "10", name: "Test server", icon: null },
        {
            id: "12",
            name: "Second server",
            icon: "https://fluxerusercontent.com/icons/12/b2.webp?size=128&animated=false",
        },
    ])
    assert.deepEqual((await t.run((ctx) => ctx.db.query("dashboardSessions").collect()))[0]!.servers, [
        { id: "10", name: "Test server", icon: null },
        {
            id: "12",
            name: "Second server",
            icon: "https://fluxerusercontent.com/icons/12/b2.webp?size=128&animated=false",
        },
    ])
})
test("Multi-server dashboards list installed servers the user manages and drop removed servers", async () => {
    setTestEnv({ NEONFLUX_SERVER_ID: undefined, NEONFLUX_SERVER_MODE: "multi" })
    activeFetch = async (input, init) =>
        String(input).endsWith("/v1/users/@me/guilds?limit=100")
            ? Response.json([
                  fluxerGuild({ id: "10", name: "Managed", icon: null, owner_id: "99", permissions: "32" }),
                  fluxerGuild({ id: "12", name: "Owned", icon: null, owner_id: "20", permissions: "0" }),
                  fluxerGuild({ id: "13", name: "Not installed", icon: null, owner_id: "20" }),
                  fluxerGuild({ id: "14", name: "Member only", icon: null, owner_id: "99", permissions: "0" }),
              ])
            : defaultFetch(input, init)
    const t = backend()
    for (const serverId of ["10", "12", "14"]) assert.equal((await installation(t, "join", serverId)).status, 200)
    const admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }),
        args = { sessionToken: admitted.sessionToken, serverId: "12" }
    const listed = async () =>
        (await t.action(api.dashboard.refresh, { sessionToken: admitted.sessionToken })).servers.map(
            (server) => server.id,
        )
    assert.deepEqual(
        admitted.servers.map((server) => server.id),
        ["10", "12"],
    )
    assert.equal((await t.query(api.dashboardViews.general, args)).serverId, "12")
    for (const serverId of ["13", "14"])
        await assert.rejects(t.query(api.dashboardViews.general, { ...args, serverId }))
    assert.equal((await installation(t, "leave", "12")).status, 200)
    await assert.rejects(
        t.query(api.dashboardViews.general, args),
        (error: unknown) =>
            error instanceof ConvexError &&
            (error.data as { status?: number; error?: string }).status === 403 &&
            (error.data as { error?: string }).error === "NeonFlux is no longer installed on this server",
    )
    await assert.rejects(
        saveGeneral(t, args),
        (error: unknown) =>
            error instanceof ConvexError &&
            (error.data as { status?: number; error?: string }).status === 403 &&
            (error.data as { error?: string }).error === "NeonFlux is no longer installed on this server",
    )
    assert.deepEqual(await listed(), ["10"])
    assert.deepEqual(
        (await t.run((ctx) => ctx.db.query("dashboardSessions").collect()))[0]!.servers.map((server) => server.id),
        ["10"],
    )
    assert.equal((await installation(t, "join", "12")).status, 200)
    assert.deepEqual(await listed(), ["10", "12"])
    assert.equal((await t.query(api.dashboardViews.general, args)).serverId, "12")
})
// Every dashboard query reads the session row, so a write to it reruns all of the session's live queries
test("Renewals leave the session row alone until access changes or read access has run down by a minute", async (tc) => {
    let now = 1_800_000_000_000
    tc.mock.method(Date, "now", () => now)
    const t = backend(),
        admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    const row = async () => (await t.run((ctx) => ctx.db.query("dashboardSessions").collect()))[0]!
    const before = await row()
    now += 59_000
    assert.equal(
        (await t.action(api.dashboard.refresh, { sessionToken: admitted.sessionToken })).expiresAt,
        before.expiresAt,
    )
    await t.action(api.dashboard.save, {
        sessionToken: admitted.sessionToken,
        serverId: "10",
        section: "general",
        expectedRevision: 0,
        prefix: "?",
    })
    assert.deepEqual(await row(), before)
    now += 1_000
    const renewed = await t.action(api.dashboard.refresh, { sessionToken: admitted.sessionToken })
    assert.equal(renewed.expiresAt, now + 300_000)
    assert.deepEqual(await row(), { ...before, expiresAt: now + 300_000, idleAt: now + 30 * 86_400_000 })
    // A save renews inside its own enqueue mutation
    now += 60_000
    await t.action(api.dashboard.save, {
        sessionToken: admitted.sessionToken,
        serverId: "10",
        section: "general",
        expectedRevision: 1,
        prefix: "!",
    })
    assert.equal((await row()).expiresAt, now + 300_000)
    // Losing a server is written at once, without waiting for the next lease step
    permission = "0"
    now += 1_000
    assert.deepEqual((await t.action(api.dashboard.refresh, { sessionToken: admitted.sessionToken })).servers, [])
    assert.deepEqual((await row()).servers, [])
    await assert.rejects(t.query(api.dashboardViews.general, { sessionToken: admitted.sessionToken, serverId: "10" }))
})
test("Section views return only their own data, and template choices carry names and revisions without content", async () => {
    const t = backend(),
        admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }),
        args = { sessionToken: admitted.sessionToken, serverId: "10" }
    const content = { content: "Synthetic saved message" }
    await t.run(async (ctx) => {
        for (const [kind, name] of [
            ["template", "welcome"],
            ["template", "zeta"],
            ["draft", "notes"],
        ] as const)
            await ctx.db.insert("publishingDrafts", {
                serverId: "10",
                kind,
                name,
                revision: 2,
                content,
                canonicalContent: content,
                createdAt: 1,
                updatedAt: 1,
            })
    })
    assert.deepEqual(await t.query(api.dashboardViews.templates, { ...args, cursor: null }), {
        serverId: "10",
        templates: [
            { kind: "draft", name: "notes", revision: 2 },
            { kind: "template", name: "welcome", revision: 2 },
            { kind: "template", name: "zeta", revision: 2 },
        ],
        cursor: null,
    })
    // Choices continue in pages past any fixed count, so a server with many saved templates can choose every one
    await t.run(async (ctx) => {
        for (let index = 0; index < 650; index++)
            await ctx.db.insert("publishingDrafts", {
                serverId: "10",
                kind: "template",
                name: `t${String(index).padStart(3, "0")}`,
                revision: 1,
                content,
                canonicalContent: content,
                createdAt: 1,
                updatedAt: 1,
            })
    })
    const names: string[] = []
    let cursor: string | null = null,
        pages = 0
    do {
        const page: { templates: Array<{ name: string }>; cursor: string | null } = await t.query(
            api.dashboardViews.templates,
            { ...args, cursor },
        )
        names.push(...page.templates.map((row) => row.name))
        cursor = page.cursor
        pages++
    } while (cursor !== null)
    const selected = { ...args, name: "zeta", revision: 2 }
    assert.deepEqual(await t.query(api.dashboardViews.templatePreview, selected), content)
    assert.equal(await t.query(api.dashboardViews.templatePreview, { ...selected, revision: 1 }), null)
    assert.equal(await t.query(api.dashboardViews.templatePreview, { ...selected, name: "notes" }), null)
    await assert.rejects(t.query(api.dashboardViews.templatePreview, { ...selected, serverId: "11" }))
    assert.equal(names.length, 653)
    assert.equal(new Set(names).size, 653)
    assert.ok(pages >= 7)
    assert.deepEqual(Object.keys(await t.query(api.dashboardViews.messages, args)).sort(), ["jobs", "serverId"])
    assert.deepEqual(Object.keys(await t.query(api.dashboardViews.roles, args)).sort(), [
        "general",
        "roles",
        "serverId",
    ])
    await assert.rejects(t.query(api.dashboardViews.overview, { ...args, serverId: "11" }))
})
test("The overview reports each feature as on, needing setup or off", async () => {
    const t = backend(),
        admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }),
        args = { sessionToken: admitted.sessionToken, serverId: "10" }
    const overview = await t.query(api.dashboardViews.overview, args)
    const states = async () =>
        Object.fromEntries(
            (await t.query(api.dashboardViews.overview, args)).sections.map((section) => [section.id, section.state]),
        )
    assert.equal(overview.sections.length, 42)
    assert.equal(overview.sections.length, DashboardOverviewSection.literals.length)
    assert.deepEqual(
        [
            overview.sections.filter((section) => section.state === "on").length,
            overview.sections.filter((section) => section.state === "setup").length,
            overview.sections.filter((section) => section.state === "off").length,
        ],
        [0, 0, 42],
    )
    await t.run(async (ctx) => {
        await ctx.db.insert("responseSettings", { serverId: "10", customEnabled: true, autoEnabled: false })
        await ctx.db.insert("responseDefinitions", {
            serverId: "10",
            kind: "custom",
            name: "hello",
            reply: { type: "text", text: "Synthetic reply" },
            channelIds: [],
            roleIds: [],
            cooldownSeconds: 0,
            priority: 0,
            enabled: true,
            createdAt: 1,
            updatedAt: 1,
        })
        await ctx.db.insert("boardSettings", { serverId: "10", enabled: true })
        await ctx.db.insert("counterSettings", { serverId: "10", enabled: true })
        await ctx.db.insert("rolePickerSettings", { serverId: "10", enabled: true, menus: [] })
        await ctx.db.insert("stickyMessages", {
            serverId: "10",
            channelId: "50",
            content: "Synthetic sticky",
            intervalSeconds: 30,
            messageId: null,
            revision: 1,
            updatedAt: 1,
            updatedBy: "20",
        })
        await ctx.db.insert("sidebarLinks", {
            serverId: "10",
            channelId: "51",
            revision: 1,
            updatedAt: 1,
            updatedBy: "20",
        })
        await ctx.db.insert("alertSettings", {
            serverId: "10",
            invites: false,
            bots: true,
            webhooks: false,
            privileges: false,
            impersonation: false,
            expectedBotIds: [],
            expectedWebhookIds: [],
            updatedAt: 1,
            updatedBy: "20",
        })
        await ctx.db.insert("lfgSettings", {
            serverId: "10",
            enabled: true,
            channelId: "52",
            generatorChannelId: null,
            expiryMinutes: 60,
            maxSize: 10,
            memberGroups: 1,
            serverGroups: 20,
            nextGroupNo: 1,
        })
    })
    const configured = await states()
    assert.equal(configured.custom, "on")
    assert.equal(configured.boards, "setup")
    assert.equal(configured.counters, "setup")
    assert.equal(configured.rolepicker, "setup")
    assert.equal(configured.sticky, "on")
    assert.equal(configured.sidebar, "on")
    // Looking for group needs both its channel and a voice generator
    assert.equal(configured.lfg, "setup")
    // An alert that is on reaches staff only once metadata logs route the security category
    assert.equal(configured.alerts, "setup")
    await t.run(async (ctx) => {
        await ctx.db.insert("boards", {
            serverId: "10",
            name: "stars",
            emoji: "⭐",
            channelId: "50",
            threshold: 3,
            selfReactions: false,
            bots: false,
            ignoredChannelIds: [],
            posted: 0,
            createdAt: 1,
            updatedAt: 1,
            updatedBy: "20",
        })
        await ctx.db.insert("counters", {
            serverId: "10",
            channelId: "51",
            kind: "members",
            template: "Members: {count}",
            enabled: true,
            createdAt: 1,
            updatedAt: 1,
            updatedBy: "20",
        })
        await ctx.db.insert("metadataLogSettings", {
            serverId: "10",
            enabled: true,
            revision: 2,
            configRevision: 0,
            routes: [{ category: "security", enabled: true, revision: 2, channelId: "52", ownerId: "20" }],
            eventRoutes: [],
            messageChannelIds: [],
            excludedChannelIds: [],
            retained: 0,
            nextRecordNo: 1,
            categories: { membership: 0, resources: 0, messages: 0, audit: 0, settings: 0, operations: 0, security: 0 },
            queued: 0,
            reserved: 0,
            failed: 0,
            uncertain: 0,
            suppressed: 0,
            operationNextAt: 0,
            receipts: 0,
        })
    })
    const active = await states()
    assert.equal(active.boards, "on")
    assert.equal(active.counters, "on")
    assert.equal(active.alerts, "on")
})
test("Every feature publishes on a new server, where the switch drafts once had is off", async () => {
    const t = backend(),
        admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }),
        args = { sessionToken: admitted.sessionToken, serverId: "10" },
        now = Date.now(),
        owner = {
            originServerId: "10",
            userId: "99",
            roleIds: [],
            isOwner: true,
            isAdministrator: false,
            nativePermissionAuthorized: true,
        }
    let sequence = 100
    const call = async (route: string, body: object, expected = 200) => {
        const response = await botCall(t, route, { serverId: "10", ...body })
        const json = await response.json()
        assert.equal(response.status, expected, JSON.stringify(json))
        return json
    }
    const source = () => ({ messageId: String(++sequence), createdAt: now })
    // The stored switch reads as off and refuses nothing
    assert.deepEqual(await call("/publishing/query", { actor: owner, operation: { type: "settings" } }), {
        type: "settings",
        settings: { enabled: false },
    })
    await call("/publishing/manage", {
        ...source(),
        actor: owner,
        operation: { type: "draft-create", kind: "draft", name: "note" },
    })
    await call("/publishing/manage", {
        ...source(),
        actor: owner,
        operation: {
            type: "draft-update",
            kind: "draft",
            name: "note",
            expectedRevision: 1,
            edit: { type: "content", content: "Draft content" },
        },
    })
    const sent = await call("/publishing/manage", {
        ...source(),
        actor: owner,
        operation: {
            type: "send",
            kind: "draft",
            name: "note",
            expectedRevision: 2,
            channelId: "50",
            context: { botId: "60", channelId: "50", botAuthorized: true, actorAuthorized: true },
        },
    })
    assert.equal(sent.type, "post")
    // Events publish too
    const eventContext = {
        observedAt: now,
        actor: owner,
        channelId: "50",
        botId: "60",
        botAuthorized: true,
        actorAuthorized: true,
        member: {
            userId: "99",
            joinedAt: "2025-12-01T00:00:00.000001Z",
            roleIds: [],
            isBot: false,
            timeoutUntil: null,
            canView: true,
            canReadHistory: true,
        },
    }
    await call("/events/manage", {
        ...source(),
        context: eventContext,
        operation: { type: "settings", expectedRevision: 1, enabled: true },
    })
    const createdEvent = await call("/events/manage", {
        ...source(),
        context: eventContext,
        operation: { type: "create", name: "meetup", title: "Meetup", channelId: "50" },
    })
    const startsAt = Math.floor(now / 60000) * 60000 + 2 * 3600000
    const calendared = await call("/events/manage", {
        ...source(),
        context: eventContext,
        operation: {
            type: "calendar",
            eventNo: createdEvent.event.eventNo,
            expectedRevision: createdEvent.event.revision,
            calendar: {
                localMinute: new Date(startsAt).toISOString().slice(0, 16),
                zone: "UTC",
                fold: "reject",
                durationMinutes: 60,
                recurrence: { type: "none" },
                dates: [
                    {
                        localMinute: new Date(startsAt).toISOString().slice(0, 16),
                        startsAt,
                        endsAt: startsAt + 3600000,
                        offsetMinutes: 0,
                    },
                ],
            },
        },
    })
    const publishedEvent = await call("/events/manage", {
        ...source(),
        context: eventContext,
        operation: {
            type: "publish",
            eventNo: createdEvent.event.eventNo,
            expectedRevision: calendared.event.revision,
        },
    })
    assert.equal(publishedEvent.grant.provenance.type, "event")
    // Giveaways publish while Drafts and templates stays off
    await call("/giveaways/manage", {
        ...source(),
        originServerId: "10",
        actor: owner,
        operation: { type: "settings", patch: { enabled: true } },
    })
    await call("/giveaways/manage", {
        ...source(),
        originServerId: "10",
        actor: owner,
        operation: { type: "start", lengthSeconds: 3600, winners: 1, channelId: "50", prize: "Prize" },
    })
    const giveawayGrant = await call("/giveaways/work", {
        operation: {
            type: "reserve",
            giveawayNo: 1,
            context: { originServerId: "10", observedAt: now, channelId: "50", botId: "60", botAuthorized: true },
        },
    })
    assert.equal(giveawayGrant.type, "reserved")
    assert.equal(giveawayGrant.grant.provenance.type, "giveaway")
    // Dashboard messages publish while Drafts and templates stays off
    const queuedMessage = await t.action(api.dashboardMessages.queue, {
        ...args,
        requestId: "00000000-0000-4000-8000-000000000099",
        channelId: "50",
        content: { content: "Announcement from dashboard" },
    })
    const messageReserved = await t.mutation(internal.dashboardMessages.reserve, {
        request: {
            serverId: "10",
            originServerId: "10",
            jobId: queuedMessage.jobId,
            actorId: "20",
            managerAuthorized: true,
            observedAt: now,
            botId: "60",
            channelId: "50",
        },
    })
    assert.equal(messageReserved.grant?.provenance?.type, "dashboard-message")
    // Reaction roles publish while Drafts and templates stays off
    const queuedRole = await t.action(api.dashboardRoles.queue, {
        ...args,
        section: "reaction",
        expectedRevision: 0,
        operation: {
            type: "panel-create",
            name: "colors",
            kind: "reaction",
            exclusive: false,
            mappings: [{ emoji: "🎨", roleId: "40", prerequisiteRoleIds: [], exclusionRoleIds: [] }],
        },
        publication: { channelId: "50", content: { content: "Pick a color" } },
    })
    assert.equal(queuedRole.queued, true)
    await call("/dashboard-roles/execute", {
        originServerId: "10",
        jobId: queuedRole.jobId,
        actorId: "20",
        managerAuthorized: true,
        observedAt: now,
        roles: [{ originServerId: "10", roleId: "40", permissions: "0", botCanManage: true, actorCanManage: true }],
    })
    const roleReserved = await call("/dashboard-roles/reserve", {
        originServerId: "10",
        jobId: queuedRole.jobId!,
        actorId: "20",
        managerAuthorized: true,
        observedAt: now,
        botId: "60",
        channelId: "50",
    })
    assert.equal(roleReserved.grant.provenance.type, "dashboard-role")
})
test("a rules panel that holds back role grants needs setup while verification is off or the panel is unpublished", async () => {
    const t = backend(),
        admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }),
        args = { sessionToken: admitted.sessionToken, serverId: "10" },
        verification = async () =>
            (await t.query(api.dashboardViews.overview, args)).sections.find((row) => row.id === "verification")?.state
    const settings = (verificationEnabled: boolean) =>
        t.run(async (ctx) => {
            const row = await ctx.db.query("roleSettings").first(),
                config = {
                    panelsEnabled: false,
                    verificationEnabled,
                    autoroleEnabled: false,
                    humansOnly: true,
                    autoroleIds: [],
                    revision: 1,
                }
            if (row) await ctx.db.patch(row._id, { config })
            else
                await ctx.db.insert("roleSettings", {
                    dashboardRevision: 0,
                    serverId: "10",
                    config,
                    nextPanelRevision: 2,
                })
        })
    await settings(false)
    assert.equal(await verification(), "off")
    const panel = await t.run((ctx) =>
        ctx.db.insert("rolePanels", {
            serverId: "10",
            name: "rules",
            kind: "verification",
            revision: 1,
            enabled: true,
            exclusive: false,
            withdrawing: false,
            mappings: [{ roleId: "40", emoji: "✅", prerequisiteRoleIds: [], exclusionRoleIds: [] }],
        }),
    )
    assert.equal(await verification(), "setup")
    await settings(true)
    assert.equal(await verification(), "setup")
    await t.run((ctx) =>
        ctx.db.patch(panel, {
            published: {
                revision: 1,
                publishedAt: Date.now(),
                postNo: 1,
                postGeneration: 1,
                channelId: "30",
                messageId: "50",
                botId: "99",
                content: { content: "Rules" },
                mappings: [{ roleId: "40", emoji: "✅", prerequisiteRoleIds: [], exclusionRoleIds: [] }],
                exclusive: false,
            },
        }),
    )
    assert.equal(await verification(), "on")
    await t.run((ctx) => ctx.db.patch(panel, { enabled: false }))
    assert.equal(await verification(), "setup")
    await t.run((ctx) => ctx.db.patch(panel, { enabled: true }))
    await settings(false)
    assert.equal(await verification(), "setup")
})

test("Discovery pins the provider API to hosted Fluxer endpoints and never sends tokens to rejected hosts or redirects", async () => {
    let fetchHandler: FetchHandler
    activeFetch = (input, init) => fetchHandler(input, init)
    const t = backend()
    const badEndpoints = [
        "http://fluxer.com/api",
        "http://api.fluxer.app",
        "https://evil.example",
        "https://fluxer.com",
        "https://fluxer.com/other",
        "https://fluxer.com/api/v2",
        "https://fluxer.com/foo/../api",
        "https://fluxer.com.evil.example/api",
        "https://sub.fluxer.com/api",
        "https://fluxer.com:8443/api",
        "https://user:pass@fluxer.com/api",
        "https://fluxer.com/api?foo=bar",
        "https://fluxer.com/api#frag",
        "https://api.fluxer.app.evil.example",
        "https://sub.api.fluxer.app",
        "https://api.fluxer.app:8443",
        "https://user:pass@api.fluxer.app",
        "https://user@api.fluxer.app",
        "https://api.fluxer.app?foo=bar",
        "https://api.fluxer.app?",
        "https://api.fluxer.app#frag",
        "https://api.fluxer.app#",
        "not-a-valid-url",
    ]
    for (const apiPublic of badEndpoints) {
        const sentAuthTo: string[] = []
        fetchHandler = async (input, init) => {
            const url = String(input)
            if (new Headers(init?.headers).get("Authorization")) sentAuthTo.push(url)
            if (url === "https://fluxer.com/.well-known/fluxer") return Response.json(fluxerDiscovery(apiPublic))
            throw new Error(`Unexpected request to ${url}`)
        }
        await assert.rejects(t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }), status(503))
        assert.deepEqual(sentAuthTo, [], `Authorization header leaked for ${apiPublic}`)
    }
    // Non-fluxer discovery redirect is refused without following it or sending credentials
    const redirectedAuth: string[] = []
    fetchHandler = async (input, init) => {
        const url = String(input)
        if (new Headers(init?.headers).get("Authorization")) redirectedAuth.push(url)
        if (url === "https://fluxer.com/.well-known/fluxer")
            return new Response(null, { status: 302, headers: { Location: "https://evil.example/.well-known/fluxer" } })
        throw new Error(`Unexpected redirect follow to ${url}`)
    }
    await assert.rejects(t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }), status(503))
    assert.deepEqual(redirectedAuth, [])
    // Direct https://fluxer.com/api/ discovery is normalized and accepted
    fetchHandler = async (input) => {
        const url = String(input)
        if (url === "https://fluxer.com/.well-known/fluxer")
            return Response.json(fluxerDiscovery("https://fluxer.com/api/"))
        if (url === "https://fluxer.com/api/v1/oauth2/@me")
            return Response.json(fluxerOAuthMe({ clientId, user: { id: userId, username: "Test member" } }))
        if (url === "https://fluxer.com/api/v1/users/@me/guilds?limit=100")
            return Response.json([
                fluxerGuild({ id: "10", name: "Test server", icon: null, owner_id: "99", permissions: "32" }),
            ])
        throw new Error(`Unexpected request to ${url}`)
    }
    const admittedHosted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    assert.equal(admittedHosted.user.id, "20")
    clearFluxerApiCache()
    // The exact https://api.fluxer.app/.well-known/fluxer redirect is still allowed
    fetchHandler = async (input) => {
        const url = String(input)
        if (url === "https://fluxer.com/.well-known/fluxer")
            return new Response(null, {
                status: 308,
                headers: { Location: "https://api.fluxer.app/.well-known/fluxer" },
            })
        if (url === "https://api.fluxer.app/.well-known/fluxer")
            return Response.json(fluxerDiscovery("https://api.fluxer.app/"))
        if (url === "https://api.fluxer.app/v1/oauth2/@me")
            return Response.json(fluxerOAuthMe({ clientId, user: { id: userId, username: "Test member" } }))
        if (url === "https://api.fluxer.app/v1/users/@me/guilds?limit=100")
            return Response.json([
                fluxerGuild({ id: "10", name: "Test server", icon: null, owner_id: "99", permissions: "32" }),
            ])
        throw new Error(`Unexpected request to ${url}`)
    }
    const admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    assert.equal(admitted.user.id, "20")
})

test("Session access tokens encrypt at rest with AES-256-GCM, isolate secrets, scope client tokens and fail closed", async () => {
    const keyA = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
    const keyB = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210"
    const secretRows = (t: ReturnType<typeof backend>) =>
        t.run((ctx) => ctx.db.query("dashboardSessionSecrets").collect())
    let customFetch: FetchHandler | undefined
    activeFetch = (input, init) => (customFetch ? customFetch(input, init) : defaultFetch(input, init))
    const t = backend()

    // Missing or malformed encryption key fails closed with 503
    setTestEnv({ NEONFLUX_SESSION_ENCRYPTION_KEY: undefined })
    await assert.rejects(t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }), status(503))
    setTestEnv({ NEONFLUX_SESSION_ENCRYPTION_KEY: "not-64-hex-chars" })
    await assert.rejects(t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }), status(503))

    // A legacy plaintext row left on dashboardSessions migrates into encrypted dashboardSessionSecrets on read
    const legacyToken = "1".repeat(64)
    const legacyHash = Buffer.from(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(legacyToken)),
    ).toString("hex")
    await t.run(async (ctx) => {
        await ctx.db.insert("dashboardSessions", {
            tokenHash: legacyHash,
            accessToken: "synthetic-provider-token",
            userId: "20",
            userName: "Test member",
            servers: [{ id: "10", name: "Test server" }],
            memberServers: [],
            expiresAt: Date.now() + 300_000,
            idleAt: Date.now() + 86_400_000,
            lifetimeAt: Date.now() + 86_400_000,
        })
    })
    setTestEnv({ NEONFLUX_SESSION_ENCRYPTION_KEY: keyA })
    const migrated = await t.action(api.dashboard.refresh, { sessionToken: legacyToken })
    assert.equal(migrated.user.id, "20")
    assert.equal((await sessionRows(t))[0]!.accessToken, undefined)
    const legacySecret = (await secretRows(t))[0]!
    assert.ok(legacySecret.accessToken.startsWith("aes-gcm:v1:"))
    assert.ok(!legacySecret.accessToken.includes("synthetic-provider-token"))

    // New admissions encrypt with fresh random IVs inside dashboardSessionSecrets and keep dashboardSessions token-free
    const first = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    const second = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    assert.ok(first.clientToken && first.clientToken !== first.sessionToken)
    const rows = await sessionRows(t)
    const secrets = await secretRows(t)
    assert.equal(rows.length, 3)
    assert.equal(secrets.length, 3)
    for (const row of rows) assert.equal(row.accessToken, undefined)
    for (const row of secrets) {
        assert.ok(row.accessToken.startsWith("aes-gcm:v1:"))
        assert.ok(!row.accessToken.includes("synthetic-provider-token"))
    }
    assert.notEqual(secrets[1]!.accessToken, secrets[2]!.accessToken)

    // Scoped browser clientToken works for dashboard reads and writes, but cannot refresh, rotate or log out
    const general = await t.query(api.dashboardViews.general, { sessionToken: first.clientToken!, serverId: "10" })
    assert.equal(general.serverId, "10")
    assert.equal((await saveGeneral(t, { sessionToken: first.clientToken!, serverId: "10" })).saved, true)
    await assert.rejects(t.action(api.dashboard.refresh, { sessionToken: first.clientToken! }), status(401))
    await assert.rejects(
        t.action(api.dashboard.rotate, { sessionToken: first.clientToken!, accessToken: "synthetic-provider-token" }),
        status(401),
    )
    await assert.rejects(t.mutation(api.dashboard.logout, { sessionToken: first.clientToken! }), status(401))
    // Refresh returns the scoped client token rather than echoing the cookie sessionToken
    const refreshed = await t.action(api.dashboard.refresh, { sessionToken: first.sessionToken })
    assert.equal(refreshed.sessionToken, refreshed.clientToken)
    assert.notEqual(refreshed.sessionToken, first.sessionToken)

    // Rotation stores a new encrypted ciphertext in dashboardSessionSecrets without touching dashboardSessions
    const seenTokens: string[] = []
    customFetch = async (input, init) => {
        const url = String(input)
        if (url === "https://fluxer.com/.well-known/fluxer") return Response.json(fluxerDiscovery())
        const auth = new Headers(init?.headers).get("Authorization") ?? ""
        seenTokens.push(auth)
        if (url.endsWith("/v1/oauth2/@me"))
            return Response.json(fluxerOAuthMe({ clientId, user: { id: userId, username: "Test member" } }))
        if (url.endsWith("/v1/users/@me/guilds?limit=100"))
            return Response.json([
                fluxerGuild({ id: "10", name: "Test server", icon: null, owner_id: "99", permissions: "32" }),
            ])
        throw new Error(`Unexpected request to ${url}`)
    }
    const firstSecretBefore = (await secretRows(t)).find((row) => row.sessionId === rows[1]!._id)!.accessToken
    await t.action(api.dashboard.rotate, {
        sessionToken: first.sessionToken,
        accessToken: "synthetic-rotated-secret-token",
    })
    const firstSecretAfter = (await secretRows(t)).find((row) => row.sessionId === rows[1]!._id)!.accessToken
    assert.ok(firstSecretAfter.startsWith("aes-gcm:v1:"))
    assert.notEqual(firstSecretAfter, firstSecretBefore)
    assert.ok(!firstSecretAfter.includes("synthetic-rotated-secret-token"))
    assert.equal((await sessionRows(t)).find((row) => row._id === rows[1]!._id)!.accessToken, undefined)
    seenTokens.length = 0
    await t.action(api.dashboard.refresh, { sessionToken: first.sessionToken })
    assert.ok(seenTokens.every((header) => header === "Bearer synthetic-rotated-secret-token"))

    // Swapping ciphertext into another session secret fails AAD binding (tokenHash mismatch) with 401
    const secondSecret = (await secretRows(t)).find((row) => row.sessionId === rows[2]!._id)!
    await t.run(async (ctx) => {
        await ctx.db.patch(secondSecret._id, { accessToken: firstSecretAfter })
    })
    await assert.rejects(t.action(api.dashboard.refresh, { sessionToken: second.sessionToken }), status(401))

    // Truncated or tampered ciphertext fails with 401
    await t.run(async (ctx) => {
        await ctx.db.patch(secondSecret._id, { accessToken: "aes-gcm:v1:AAAA" })
    })
    await assert.rejects(t.action(api.dashboard.refresh, { sessionToken: second.sessionToken }), status(401))

    // Wrong key fails with 401
    setTestEnv({ NEONFLUX_SESSION_ENCRYPTION_KEY: keyB })
    await assert.rejects(t.action(api.dashboard.refresh, { sessionToken: first.sessionToken }), status(401))

    // Missing key or malformed key fails closed with 503 on refresh too
    setTestEnv({ NEONFLUX_SESSION_ENCRYPTION_KEY: undefined })
    await assert.rejects(t.action(api.dashboard.refresh, { sessionToken: first.sessionToken }), status(503))
    setTestEnv({ NEONFLUX_SESSION_ENCRYPTION_KEY: "not-64-hex-chars" })
    await assert.rejects(t.action(api.dashboard.refresh, { sessionToken: first.sessionToken }), status(503))
})

test("Dashboard role panel-retire, panel-delete and autorole-retire require adminAuthorized, allow configured withdrawals and expose open withdrawals in roles view", async () => {
    const clock = sessionClock(),
        t = backend()
    const { sessionToken } = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    const now = Date.now()
    // Seed a reaction panel + an open withdrawal to verify dashboardViews.roles exposes withdrawals
    await t.run(async (ctx) => {
        await ctx.db.insert("rolePanels", {
            serverId: "10",
            name: "colors",
            kind: "reaction",
            revision: 1,
            enabled: true,
            exclusive: false,
            mappings: [{ emoji: "✅", roleId: "40", prerequisiteRoleIds: [], exclusionRoleIds: [] }],
            withdrawing: false,
        })
        await ctx.db.insert("roleWithdrawals", {
            serverId: "10",
            consumerKey: "panel:colors:1",
            step: 1,
            status: "blocked",
            deletePanel: false,
            createdAt: now,
        })
    })
    const view = await t.query(api.dashboardViews.roles, { sessionToken, serverId: "10" })
    assert.equal(view.roles.withdrawals?.length, 1)
    assert.equal(view.roles.withdrawals?.[0]?.panelName, "colors")
    assert.equal(view.roles.withdrawals?.[0]?.status, "blocked")

    // Queue panel-retire
    const queued = await t.action(api.dashboardRoles.queue, {
        sessionToken,
        serverId: "10",
        section: "reaction",
        requestId: "00000000-0000-4000-8000-000000000201",
        expectedRevision: view.roles.revision,
        operation: { type: "panel-retire", name: "colors" },
    })
    assert.equal(queued.queued, true)
    assert(queued.jobId)

    // Execute without adminAuthorized is refused with 403
    await assert.rejects(
        t.mutation(internal.dashboardRoles.execute, {
            request: {
                serverId: "10",
                originServerId: "10",
                jobId: queued.jobId,
                actorId: "20",
                managerAuthorized: true,
                adminAuthorized: false,
                observedAt: now,
                roles: [],
            },
        }),
        status(403),
    )

    // Execute with adminAuthorized transitions to configured
    const configured = await t.mutation(internal.dashboardRoles.execute, {
        request: {
            serverId: "10",
            originServerId: "10",
            jobId: queued.jobId,
            actorId: "20",
            managerAuthorized: true,
            adminAuthorized: true,
            observedAt: now,
            roles: [],
        },
    })
    assert.equal(configured.job.state, "configured")

    const administrator = {
        originServerId: "10",
        userId: "20",
        roleIds: [],
        isOwner: false,
        isAdministrator: true,
        nativePermissionAuthorized: true,
    }
    // While configured, roles.manage withdraw is NOT blocked by overlapping active dashboard job check
    const withdrawn = await t.mutation(internal.roles.manage, {
        request: {
            serverId: "10",
            messageId: "5001",
            createdAt: now,
            actor: administrator,
            operation: { type: "withdraw", name: "colors", revision: 1 },
        },
    })
    assert.equal(withdrawn.duplicate, false)
    assert.equal(withdrawn.type, "withdrawal")
    assert(!withdrawn.duplicate && withdrawn.type === "withdrawal")

    // A removal of many members outlasts any other change. Its request stays open as long as another step comes
    const jobId = queued.jobId as Id<"dashboardRoleJobs">,
        state = async () => (await t.run((ctx) => ctx.db.get(jobId)))!.state
    for (let step = 1; step <= 4; step++) {
        clock.now += 90000
        await t.mutation(internal.roles.manage, {
            request: {
                serverId: "10",
                messageId: "5001",
                createdAt: now,
                actor: administrator,
                operation: {
                    type: "withdraw-next",
                    withdrawalId: withdrawn.withdrawal.withdrawalId,
                    expectedStep: withdrawn.withdrawal.step + step - 1,
                },
            },
        })
        await t.mutation(internal.dashboardRoles.expire, { id: jobId })
        assert.equal(await state(), "configured")
    }
    // Between two parts of a long removal other role work goes first, and the bot says how far it is
    await t.mutation(internal.dashboardRoles.progress, { request: { serverId: "10", jobId, done: 500 } })
    clock.now += 500000
    await t.mutation(internal.dashboardRoles.expire, { id: jobId })
    assert.equal(await state(), "configured")
    assert.equal((await t.run((ctx) => ctx.db.get(jobId)))!.done, 500)
    // Without another word the bot stopped, and a removal it finishes later still counts
    clock.now += 121000
    await t.mutation(internal.dashboardRoles.expire, { id: jobId })
    assert.equal(await state(), "failed")

    // Completing the withdrawal job marks it applied
    const completed = await t.mutation(internal.dashboardRoles.complete, {
        request: { serverId: "10", jobId: queued.jobId },
    })
    assert.equal(completed.job.state, "applied")
})

test("verifiedManager preserves multi-server sessions on single-server permission loss, skips Fluxer on out-of-scope IDs and revokes on identity change", async () => {
    setTestEnv({ NEONFLUX_SERVER_ID: undefined, NEONFLUX_SERVER_MODE: "multi" })
    let manageSecond = "32"
    let providerCalls = 0
    activeFetch = async (input, init) => {
        providerCalls++
        const url = String(input)
        if (url.endsWith("/v1/users/@me/guilds?limit=100"))
            return Response.json([
                fluxerGuild({ id: "10", name: "First server", icon: null, owner_id: "99", permissions: "32" }),
                fluxerGuild({ id: "12", name: "Second server", icon: null, owner_id: "99", permissions: manageSecond }),
            ])
        return defaultFetch(input, init)
    }
    const t = backend()
    for (const serverId of ["10", "12"]) assert.equal((await installation(t, "join", serverId)).status, 200)
    const admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })

    // Malformed serverId fails before calling Fluxer and leaves session intact
    providerCalls = 0
    await assert.rejects(saveGeneral(t, { sessionToken: admitted.sessionToken, serverId: "not-a-server" }), status(403))
    assert.equal(providerCalls, 0)

    // Losing Manage community on server 12 drops 12 from the session without revoking access to server 10
    manageSecond = "0"
    await assert.rejects(
        saveGeneral(t, { sessionToken: admitted.sessionToken, serverId: "12" }),
        (error: unknown) =>
            error instanceof ConvexError &&
            (error.data as { status?: number; error?: string }).status === 403 &&
            (error.data as { error?: string }).error === "Manage community permission required",
    )
    assert.equal((await sessionRows(t)).length, 1)
    assert.deepEqual(
        (await sessionRows(t))[0]!.servers.map((server) => server.id),
        ["10"],
    )
    assert.equal(
        (await t.query(api.dashboardViews.general, { sessionToken: admitted.sessionToken, serverId: "10" })).serverId,
        "10",
    )
    await assert.rejects(
        t.query(api.dashboardViews.general, { sessionToken: admitted.sessionToken, serverId: "12" }),
        status(403),
    )

    // Identity mismatch still revokes the session
    userId = "999"
    await assert.rejects(saveGeneral(t, { sessionToken: admitted.sessionToken, serverId: "10" }), status(403))
    assert.equal((await sessionRows(t)).length, 0)

    // Single-mode out-of-scope serverId also fails before calling Fluxer
    userId = "20"
    setTestEnv({ NEONFLUX_SERVER_MODE: undefined, NEONFLUX_SERVER_ID: "10" })
    const single = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    providerCalls = 0
    await assert.rejects(saveGeneral(t, { sessionToken: single.sessionToken, serverId: "12" }), status(403))
    assert.equal(providerCalls, 0)
    assert.equal((await sessionRows(t)).length, 1)
})

test("Discovery caches for 15 minutes, discovery errors return 503 without revoking sessions, and provider 401 vs 403 stay distinct", async () => {
    const clock = sessionClock()
    let discoveryCalls = 0
    let discoveryStatus = 200
    let oauthStatus = 200
    let oauthCode: string | undefined
    activeFetch = async (input, init) => {
        const url = String(input)
        if (url === "https://fluxer.com/.well-known/fluxer") {
            discoveryCalls++
            if (discoveryStatus !== 200) return new Response("error", { status: discoveryStatus })
            return Response.json(fluxerDiscovery())
        }
        if (url.endsWith("/v1/oauth2/@me") && oauthStatus !== 200)
            return oauthCode
                ? Response.json({ code: oauthCode, message: "Refused" }, { status: oauthStatus })
                : new Response("<html>Blocked</html>", { status: oauthStatus })
        return defaultFetch(input, init)
    }
    const t = backend()
    const admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    assert.equal(discoveryCalls, 1)

    // Repeated calls within 15 minutes reuse cached discovery
    await t.action(api.dashboard.refresh, { sessionToken: admitted.sessionToken })
    clock.now += 14 * 60 * 1000
    await t.action(api.dashboard.refresh, { sessionToken: admitted.sessionToken })
    assert.equal(discoveryCalls, 1)

    // After 15 minutes, discovery refreshes. HTTP 403/401 on discovery returns 503 and does not revoke the session
    clock.now += 2 * 60 * 1000
    discoveryStatus = 403
    await assert.rejects(t.action(api.dashboard.refresh, { sessionToken: admitted.sessionToken }), status(503))
    assert.equal(discoveryCalls, 2)
    assert.equal((await sessionRows(t)).length, 1)

    discoveryStatus = 200
    await t.action(api.dashboard.refresh, { sessionToken: admitted.sessionToken })
    assert.equal(discoveryCalls, 3)

    // Authenticated provider HTTP 401 returns 401 ("Sign in again")
    oauthStatus = 401
    await assert.rejects(
        t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }),
        (error: unknown) =>
            error instanceof ConvexError &&
            (error.data as { status?: number; error?: string }).status === 401 &&
            (error.data as { error?: string }).error === "Sign in again",
    )
    // A network in front of Fluxer blocks with a 403 of its own, which must not sign anyone out
    oauthStatus = 403
    await assert.rejects(t.action(api.dashboard.refresh, { sessionToken: admitted.sessionToken }), status(503))
    assert.equal((await sessionRows(t)).length, 1)
    oauthCode = "MISSING_ACCESS"
    await assert.rejects(t.action(api.dashboard.refresh, { sessionToken: admitted.sessionToken }), status(403))
    assert.equal((await sessionRows(t)).length, 0)
})

test("admit and refresh expose custom Fluxer user avatars, static default avatars and reject malformed hashes", async () => {
    let providerAvatar: unknown = "a_userhash123"
    let hasAvatarField = true
    activeFetch = async (input, init) => {
        const url = String(input)
        if (url.endsWith("/v1/oauth2/@me"))
            return Response.json(
                fluxerOAuthMe({
                    clientId,
                    user: {
                        id: userId,
                        username: "Test member",
                        ...(hasAvatarField ? { avatar: providerAvatar } : { omitAvatar: true }),
                    },
                }),
            )
        return defaultFetch(input, init)
    }

    const t = backend()
    const admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    const customUrl = "https://fluxerusercontent.com/avatars/20/a_userhash123.webp?size=128&animated=false"
    assert.deepEqual(admitted.user, { id: "20", name: "Test member", avatar: customUrl })
    assert.equal((await sessionRows(t))[0]!.userAvatar, customUrl)

    // Null avatar uses Fluxer's static default user avatar modulo 6 and patches the session row on refresh
    providerAvatar = null
    const defaulted = await t.action(api.dashboard.refresh, { sessionToken: admitted.sessionToken })
    assert.deepEqual(defaulted.user, {
        id: "20",
        name: "Test member",
        avatar: "https://fluxerstatic.com/avatars/2.png",
    })
    assert.equal((await sessionRows(t))[0]!.userAvatar, "https://fluxerstatic.com/avatars/2.png")

    // Malformed string avatar hashes resolve to null without throwing or leaking unsafe paths
    for (const badHash of ["a_", "../evil", "", "a".repeat(129), "bad-hash!"]) {
        providerAvatar = badHash
        const refreshed = await t.action(api.dashboard.refresh, { sessionToken: admitted.sessionToken })
        assert.deepEqual(refreshed.user, { id: "20", name: "Test member", avatar: null })
        assert.equal((await sessionRows(t))[0]!.userAvatar, null)
    }

    // Non-string/non-null avatar fields or omitted avatar violate Fluxer's wire contract and fail with 503 without revoking the session
    for (const badWireValue of [123, {}]) {
        providerAvatar = badWireValue
        await assert.rejects(t.action(api.dashboard.refresh, { sessionToken: admitted.sessionToken }), status(503))
    }
    hasAvatarField = false
    await assert.rejects(t.action(api.dashboard.refresh, { sessionToken: admitted.sessionToken }), status(503))
    assert.equal((await sessionRows(t)).length, 1)
    hasAvatarField = true

    // Large 64-bit snowflake user IDs keep BigInt precision for default avatars
    userId = "1234567890123456789"
    providerAvatar = null
    const bigIdSession = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    assert.deepEqual(bigIdSession.user, {
        id: "1234567890123456789",
        name: "Test member",
        avatar: `https://fluxerstatic.com/avatars/${BigInt("1234567890123456789") % 6n}.png`,
    })

    // Legacy stored session rows without userAvatar keep the exact { id, name } shape without an avatar key
    const storedRow = (await sessionRows(t)).find((row) => row.userId === "20")!
    await t.run(async (ctx) => {
        await ctx.db.patch(storedRow._id, { userAvatar: undefined })
    })
    const legacyPeek = await t.query(api.dashboard.peekSession, { sessionToken: admitted.sessionToken })
    assert.equal(legacyPeek.status, "active")
    assert.deepEqual(legacyPeek.session.user, { id: "20", name: "Test member" })
    assert.equal(Object.hasOwn(legacyPeek.session.user, "avatar"), false)
})

test("overview reports configured false only on untouched servers and true when any feature, setting or saved config exists", async () => {
    const readOverview = async (setup?: (t: ReturnType<typeof backend>, sessionToken: string) => Promise<void>) => {
        const t = backend()
        const admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
        if (setup) await setup(t, admitted.sessionToken)
        return t.query(api.dashboardViews.overview, { sessionToken: admitted.sessionToken, serverId: "10" })
    }

    // Brand-new untouched server reports configured: false
    const fresh = await readOverview()
    assert.equal(fresh.configured, false)
    assert.equal(
        fresh.sections.every((section) => section.state === "off"),
        true,
    )

    // Non-setting audit records and untouched default generalSettings keep configured: false
    const nonConfig = await readOverview(async (t) => {
        await t.run(async (ctx) => {
            await ctx.db.insert("generalSettings", {
                serverId: "10",
                prefix: "!",
                replyStyle: "embed",
                revision: 0,
                updatedAt: 1,
                updatedBy: "20",
            })
            await ctx.db.insert("analyticsSettings", {
                serverId: "10",
                enabled: false,
                revision: 0,
                updatedAt: 1,
                updatedBy: "20",
            })
            await metadataState(ctx, "10")
            await ctx.db.insert("roleSettings", {
                serverId: "10",
                config: defaultRolesSettings(),
                dashboardRevision: 0,
                nextPanelRevision: 1,
            })
            await ctx.db.insert("auditLogEntries", {
                serverId: "10",
                kind: "member-data-deleted",
                source: "chat",
                actorId: "30",
                feature: "member-data",
                setting: "delete",
                summary: "Deleted member data",
                createdAt: 1,
                expiresAt: Date.now() + 86400000,
            })
            await ctx.db.insert("backupPlans", {
                serverId: "10",
                ownerId: "99",
                provider: "fluxer",
                backupId: "b1",
                archiveDigest: "d1",
                manifestDigest: "m1",
                planHash: "p1",
                revision: 1,
                createdAt: 1,
                expiresAt: Date.now() + 86400000,
                itemCount: 0,
                counts: { create: 0, update: 0, delete: 0, skip: 0, blocked: 0 },
                gain: { items: 0, bits: "0", switches: 0 },
                match: false,
                forgotten: false,
            })
        })
    })
    assert.equal(nonConfig.configured, false)

    // Enabling a feature marks the server configured through the fast sections path
    const enabledFeature = await readOverview(async (t) => {
        await t.run(async (ctx) => {
            await ctx.db.insert("responseSettings", { serverId: "10", customEnabled: true, autoEnabled: false })
        })
    })
    assert.equal(enabledFeature.configured, true)
    assert.equal(
        enabledFeature.sections.some((section) => section.state !== "off"),
        true,
    )

    // Each non-toggle configuration artifact marks configured: true even with all 42 feature switches off
    const offToggleCases: Array<[string, (t: ReturnType<typeof backend>, sessionToken: string) => Promise<void>]> = [
        [
            "saved general prefix",
            async (t, sessionToken) => {
                await t.action(api.dashboard.save, {
                    sessionToken,
                    serverId: "10",
                    section: "general",
                    expectedRevision: 0,
                    prefix: "?",
                })
            },
        ],
        [
            "generalSettings row with revision > 0",
            async (t) => {
                await t.run(async (ctx) => {
                    await ctx.db.insert("generalSettings", {
                        serverId: "10",
                        prefix: "!",
                        revision: 1,
                        updatedAt: 1,
                        updatedBy: "20",
                    })
                })
            },
        ],
        [
            "saved publishingDrafts row",
            async (t) => {
                await t.run(async (ctx) => {
                    await ctx.db.insert("publishingDrafts", {
                        serverId: "10",
                        kind: "draft",
                        name: "welcome",
                        revision: 1,
                        content: { content: "Hello" },
                        canonicalContent: { content: "Hello" },
                        createdAt: 1,
                        updatedAt: 1,
                    })
                })
            },
        ],
        [
            "saved automodRules row",
            async (t) => {
                await t.run(async (ctx) => {
                    await ctx.db.insert("automodRules", {
                        serverId: "10",
                        name: "spam",
                        rule: {
                            name: "spam",
                            type: "spam",
                            enabled: true,
                            priority: 1,
                            action: "delete",
                            threshold: 5,
                            windowSeconds: 10,
                            durationSeconds: 0,
                            patterns: [],
                            domainMode: "block",
                            channelIds: [],
                            exemptChannelIds: [],
                            exemptRoleIds: [],
                        },
                    })
                })
            },
        ],
        [
            "saved responseDefinitions row",
            async (t) => {
                await t.run(async (ctx) => {
                    await ctx.db.insert("responseDefinitions", {
                        serverId: "10",
                        kind: "custom",
                        name: "faq",
                        reply: { type: "text", text: "Answer" },
                        channelIds: [],
                        roleIds: [],
                        cooldownSeconds: 0,
                        priority: 0,
                        enabled: true,
                        createdAt: 1,
                        updatedAt: 1,
                    })
                })
            },
        ],
        [
            "saved rolePanels row",
            async (t) => {
                await t.run(async (ctx) => {
                    await ctx.db.insert("rolePanels", {
                        serverId: "10",
                        name: "colors",
                        kind: "reaction",
                        revision: 1,
                        enabled: true,
                        exclusive: false,
                        mappings: [],
                        withdrawing: false,
                    })
                })
            },
        ],
        [
            "saved ticketCategories row",
            async (t) => {
                await t.run(async (ctx) => {
                    await ctx.db.insert("ticketCategories", {
                        serverId: "10",
                        config: {
                            name: "support",
                            revision: 1,
                            enabled: true,
                            visibility: "private",
                            description: "General help",
                            parentId: null,
                            supportRoleIds: [],
                            questions: [],
                            cannedReplies: [],
                        },
                    })
                })
            },
        ],
        [
            "saved cleanupPolicies row",
            async (t) => {
                await t.run(async (ctx) => {
                    await ctx.db.insert("cleanupPolicies", {
                        serverId: "10",
                        channelId: "50",
                        revision: 1,
                        enabled: false,
                        ageMs: 3600000,
                        ownerId: "20",
                        excludedAuthorIds: [],
                        excludedMessageIds: [],
                        nextCheckAt: 1,
                    })
                })
            },
        ],
        [
            "setting auditLogEntries row",
            async (t) => {
                await t.run(async (ctx) => {
                    await ctx.db.insert("auditLogEntries", {
                        serverId: "10",
                        kind: "setting",
                        source: "dashboard",
                        actorId: "20",
                        feature: "structure",
                        setting: "channel",
                        summary: "Updated channel layout",
                        createdAt: 1,
                        expiresAt: Date.now() + 86400000,
                    })
                })
            },
        ],
        [
            "confirmed backupPlans row",
            async (t) => {
                await t.run(async (ctx) => {
                    await ctx.db.insert("backupPlans", {
                        serverId: "10",
                        ownerId: "99",
                        provider: "fluxer",
                        backupId: "b2",
                        archiveDigest: "d2",
                        manifestDigest: "m2",
                        planHash: "p2",
                        revision: 1,
                        createdAt: 1,
                        expiresAt: Date.now() + 86400000,
                        confirmedAt: 2,
                        itemCount: 0,
                        counts: { create: 0, update: 0, delete: 0, skip: 0, blocked: 0 },
                        gain: { items: 0, bits: "0", switches: 0 },
                        match: false,
                        forgotten: false,
                    })
                })
            },
        ],
        [
            "analyticsSettings row with revision > 0 and no audit log",
            async (t) => {
                await t.run(async (ctx) => {
                    await ctx.db.insert("analyticsSettings", {
                        serverId: "10",
                        enabled: false,
                        revision: 1,
                        updatedAt: 1,
                        updatedBy: "20",
                    })
                })
            },
        ],
        [
            "metadataLogSettings row with configRevision > 0 and no audit log",
            async (t) => {
                await t.run(async (ctx) => {
                    const row = await metadataState(ctx, "10")
                    await ctx.db.patch(row._id, { configRevision: 1 })
                })
            },
        ],
        [
            "roleSettings row with dashboardRevision > 0 and no audit log",
            async (t) => {
                await t.run(async (ctx) => {
                    await ctx.db.insert("roleSettings", {
                        serverId: "10",
                        config: defaultRolesSettings(),
                        dashboardRevision: 1,
                        nextPanelRevision: 1,
                    })
                })
            },
        ],
    ]

    for (const [label, setup] of offToggleCases) {
        const result = await readOverview(setup)
        assert.equal(
            // Publishing has no switch, so it counts as in use from its first draft or template
            result.sections.every(
                (section) =>
                    section.state === "off" || (section.id === "publishing" && label.includes("publishingDrafts")),
            ),
            true,
            `${label} should keep all 42 feature toggles off`,
        )
        assert.equal(result.configured, true, `${label} should mark server configured`)
    }
})

test("verifyProvider fetches oauth2/@me and guild page 1 in parallel, paginates later pages sequentially, and preserves @me error precedence", async () => {
    setTestEnv({ NEONFLUX_SERVER_ID: undefined, NEONFLUX_SERVER_MODE: "multi" })
    const started: string[] = []
    let releaseAuth!: () => void
    let releaseGuilds!: () => void
    const authGate = new Promise<void>((resolve) => {
        releaseAuth = resolve
    })
    const guildsGate = new Promise<void>((resolve) => {
        releaseGuilds = resolve
    })
    const pageOne = Array.from({ length: 100 }, (_, index) =>
        fluxerGuild({
            id: String(100 + index),
            name: `Server ${index}`,
            icon: index === 0 ? "first_icon" : null,
            owner_id: "99",
            permissions: index === 0 ? "32" : "0",
        }),
    )
    let pageTwoStartedBeforePageOne = false
    let pageOneDone = false
    activeFetch = async (input) => {
        const url = String(input)
        if (url === "https://fluxer.com/.well-known/fluxer") return Response.json(fluxerDiscovery())
        if (url.endsWith("/v1/oauth2/@me")) {
            started.push("auth")
            if (started.includes("guilds")) {
                releaseAuth()
                releaseGuilds()
            }
            await authGate
            return Response.json(fluxerOAuthMe({ clientId, user: { id: userId, username: "Parallel user" } }))
        }
        if (url.endsWith("/v1/users/@me/guilds?limit=100")) {
            started.push("guilds")
            if (started.includes("auth")) {
                releaseAuth()
                releaseGuilds()
            }
            await guildsGate
            pageOneDone = true
            return Response.json(pageOne)
        }
        const parsed = new URL(url)
        if (
            parsed.pathname.endsWith("/v1/users/@me/guilds") &&
            parsed.searchParams.get("limit") === "100" &&
            parsed.searchParams.get("after") === "199"
        ) {
            started.push("guilds-page-2")
            if (!pageOneDone) pageTwoStartedBeforePageOne = true
            return Response.json([
                fluxerGuild({ id: "250", name: "Page two", icon: "p2", owner_id: "20", permissions: "0" }),
            ])
        }
        throw new Error(`Unexpected route: ${url}`)
    }
    const t = backend()
    for (const serverId of ["100", "250"]) assert.equal((await installation(t, "join", serverId)).status, 200)
    const admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    assert.deepEqual(started.slice(0, 2).sort(), ["auth", "guilds"])
    assert.equal(started[2], "guilds-page-2")
    assert.equal(pageTwoStartedBeforePageOne, false)
    assert.deepEqual(
        admitted.servers.map((server) => server.id),
        ["100", "250"],
    )

    // When @me fails with OAUTH_CLIENT_MISMATCH or 401 while /guilds rejects with 503 first, @me error still wins cleanly
    let releaseSlowAuth!: () => void
    let authPayload: Response = Response.json(
        fluxerOAuthMe({ clientId: "999", user: { id: userId, username: "Wrong app" } }),
    )
    activeFetch = async (input) => {
        const url = String(input)
        if (url === "https://fluxer.com/.well-known/fluxer") return Response.json(fluxerDiscovery())
        if (url.endsWith("/v1/oauth2/@me")) {
            await new Promise<void>((resolve) => {
                releaseSlowAuth = resolve
            })
            return authPayload.clone()
        }
        if (url.endsWith("/v1/users/@me/guilds?limit=100")) {
            queueMicrotask(() => releaseSlowAuth())
            return new Response("unavailable", { status: 503 })
        }
        throw new Error(`Unexpected route: ${url}`)
    }
    await assert.rejects(
        t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }),
        (error: unknown) =>
            error instanceof ConvexError &&
            (error.data as { status?: number; code?: string }).status === 403 &&
            (error.data as { code?: string }).code === "OAUTH_CLIENT_MISMATCH",
    )

    authPayload = new Response("unauthorized", { status: 401 })
    await assert.rejects(t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }), status(401))

    authPayload = Response.json(
        fluxerOAuthMe({ clientId, scopes: ["identify"], user: { id: userId, username: "Missing scope" } }),
    )
    await assert.rejects(t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" }), status(403))
})

test("peekSession returns read-only clientToken with icons without calling Fluxer, rejects clientTokens, and handles stale/invalid states", async () => {
    setTestEnv({ NEONFLUX_SERVER_ID: undefined, NEONFLUX_SERVER_MODE: "multi" })
    const clock = sessionClock()
    let providerCalls = 0
    activeFetch = async (input, init) => {
        providerCalls++
        const url = String(input)
        if (url.endsWith("/v1/oauth2/@me"))
            return Response.json(
                fluxerOAuthMe({ clientId, user: { id: userId, username: "Peek user", avatar: "u_hash" } }),
            )
        if (url.endsWith("/v1/users/@me/guilds?limit=100"))
            return Response.json([
                fluxerGuild({ id: "10", name: "Managed Alpha", icon: "icon_alpha", owner_id: "99", permissions: "32" }),
                fluxerGuild({ id: "12", name: "Member Beta", icon: "icon_beta", owner_id: "99", permissions: "0" }),
            ])
        return defaultFetch(input, init)
    }
    const t = backend()
    for (const serverId of ["10", "12"]) assert.equal((await installation(t, "join", serverId)).status, 200)
    await t.run(async (ctx) => {
        await ctx.db.insert("rolePickerSettings", { serverId: "12", enabled: true, menus: [] })
    })
    const admitted = await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    assert.ok(admitted.clientToken)

    // Active peek reads purely from Convex, never calls Fluxer, and returns a scoped clientToken (never cookie token)
    providerCalls = 0
    const active = await t.query(api.dashboard.peekSession, { sessionToken: admitted.sessionToken })
    assert.equal(providerCalls, 0)
    assert.equal(active.status, "active")
    assert.equal(active.leaseRemainingMs, 300_000)
    assert.equal(active.session.leaseRemainingMs, 300_000)
    assert.equal(active.session.sessionToken, active.session.clientToken)
    assert.notEqual(active.session.sessionToken, admitted.sessionToken)
    assert.ok(active.session.clientToken!.includes("."))
    assert.deepEqual(active.session.user, {
        id: "20",
        name: "Peek user",
        avatar: "https://fluxerusercontent.com/avatars/20/u_hash.webp?size=128&animated=false",
    })
    assert.equal(active.session.mode, "multi")
    assert.equal(active.session.expiresAt, admitted.expiresAt)
    assert.deepEqual(active.session.servers, [
        {
            id: "10",
            name: "Managed Alpha",
            icon: "https://fluxerusercontent.com/icons/10/icon_alpha.webp?size=128&animated=false",
        },
    ])
    assert.deepEqual(active.session.memberServers, [
        {
            id: "12",
            name: "Member Beta",
            icon: "https://fluxerusercontent.com/icons/12/icon_beta.webp?size=128&animated=false",
            features: ["rolepicker"],
        },
    ])
    // The minted clientToken works for live dashboard queries
    assert.equal(
        (await t.query(api.dashboardViews.general, { sessionToken: active.session.sessionToken, serverId: "10" }))
            .serverId,
        "10",
    )

    // Never accepts a dot-delimited clientToken or malformed/unknown cookie values
    assert.deepEqual(await t.query(api.dashboard.peekSession, { sessionToken: active.session.clientToken! }), {
        status: "invalid",
    })
    assert.deepEqual(await t.query(api.dashboard.peekSession, { sessionToken: "not-a-valid-token" }), {
        status: "invalid",
    })
    assert.deepEqual(await t.query(api.dashboard.peekSession, { sessionToken: "b".repeat(64) }), {
        status: "invalid",
    })

    // Legacy rows stored without icon fields remain compatible and normalize icon to null
    await t.run(async (ctx) => {
        const row = (await ctx.db.query("dashboardSessions").first())!
        await ctx.db.patch(row._id, {
            servers: [{ id: "10", name: "Legacy Alpha" }],
            memberServers: [{ id: "12", name: "Legacy Beta" }],
        })
    })
    const legacy = await t.query(api.dashboard.peekSession, { sessionToken: admitted.sessionToken })
    assert.equal(legacy.status, "active")
    assert.deepEqual(legacy.session.servers, [{ id: "10", name: "Legacy Alpha", icon: null }])
    assert.deepEqual(legacy.session.memberServers, [
        { id: "12", name: "Legacy Beta", icon: null, features: ["rolepicker"] },
    ])

    // Live removal of an installation drops the server from peekSession immediately
    assert.equal((await installation(t, "leave", "10")).status, 200)
    const afterLeave = await t.query(api.dashboard.peekSession, { sessionToken: admitted.sessionToken })
    assert.equal(afterLeave.status, "active")
    assert.deepEqual(afterLeave.session.servers, [])
    assert.equal((await installation(t, "join", "10")).status, 200)

    // 15s lease buffer: 15_001ms remaining is active with exact leaseRemainingMs, while <=15_000ms returns stale without revoking
    clock.now = admitted.expiresAt - 15_001
    const justInsideWindow = await t.query(api.dashboard.peekSession, { sessionToken: admitted.sessionToken })
    assert.equal(justInsideWindow.status, "active")
    assert.equal(justInsideWindow.leaseRemainingMs, 15_001)
    assert.equal(justInsideWindow.session.leaseRemainingMs, 15_001)
    clock.now = admitted.expiresAt - 15_000
    assert.deepEqual(await t.query(api.dashboard.peekSession, { sessionToken: admitted.sessionToken }), {
        status: "stale",
    })
    assert.equal((await sessionRows(t)).length, 1)
    assert.equal(providerCalls, 0)

    // When read access expires (expiresAt <= now), peekSession returns stale without revoking the session
    clock.now = admitted.expiresAt
    assert.deepEqual(await t.query(api.dashboard.peekSession, { sessionToken: admitted.sessionToken }), {
        status: "stale",
    })
    assert.equal((await sessionRows(t)).length, 1)
    assert.equal(providerCalls, 0)

    // Refresh still works after stale peek and reports full leaseRemainingMs
    const refreshed = await t.action(api.dashboard.refresh, { sessionToken: admitted.sessionToken })
    assert.equal(refreshed.expiresAt, clock.now + 300_000)
    assert.equal(refreshed.leaseRemainingMs, 300_000)

    // Past idleAt or lifetimeAt returns invalid without mutating
    const rowAfterRefresh = (await sessionRows(t))[0]!
    clock.now = rowAfterRefresh.idleAt!
    assert.deepEqual(await t.query(api.dashboard.peekSession, { sessionToken: admitted.sessionToken }), {
        status: "invalid",
    })
    clock.now = rowAfterRefresh.lifetimeAt
    assert.deepEqual(await t.query(api.dashboard.peekSession, { sessionToken: admitted.sessionToken }), {
        status: "invalid",
    })

    // Revoked session returns invalid
    clock.now = admitted.expiresAt - 1000
    await t.mutation(api.dashboard.logout, { sessionToken: admitted.sessionToken })
    assert.deepEqual(await t.query(api.dashboard.peekSession, { sessionToken: admitted.sessionToken }), {
        status: "invalid",
    })
})
