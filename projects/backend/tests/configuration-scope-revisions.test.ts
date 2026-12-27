import assert from "node:assert/strict"
import { api } from "../convex/_generated/api.js"
import { configurationScopes } from "../convex/configurationScope.ts"
import {
    MAX_SCOPE_FIELDS,
    deletedScopeKeys,
    readScopeFieldRevisions,
    recordScopeFieldRevisions,
    type FieldChangeSource,
} from "../convex/configurationScopeRevisions.ts"
import { convexBackend } from "./convex-backend.ts"
import { botCall } from "./bot-service.ts"
import { fluxerDiscovery, fluxerGuild, fluxerOAuthMe, scopedTest } from "./test-env.ts"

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
        "presets",
        "roles",
        "metadataLogs",
        "configurationReload",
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
const secret = "synthetic-scope-revisions-test-secret"
let clock = baseNow
let msgSeq = 5000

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
        msgSeq = 5000
        t.mock.timers.enable({ apis: ["setTimeout"] })
        t.mock.method(Date, "now", () => clock)
        t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
            const url = String(input)
            if (url === "https://fluxer.com/.well-known/fluxer") return Response.json(fluxerDiscovery())
            if (url.endsWith("/v1/oauth2/@me"))
                return Response.json(fluxerOAuthMe({ clientId: "30", user: { id: "20", username: "Alice" } }))
            if (url.endsWith("/v1/users/@me/guilds?limit=100"))
                return Response.json([
                    fluxerGuild({ id: "10", name: "Synthetic server", owner_id: "99", permissions: "32" }),
                ])
            throw new Error(`Unexpected synthetic provider request: ${url}`)
        })
    },
})

async function admit(backend: ReturnType<typeof convexBackend>) {
    const admitted = await backend.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    return { sessionToken: admitted.sessionToken, serverId: "10" }
}

const uuid = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`

test("Two follows that post into one channel are saved side by side, and removing one frees its own scope", () => {
    const channelId = "30",
        add = (key: object) => ({ type: "add", channelId, ...key })
    for (const [family, one, two] of [
        ["twitch", { twitchChannelId: "one" }, { twitchChannelId: "two" }],
        ["youtube", { youtubeChannelId: "UCone" }, { youtubeChannelId: "UCtwo" }],
        ["feeds", { provider: "epic", accountId: "games:de" }, { provider: "steam", accountId: "games:de" }],
    ] as const) {
        const [first, second] = [configurationScopes(family, add(one)), configurationScopes(family, add(two))]
        assert.equal(first.length, 1)
        assert.notDeepEqual(first, second)
        assert.deepEqual(configurationScopes(family, { type: "remove", ...one }), first)
        assert.deepEqual(deletedScopeKeys(family, { type: "remove", ...one }), first)
    }
    // Several stores followed in one step change each store's own scope
    const store = (provider: string, also?: string[]) =>
        configurationScopes("feeds", add({ provider, accountId: "games:de", ...(also ? { also } : {}) }))
    assert.deepEqual(store("epic", ["steam", "gog"]), [...store("epic"), ...store("steam"), ...store("gog")])
})

test("Phase 3: catches ABA toggles (A -> B -> A) in general and moderation via expectedFieldRevs with actor/source attribution", async () => {
    const backend = convexBackend(modules)
    const session = await admit(backend)

    // General ABA toggle: "!" (rev 0) -> "?" (rev 1 via chat) -> "!" (rev 2 via chat)
    const step1 = await botCall(backend, "/general/manage", {
        serverId: "10",
        originServerId: "10",
        actorId: "44",
        managerAuthorized: true,
        expectedRevision: 0,
        prefix: "?",
    })
    assert.equal(step1.status, 200)
    clock += 1000
    const step2 = await botCall(backend, "/general/manage", {
        serverId: "10",
        originServerId: "10",
        actorId: "44",
        managerAuthorized: true,
        expectedRevision: 1,
        prefix: "!",
    })
    assert.equal(step2.status, 200)

    // Snapshot exposes per-field metadata showing prefix rev=2 via chat
    const view = await backend.query(api.dashboardViews.general, session)
    assert.equal(view.prefix, "!")
    assert.equal(view.revision, 2)
    assert.deepEqual(view.fieldMeta?.prefix, {
        rev: 2,
        actorId: "44",
        source: "chat",
        at: clock,
    })

    // Client loaded at rev 0 (where prefix was "!") submits "$" with expectedBase { prefix: "!" } & expectedFieldRevs { prefix: 0 }
    // Even though current value ("!") === expectedBase ("!"), ABA toggle MUST be caught!
    const abaResult = await backend.action(api.dashboard.save, {
        ...session,
        section: "general",
        expectedRevision: 0,
        prefix: "$",
        replyStyle: "embed",
        expectedBase: { prefix: "!" },
        expectedFieldRevs: { prefix: 0 },
    })
    assert.equal(abaResult.saved, false)
    assert.equal(abaResult.conflict, true)
    assert.deepEqual(abaResult.conflicts, [
        {
            key: "prefix",
            currentValue: "!",
            aba: true,
            meta: { rev: 2, actorId: "44", source: "chat", at: clock },
        },
    ])

    // Moderation ABA toggle: appealsEnabled true (rev 0) -> false (rev 1) -> true (rev 2)
    const m1 = await backend.action(api.dashboardConfiguration.queue, {
        ...session,
        family: "moderation",
        expectedConfigRevision: 0,
        requestId: uuid(1),
        operation: { type: "settings", patch: { appealsEnabled: false } },
    })
    assert.equal(m1.applied, true)
    const m2 = await backend.action(api.dashboardConfiguration.queue, {
        ...session,
        family: "moderation",
        expectedConfigRevision: 1,
        requestId: uuid(2),
        operation: { type: "settings", patch: { appealsEnabled: true } },
    })
    assert.equal(m2.applied, true)

    const modSnap = await backend.query(api.dashboardConfiguration.snapshot, {
        ...session,
        family: "moderation",
    })
    assert.equal(modSnap.fieldMeta?.appealsEnabled?.rev, 2)
    assert.equal(modSnap.fieldMeta?.appealsEnabled?.source, "dashboard")
    assert.equal(modSnap.fieldMeta?.appealsEnabled?.actorName, "Alice")

    const modAba = await backend.action(api.dashboardConfiguration.queue, {
        ...session,
        family: "moderation",
        expectedConfigRevision: 0,
        requestId: uuid(3),
        operation: { type: "settings", patch: { appealsEnabled: false } },
        expectedBase: { appealsEnabled: true },
        expectedFieldRevs: { appealsEnabled: 0 },
    })
    assert.equal(modAba.conflict, true)
    assert.equal(modAba.conflicts?.[0]?.aba, true)
    assert.equal(modAba.conflicts?.[0]?.meta?.source, "dashboard")
})

test("Phase 3: supports all 6 canonical change sources, deletes scope rows on item delete, and caps keys at 128 per scope", async () => {
    const backend = convexBackend(modules)
    const session = await admit(backend)

    // 1. Verify MCP source on updateGeneral
    const minted = await backend.action(api.dashboardMcp.create, {
        ...session,
        name: "Cursor",
        scope: "read-write",
        ttlDays: 7,
    })
    const mcpSave = await backend.mutation(api.dashboardMcp.updateGeneral, {
        bearerToken: minted.token,
        expectedRevision: 0,
        prefix: "$",
    })
    const confirmed = await botCall(backend, "/dashboard-mcp/read-answer", {
        serverId: "10",
        jobId: mcpSave.jobId,
        ok: true,
        result: { type: "manager", originServerId: "10", actorId: "20", managerAuthorized: true },
    })
    assert.deepEqual(await confirmed.json(), { recorded: true })
    const generalAfterMcp = await backend.query(api.dashboardViews.general, session)
    assert.equal(generalAfterMcp.fieldMeta?.prefix?.source, "mcp")

    // 2. Verify preset source via /preset/apply
    const plansRes = await botCall(backend, "/preset/plans", { serverId: "10" })
    assert.equal(plansRes.status, 200)
    const plans = (await plansRes.json()) as { presets: Array<{ name: string; kind: string; token: string }> }
    const securityPreset = plans.presets.find((preset) => preset.kind === "security")!
    const applyPresetRes = await botCall(backend, "/preset/apply", {
        serverId: "10",
        messageId: String(++msgSeq),
        createdAt: clock,
        actor: admin,
        name: securityPreset.name,
        token: securityPreset.token,
    })
    assert.equal(applyPresetRes.status, 200)
    const presetMeta = await backend.run((ctx) =>
        ctx.db
            .query("configurationScopeRevisions")
            .withIndex("by_scope", (q) => q.eq("serverId", "10").eq("family", "moderation"))
            .collect(),
    )
    assert.ok(presetMeta.some((row) => Object.values(row.fields).some((m) => m.source === "preset")))

    // 3. Verify item deletion atomically removes the scope row (no leak!)
    const addWatch = await backend.action(api.dashboardConfiguration.queue, {
        ...session,
        family: "moderation",
        expectedConfigRevision: (
            await backend.query(api.dashboardConfiguration.snapshot, { ...session, family: "moderation" })
        ).configRevision,
        requestId: uuid(10),
        operation: { type: "watchlist-add", userId: "777", reason: "Watch closely" },
    })
    assert.equal(addWatch.applied, true)
    const watchRowBefore = await backend.run((ctx) => readScopeFieldRevisions(ctx, "10", "moderation", "watchlist:777"))
    assert.ok(watchRowBefore?.reason)

    const delWatch = await backend.action(api.dashboardConfiguration.queue, {
        ...session,
        family: "moderation",
        expectedConfigRevision: addWatch.revision,
        requestId: uuid(11),
        operation: { type: "watchlist-remove", userId: "777" },
    })
    assert.equal(delWatch.applied, true)
    const watchRowAfter = await backend.run((ctx) => readScopeFieldRevisions(ctx, "10", "moderation", "watchlist:777"))
    assert.equal(watchRowAfter, null)

    // 4. Verify all 6 canonical source literals and 128-key cap per scope doc
    const allSources: FieldChangeSource[] = ["dashboard", "chat", "mcp", "preset", "backup", "system"]
    await backend.run(async (ctx) => {
        for (const [idx, source] of allSources.entries()) {
            await recordScopeFieldRevisions(ctx, "10", "test-sources", "settings", idx + 1, [`src_${source}`], {
                actorId: "20",
                actorName: "A".repeat(80), // clipped to 40 chars
                source,
                at: clock + idx,
            })
        }
        // Write 140 keys sequentially to verify 128-key cap evicts oldest
        for (let i = 0; i < MAX_SCOPE_FIELDS + 12; i++) {
            await recordScopeFieldRevisions(ctx, "10", "test-cap", "settings", i + 1, [`field_${i}`], {
                actorId: "20",
                source: "system",
                at: clock + i,
            })
        }
    })
    const recordedSources = await backend.run((ctx) => readScopeFieldRevisions(ctx, "10", "test-sources", "settings"))
    assert.ok(recordedSources)
    for (const source of allSources) {
        assert.equal(recordedSources[`src_${source}`]?.source, source)
        assert.equal(recordedSources[`src_${source}`]?.actorName?.length, 40)
    }
    const capped = await backend.run((ctx) => readScopeFieldRevisions(ctx, "10", "test-cap", "settings"))
    assert.ok(capped)
    assert.equal(Object.keys(capped).length, MAX_SCOPE_FIELDS)
    assert.equal(capped.field_0, undefined)
    assert.equal(capped.field_11, undefined)
    assert.ok(capped.field_12)
    assert.ok(capped[`field_${MAX_SCOPE_FIELDS + 11}`])
})
