import assert from "node:assert/strict"
import { api, internal } from "../convex/_generated/api.js"
import { ConvexError } from "convex/values"
import {
    MCP_ALLOWED_FAMILIES,
    MCP_BLOCKED_FAMILIES,
    MCP_CREATOR_REFUSED,
    MCP_MAX_TOKENS_PER_SERVER,
    MCP_NAME_MAX_LENGTH,
    MCP_NO_EXPIRY,
    MCP_TOKEN_PREFIX,
    mcpChannelAllowed,
} from "@neonflux/contracts/mcp"
import { DashboardConfigurationOperationMap, DashboardMetadataOperation } from "@neonflux/contracts/dashboard"
import type { StructureEntry } from "@neonflux/contracts/structure"
import { Schema } from "effect"
import { describeMcpFamily, MCP_DESCRIBABLE_FAMILIES } from "../../web/src/server/mcp-guide.ts"
import { configurationOperation } from "../convex/configurationDomain.ts"
import { metadataConfigurationOperation } from "../convex/metadataLogsStore.ts"
import { publishingContent } from "../convex/publishingDomain.ts"
import { structureDraft } from "../convex/structureDomain.ts"
import { liveGrant } from "../convex/dashboard.ts"
import { cleanupMcpTokens } from "../convex/dashboardMcp.ts"
import { convexBackend } from "./convex-backend.ts"
import { botCall } from "./bot-service.ts"
import { fluxerDiscovery, fluxerGuild, fluxerOAuthMe, scopedTest, withTestEnv } from "./test-env.ts"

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
        "analytics",
        "recovery",
        "structure",
        "roles",
        "publishing",
        "leveling",
        "suggestions",
        "metadataLogs",
        "presets",
        "tickets",
        "temporaryRoles",
        "antiNuke",
        "installations",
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
            if (url === "https://fluxer.com/.well-known/fluxer") return Response.json(fluxerDiscovery())
            if (url.endsWith("/v1/oauth2/@me"))
                return Response.json(fluxerOAuthMe({ clientId: "30", user: { id: "20", username: "Manager" } }))
            if (url.endsWith("/v1/users/@me/guilds?limit=100"))
                return Response.json([
                    fluxerGuild({ id: "10", name: "Synthetic server", owner_id: "99", permissions: "32" }),
                ])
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

const confirmation = { type: "manager", managerAuthorized: true, actorId: "20", originServerId: "10" }

async function confirmSave(backend: ReturnType<typeof convexBackend>, bearerToken: string, jobId: string) {
    const response = await botCall(backend, "/dashboard-mcp/read-answer", {
        serverId: "10",
        jobId,
        ok: true,
        result: confirmation,
    })
    assert.deepEqual(await response.json(), { recorded: true })
    const job = await backend.query(api.dashboardMcp.readReadJob, { bearerToken, jobId })
    assert.ok(job?.result?.type === "manager")
    return job.result.save
}

const MINUTE = 60_000

type TestBackend = ReturnType<typeof convexBackend>
const checkJobs = (backend: TestBackend) => backend.run((ctx) => ctx.db.query("dashboardMcpReadJobs").collect())
const tokenRow = (backend: TestBackend, name: string) =>
    backend.run(async (ctx) => (await ctx.db.query("dashboardMcpTokens").collect()).find((row) => row.name === name)!)

async function answerJob(backend: TestBackend, jobId: string, answer: Record<string, unknown>) {
    const response = await botCall(backend, "/dashboard-mcp/read-answer", { serverId: "10", jobId, ...answer })
    assert.equal(response.status, 200)
    return (await response.json()) as { recorded: boolean }
}

/** The jobs the bot would work on now */
async function readyJobs(backend: TestBackend) {
    const response = await botCall(backend, "/dashboard-mcp/read-ready", { serverId: "10" })
    return ((await response.json()) as { jobs: Array<{ id: string; actorId: string; work: unknown }> }).jobs
}

/** Whether a refused read says that the bot may be asked again */
async function refusal(backend: TestBackend, bearerToken: string) {
    let data: { status: number; error: string; creatorCheckDue?: boolean } | undefined
    await assert.rejects(
        () => backend.query(api.dashboardMcp.readConfig, { bearerToken, family: "general" }),
        (error) => {
            assert.ok(error instanceof ConvexError)
            data = (typeof error.data === "string" ? JSON.parse(error.data) : error.data) as typeof data
            return true
        },
    )
    assert.equal(data!.status, 403)
    assert.equal(data!.error, MCP_CREATOR_REFUSED)
    return data!.creatorCheckDue === true
}

test("A key is refused once its creator stops managing the server, and works again after they return", async () => {
    const { backend, sessionToken } = await setupSession()
    const created = now
    const { token: bearerToken } = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "Assistant",
        scope: "read-write",
        ttlDays: 30,
    })
    const check = () => backend.mutation(api.dashboardMcp.checkCreator, { bearerToken })
    const read = () => backend.query(api.dashboardMcp.readConfig, { bearerToken, family: "general" })

    // Creating the key needed the right, so its first 15 minutes ask nothing
    now = created + 14 * MINUTE
    assert.deepEqual(await check(), { nextAt: created + 15 * MINUTE })
    assert.equal((await checkJobs(backend)).length, 0)

    // Later use asks once, however many reads follow within 15 minutes
    now = created + 15 * MINUTE
    const asked = now
    for (let count = 0; count < 5; count++) {
        await read()
        assert.deepEqual(await check(), { nextAt: asked + 15 * MINUTE })
        now += MINUTE / 60
    }
    const [first, ...others] = await readyJobs(backend)
    assert.equal(others.length, 0)
    assert.equal(first!.actorId, "20")
    assert.deepEqual(first!.work, { type: "manager" })

    // The bot finds that the right is gone, so every request is refused with the fix, and the Dashboard says so
    await answerJob(backend, first!.id, { ok: false, creatorManages: false, error: MCP_CREATOR_REFUSED })
    const refusedAt = now
    assert.equal(await refusal(backend, bearerToken), false)
    for (const refused of [
        () => backend.query(api.dashboardMcp.capabilities, { bearerToken }),
        () => backend.query(api.dashboardMcp.readAuditLog, { bearerToken }),
        () => backend.mutation(api.dashboardMcp.requestRoleRead, { bearerToken }),
        () => backend.mutation(api.dashboardMcp.updateGeneral, { bearerToken, expectedRevision: 0, prefix: "?" }),
    ])
        await assert.rejects(refused, /no longer manages this server/)
    const list = async () => {
        const { sessionToken } = await backend.action(api.dashboard.admit, {
            accessToken: "synthetic-fluxer-oauth-token",
        })
        return backend.query(api.dashboardMcp.list, { sessionToken, serverId: "10" })
    }
    assert.equal((await list()).tokens[0]!.creatorManages, false)
    assert.equal((await list()).tokens[0]!.revokedAt, undefined)

    // A refused key asks at most once a minute, and stays refused while nobody answers
    now = refusedAt + MINUTE - 1
    assert.equal(await refusal(backend, bearerToken), false)
    await check()
    assert.equal((await checkJobs(backend)).length, 1)
    now = refusedAt + MINUTE
    assert.equal(await refusal(backend, bearerToken), true)
    assert.deepEqual(await check(), { nextAt: now + MINUTE })
    assert.equal(await refusal(backend, bearerToken), false)
    const [unanswered] = await readyJobs(backend)
    now += MINUTE / 2
    await backend.mutation(internal.dashboardMcp.expireReadJob, { id: unanswered!.id as never })
    assert.equal(await refusal(backend, bearerToken), false)

    // The creator got the right back
    now += MINUTE / 2
    assert.equal(await refusal(backend, bearerToken), true)
    await check()
    const [again] = await readyJobs(backend)
    await answerJob(backend, again!.id, {
        ok: true,
        creatorManages: true,
        result: { type: "manager", managerAuthorized: true, actorId: "20", originServerId: "10" },
    })
    await read()
    assert.equal((await list()).tokens[0]!.creatorManages, undefined)
    assert.deepEqual(await check(), { nextAt: now + 15 * MINUTE })
    assert.equal((await checkJobs(backend)).length, 3)
})

test("A key keeps its last yes while the bot is offline or cannot tell, and an unused key is never checked", async () => {
    const { backend, sessionToken } = await setupSession()
    const create = (name: string) =>
        backend.action(api.dashboardMcp.create, { sessionToken, serverId: "10", name, scope: "read", ttlDays: 30 })
    const { token: bearerToken } = await create("Used")
    await create("Unused")
    const check = () => backend.mutation(api.dashboardMcp.checkCreator, { bearerToken })
    const read = () => backend.query(api.dashboardMcp.readOverview, { bearerToken })

    now += 20 * 24 * 60 * MINUTE
    await backend.run((ctx) => cleanupMcpTokens(ctx, now))
    assert.equal((await checkJobs(backend)).length, 0)

    // Nobody answers the check, so the key works on and asks again only 15 minutes later
    await check()
    const [offline] = await readyJobs(backend)
    now += MINUTE / 2
    await backend.mutation(internal.dashboardMcp.expireReadJob, { id: offline!.id as never })
    assert.deepEqual(await readyJobs(backend), [])
    await read()
    now += 14 * MINUTE
    await check()
    assert.equal((await checkJobs(backend)).length, 1)

    // Fluxer fails, so the answer says nothing about the creator
    now += MINUTE
    await check()
    const [failed] = await readyJobs(backend)
    assert.deepEqual(await answerJob(backend, failed!.id, { ok: false, error: "Could not read server data" }), {
        recorded: true,
    })
    await read()

    const used = await tokenRow(backend, "Used"),
        unused = await tokenRow(backend, "Unused")
    assert.ok((await checkJobs(backend)).every((job) => job.mcpTokenId === used._id))
    assert.equal(unused.creatorCheckAt, undefined)
})

test("A live read or a change that checked the creator saves the next check, and a live read can refuse the key", async () => {
    const { backend, sessionToken } = await setupSession()
    const { token: bearerToken } = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "Assistant",
        scope: "read-write",
        ttlDays: 30,
    })
    const check = () => backend.mutation(api.dashboardMcp.checkCreator, { bearerToken })
    const roles = { type: "roles", roles: [] }

    now += 20 * MINUTE
    const live = await backend.mutation(api.dashboardMcp.requestRoleRead, { bearerToken })
    await answerJob(backend, live.jobId, { ok: true, creatorManages: true, result: roles })
    assert.deepEqual(await check(), { nextAt: now + 15 * MINUTE })

    // A bot without the new answer still confirms a manager through the change itself
    now += 20 * MINUTE
    const change = await backend.mutation(api.dashboardMcp.updateGeneral, {
        bearerToken,
        expectedRevision: 0,
        prefix: "?",
    })
    assert.equal((await confirmSave(backend, bearerToken, change.jobId)).saved, true)
    assert.deepEqual(await check(), { nextAt: now + 15 * MINUTE })
    assert.equal((await checkJobs(backend)).length, 2)

    now += MINUTE
    const refused = await backend.mutation(api.dashboardMcp.requestRoleRead, { bearerToken })
    await answerJob(backend, refused.jobId, { ok: false, creatorManages: false, error: MCP_CREATOR_REFUSED })
    assert.equal(await refusal(backend, bearerToken), false)
})

test("MCP guide examples pass backend operation validation and calendars stay in the future", async (t) => {
    // Asking Cloudflare is refused where the host did not set it up
    withTestEnv(t, {
        NEONFLUX_WEBSITE_URL: "https://dashboard.example.test",
        TURNSTILE_SECRET_KEY: "synthetic-widget-secret",
        TURNSTILE_HOSTNAMES: undefined,
    })
    const { backend, sessionToken } = await setupSession()
    const { token: bearerToken } = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "Guide",
        scope: "read-write",
        ttlDays: 7,
    })
    const future = Date.parse("2032-12-31T23:59:00Z")
    assert.deepEqual(
        new Set(MCP_DESCRIBABLE_FAMILIES),
        new Set([
            ...MCP_ALLOWED_FAMILIES,
            "general",
            "roles",
            "messages",
            "logs",
            "analytics",
            "structure",
            "recovery",
        ]),
    )
    for (const family of MCP_ALLOWED_FAMILIES) {
        const guide = describeMcpFamily(family, future)!
        assert.equal(guide.tool, "neonflux_apply_config")
        assert.ok(guide.operations.length)
        for (const { type, example } of guide.operations) {
            assert.doesNotThrow(() => configurationOperation(family, example), family + " / " + type)
            const minute = (example.calendar as { localMinute: string } | undefined)?.localMinute ?? example.localMinute
            if (typeof minute === "string") assert.ok(Date.parse(minute + "Z") > future)
        }
    }
    for (const { example } of describeMcpFamily("structure")!.operations) structureDraft(example.base, example.draft)
    for (const { example } of describeMcpFamily("logs")!.operations) metadataConfigurationOperation(example)
    for (const { example } of describeMcpFamily("messages")!.operations) publishingContent(example.content, true)
    for (const { example } of describeMcpFamily("roles")!.operations) {
        // A stale revision validates the section, operation and publication without needing live panels.
        const result = await backend.mutation(api.dashboardMcp.queueRoles, {
            bearerToken,
            requestId: crypto.randomUUID(),
            expectedRevision: 42,
            section: example.section as "reaction" | "autorole" | "verification",
            operation: example.operation,
            ...(example.publication
                ? { publication: example.publication as { channelId: string; content: unknown } }
                : {}),
        })
        assert.equal(result.conflict, true)
    }
})

test("The guide names every operation and field an assistant can send", () => {
    // Names a schema holds, except the ones of single operations that it spells as a choice of literals
    const names = (value: unknown, found = new Set<string>()): Set<string> => {
        if (Array.isArray(value)) for (const entry of value) names(entry, found)
        else if (value !== null && typeof value === "object")
            for (const [key, entry] of Object.entries(value)) {
                if (key === "properties") {
                    const { type, ...fields } = entry as Record<string, { enum?: unknown[]; const?: unknown }>
                    for (const literal of type?.enum ?? []) found.add(String(literal))
                    for (const field of Object.keys(fields)) found.add(field)
                }
                names(entry, found)
            }
        return found
    }
    const text = (family: string) => JSON.stringify(describeMcpFamily(family))
    for (const [family, schema] of [
        ...Object.entries(DashboardConfigurationOperationMap),
        ["logs", DashboardMetadataOperation] as const,
    ]) {
        const guide = text(family),
            // Every family that takes an embed points to the one that shows all of its fields
            described = guide.includes('{ family: \\"messages\\" }') ? guide + text("messages") : guide
        const missing = [...names(Schema.toJsonSchemaDocument(schema))].filter(
            (name) => !new RegExp(`\\b${name.replace(/[^\w-]/g, "")}\\b`).test(described),
        )
        assert.deepEqual(missing, [], family)
    }
})

test("An operation that does not fit names the field and the guide to compare it with", async () => {
    const { backend, sessionToken } = await setupSession()
    const { token: bearerToken } = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "Fields",
        scope: "read-write",
        ttlDays: 7,
    })
    const refused = async (run: () => Promise<unknown>) => {
        let message = ""
        await assert.rejects(run, (error) => {
            assert.ok(error instanceof ConvexError)
            const data = typeof error.data === "string" ? JSON.parse(error.data) : error.data
            assert.equal(data.status, 400)
            message = data.error
            return true
        })
        return message
    }
    const config = (family: string, operation: unknown) =>
        refused(() =>
            backend.mutation(api.dashboardMcp.queueConfig, {
                bearerToken,
                family,
                requestId: crypto.randomUUID(),
                expectedConfigRevision: 0,
                operation,
            }),
        )
    const generator = { type: "generator-add", categoryId: null, template: "{owner}", userLimit: null, region: null }
    assert.equal(
        await config("voice", { ...generator, existingChannelId: "123" }),
        'Invalid operation. Missing key at channelName. Compare it with neonflux_describe_family({ family: "voice" })',
    )
    assert.equal(
        await config("moderation", { type: "settings", patch: { staffRoleIds: ["1"] } }),
        'Invalid operation. Expected object at patch.staffRoleIds. Compare it with neonflux_describe_family({ family: "moderation" })',
    )
    // The many commands a rule may name would bury the field, so a long list is cut
    const command = await config("commandrules", { type: "set", command: "ticket", channelIds: [], roleIds: [] })
    assert.match(command, /^Invalid operation\. Expected "ping" .+… at command\. Compare it with/)
    assert.ok(command.length < 500)
    // A family that explains the problem itself keeps its own sentence
    assert.match(
        await config("milestones", {
            type: "configure",
            kind: "birthday",
            expectedRevision: 0,
            channelId: "1",
            zone: "Berlin",
            time: "09:00",
            fold: "earlier",
            template: { name: "x", revision: 1 },
        }),
        /^Use a timezone like Europe\/Berlin/,
    )
    assert.equal(
        await refused(() =>
            backend.mutation(api.dashboardMcp.queueLogs, {
                bearerToken,
                requestId: crypto.randomUUID(),
                expectedConfigRevision: 0,
                operation: { type: "module", enabled: true },
            }),
        ),
        'Invalid operation. Missing key at expectedRevision. Compare it with neonflux_describe_family({ family: "logs" })',
    )
    const roles = (section: "reaction" | "autorole", operation: unknown) =>
        refused(() =>
            backend.mutation(api.dashboardMcp.queueRoles, {
                bearerToken,
                section,
                requestId: crypto.randomUUID(),
                expectedRevision: 0,
                operation,
            }),
        )
    assert.equal(
        await roles("autorole", { type: "settings", patch: { autoroleIds: "41" } }),
        'Invalid operation. Expected array at patch.autoroleIds. Compare it with neonflux_describe_family({ family: "roles" })',
    )
    // A setting of another section names the ones this section has
    assert.match(
        await roles("reaction", { type: "settings", patch: { autoroleIds: ["41"] } }),
        /reaction has no setting autoroleIds\. It has panelsEnabled$/,
    )
})

test("MCP writes require a matching bot confirmation and an active grant at commit", async () => {
    const { backend, sessionToken } = await setupSession()
    const rw = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "Manager",
        scope: "read-write",
        ttlDays: 1,
    })
    const bearerToken = rw.token
    const late = await backend.mutation(api.dashboardMcp.updateGeneral, {
        bearerToken,
        expectedRevision: 0,
        prefix: "?",
    })
    now += 30_000
    const response = await botCall(backend, "/dashboard-mcp/read-answer", {
        serverId: "10",
        jobId: late.jobId,
        ok: true,
        result: confirmation,
    })
    assert.deepEqual(await response.json(), { recorded: false })
    assert.deepEqual(await backend.query(api.dashboardMcp.capabilities, { bearerToken }), {
        scope: "read-write",
        readMessages: false,
    })
    const general = await backend.mutation(api.dashboardMcp.updateGeneral, {
        bearerToken,
        expectedRevision: 0,
        prefix: "?",
    })
    const analytics = await backend.mutation(api.dashboardMcp.updateAnalytics, {
        bearerToken,
        expectedRevision: 0,
        enabled: true,
    })
    const ready = await botCall(backend, "/dashboard-mcp/read-ready", { serverId: "10" })
    const { jobs } = (await ready.json()) as { jobs: { actorId: string; work: unknown }[] }
    assert.deepEqual(
        jobs.map((job) => [job.actorId, job.work]),
        [
            ["20", { type: "manager" }],
            ["20", { type: "manager" }],
        ],
    )
    const answer = (jobId: string, result: unknown) =>
        botCall(backend, "/dashboard-mcp/read-answer", {
            serverId: "10",
            jobId,
            ok: true,
            result,
        })
    assert.equal((await answer(general.jobId, { type: "roles", roles: [] })).status, 400)
    assert.equal((await answer(general.jobId, { ...confirmation, managerAuthorized: false })).status, 400)
    assert.equal((await answer(general.jobId, { ...confirmation, originServerId: "11" })).status, 403)
    assert.equal((await answer(analytics.jobId, { ...confirmation, actorId: "99" })).status, 403)
    await botCall(backend, "/dashboard-mcp/read-answer", {
        serverId: "10",
        jobId: general.jobId,
        ok: false,
        error: "Access lost",
    })
    assert.deepEqual(await (await answer(general.jobId, confirmation)).json(), { recorded: false })
    await backend.action(api.dashboardMcp.revoke, { sessionToken, serverId: "10", tokenId: rw.record.id })
    assert.deepEqual(await (await answer(analytics.jobId, confirmation)).json(), { recorded: false })
    await assert.rejects(() => backend.query(api.dashboardMcp.capabilities, { bearerToken }), /ended or was removed/)
    assert.equal(await backend.run((ctx) => ctx.db.query("generalSettings").first()), null)
    assert.equal(await backend.run((ctx) => ctx.db.query("analyticsSettings").first()), null)
})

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
    assert.match(audit.entries[0]!.summary, /Created the key "Claude Desktop"/)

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
        /at most 10 working AI access keys/,
    )
})

test("enforces read-only scope across all write endpoints and allows reading all 38 configuration families and sections", async () => {
    assert.equal(MCP_BLOCKED_FAMILIES.length, 0)
    assert.equal(MCP_ALLOWED_FAMILIES.length, 38)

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
    assert.equal(overview.allowedFamilies.length, 38)
    assert.equal(overview.blockedFamilies.length, 0)

    // Read-only tokens are refused on every write mutation
    await assert.rejects(
        () =>
            backend.mutation(api.dashboardMcp.updateGeneral, {
                bearerToken: readOnly.token,
                expectedRevision: 0,
                prefix: "?",
            }),
        /cannot change anything/,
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
        /cannot change anything/,
    )
    await assert.rejects(
        () =>
            backend.mutation(api.dashboardMcp.queueRoles, {
                bearerToken: readOnly.token,
                section: "autorole",
                requestId: "11111111-1111-4111-8111-111111111112",
                expectedRevision: 0,
                operation: { type: "settings", patch: { autoroleEnabled: true } },
            }),
        /cannot change anything/,
    )
    await assert.rejects(
        () =>
            backend.mutation(api.dashboardMcp.queueMessage, {
                bearerToken: readOnly.token,
                requestId: "11111111-1111-4111-8111-111111111113",
                channelId: "50",
                content: { content: "Blocked read-only send" },
            }),
        /cannot change anything/,
    )
    await assert.rejects(
        () =>
            backend.mutation(api.dashboardMcp.queueLogs, {
                bearerToken: readOnly.token,
                requestId: "11111111-1111-4111-8111-111111111114",
                expectedConfigRevision: 0,
                operation: { type: "module", expectedRevision: 1, enabled: true },
            }),
        /cannot change anything/,
    )
    await assert.rejects(
        () =>
            backend.mutation(api.dashboardMcp.updateAnalytics, {
                bearerToken: readOnly.token,
                expectedRevision: 0,
                enabled: true,
            }),
        /cannot change anything/,
    )
    await assert.rejects(
        () =>
            backend.mutation(api.dashboardMcp.saveStructure, {
                bearerToken: readOnly.token,
                base: [],
                draft: [],
            }),
        /cannot change anything/,
    )

    // All 38 configuration families and special sections are readable over MCP
    for (const family of MCP_ALLOWED_FAMILIES) {
        const snapshot = await backend.query(api.dashboardMcp.readConfig, { bearerToken: readWrite.token, family })
        assert.equal(snapshot.serverId, "10")
    }
    for (const section of ["general", "roles", "messages", "logs", "analytics", "recovery"]) {
        const view = await backend.query(api.dashboardMcp.readConfig, { bearerToken: readOnly.token, family: section })
        assert.equal(view.serverId, "10")
    }
    await assert.rejects(
        () => backend.query(api.dashboardMcp.readConfig, { bearerToken: readOnly.token, family: "not-a-family" }),
        /Unknown configuration family/,
    )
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
    const updatedJob = await backend.mutation(api.dashboardMcp.updateGeneral, {
        bearerToken: rw.token,
        expectedRevision: 0,
        prefix: "?",
        replyStyle: "text",
    })
    const updated = await confirmSave(backend, rw.token, updatedJob.jobId)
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
    assert.equal((await tokenRow(backend, "T3 Code")).creatorCheckAt, now)

    const jobView = await backend.query(api.dashboardMcp.readJob, { bearerToken: rw.token, jobId: queued.jobId })
    assert.equal(jobView?.state, "applied")

    // Audit log attributes the change to the creator + MCP token label
    const audit = await backend.query(api.dashboardMcp.readAuditLog, { bearerToken: rw.token, limit: 10 })
    assert.ok(audit.entries.some((entry) => entry.actorName === "Manager (AI access: T3 Code)"))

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
        /ended or was removed/,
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
        /reads chat cannot change settings/,
    )

    // Plain read and read-write tokens can read channel catalog and roles, but never messages
    const plainRead = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "Config Reader",
        scope: "read",
        ttlDays: 30,
    })
    const readWrite = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "Setup Agent",
        scope: "read-write",
        ttlDays: 30,
    })
    for (const nonMessageToken of [plainRead, readWrite]) {
        await assert.rejects(
            () =>
                backend.mutation(api.dashboardMcp.requestMessageRead, {
                    bearerToken: nonMessageToken.token,
                    channelId: "100",
                    limit: 10,
                }),
            /cannot read chat/,
        )
    }

    const catalogChJob = await backend.mutation(api.dashboardMcp.requestChannelRead, {
        bearerToken: plainRead.token,
    })
    const rwChJob = await backend.mutation(api.dashboardMcp.requestChannelRead, {
        bearerToken: readWrite.token,
    })
    const rwRoleJob = await backend.mutation(api.dashboardMcp.requestRoleRead, {
        bearerToken: readWrite.token,
    })
    const catalogReadyRes = await botCall(backend, "/dashboard-mcp/read-ready", { serverId: "10" })
    const catalogReady = (await catalogReadyRes.json()) as {
        jobs: Array<{
            id: string
            work: { type: string; catalogOnly?: boolean }
        }>
    }
    assert.equal(catalogReadyRes.status, 200)
    assert.deepEqual(
        catalogReady.jobs.map((job) => [job.id, job.work]),
        [
            [catalogChJob.jobId, { type: "channels", catalogOnly: true }],
            [rwChJob.jobId, { type: "channels", catalogOnly: true }],
            [rwRoleJob.jobId, { type: "roles" }],
        ],
    )

    const catalogChAnswer = await botCall(backend, "/dashboard-mcp/read-answer", {
        serverId: "10",
        jobId: catalogChJob.jobId,
        ok: true,
        result: {
            type: "channels",
            channels: [
                { id: "100", type: "category", name: "Community", parentId: null },
                { id: "101", type: "voice", name: "Voice Lounge", parentId: "100" },
                { id: "102", type: "stage", name: "Town Hall", parentId: "100" },
                { id: "103", type: "link", name: "Docs", parentId: "100" },
            ],
            threads: [],
            threadsTruncated: false,
        },
    })
    assert.equal(catalogChAnswer.status, 200)
    const catalogChView = await backend.query(api.dashboardMcp.readReadJob, {
        bearerToken: plainRead.token,
        jobId: catalogChJob.jobId,
    })
    assert.equal(catalogChView?.state, "done")
    assert.equal(catalogChView?.result?.type, "channels")
    if (catalogChView?.result?.type === "channels") {
        assert.deepEqual(
            catalogChView.result.channels.map((c) => c.type),
            ["category", "voice", "stage", "link"],
        )
        assert.deepEqual(catalogChView.result.threads, [])
    }

    const rwRoleAnswer = await botCall(backend, "/dashboard-mcp/read-answer", {
        serverId: "10",
        jobId: rwRoleJob.jobId,
        ok: true,
        result: {
            type: "roles",
            roles: [
                {
                    id: "40",
                    name: "Moderator",
                    position: 5,
                    color: 0x3b82f6,
                    hoist: true,
                    managed: false,
                    mentionable: false,
                },
                {
                    id: "10",
                    name: "@everyone",
                    position: 0,
                    color: 0,
                    hoist: false,
                    managed: false,
                    mentionable: false,
                },
            ],
        },
    })
    assert.equal(rwRoleAnswer.status, 200)
    const rwRoleView = await backend.query(api.dashboardMcp.readReadJob, {
        bearerToken: readWrite.token,
        jobId: rwRoleJob.jobId,
    })
    assert.equal(rwRoleView?.state, "done")
    assert.equal(rwRoleView?.result?.type, "roles")
    if (rwRoleView?.result?.type === "roles") {
        assert.equal(rwRoleView.result.roles.length, 2)
        assert.equal(rwRoleView.result.roles[0]!.name, "Moderator")
    }

    // Revoking a read-write token immediately hides its queued catalog job and rejects late bot answers
    await backend.action(api.dashboardMcp.revoke, {
        sessionToken,
        serverId: "10",
        tokenId: readWrite.record.id,
    })
    const readyAfterRevokeRes = await botCall(backend, "/dashboard-mcp/read-ready", { serverId: "10" })
    const readyAfterRevoke = (await readyAfterRevokeRes.json()) as { jobs: Array<{ id: string }> }
    assert.equal(readyAfterRevokeRes.status, 200)
    assert.equal(readyAfterRevoke.jobs.length, 0)
    const answerAfterRevokeRes = await botCall(backend, "/dashboard-mcp/read-answer", {
        serverId: "10",
        jobId: rwChJob.jobId,
        ok: true,
        result: { type: "channels", channels: [], threads: [], threadsTruncated: false },
    })
    const answerAfterRevoke = (await answerAfterRevokeRes.json()) as { recorded: boolean }
    assert.equal(answerAfterRevokeRes.status, 200)
    assert.equal(answerAfterRevoke.recorded, false)

    // Expiring a token immediately hides its queued role job and rejects late bot answers
    const shortLived = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "Short Role Reader",
        scope: "read",
        ttlDays: 1,
    })
    const expiringRoleJob = await backend.mutation(api.dashboardMcp.requestRoleRead, {
        bearerToken: shortLived.token,
    })
    now += 86400000
    const readyAfterExpiryRes = await botCall(backend, "/dashboard-mcp/read-ready", { serverId: "10" })
    const readyAfterExpiry = (await readyAfterExpiryRes.json()) as { jobs: Array<{ id: string }> }
    assert.equal(readyAfterExpiryRes.status, 200)
    assert.equal(readyAfterExpiry.jobs.length, 0)
    const answerAfterExpiryRes = await botCall(backend, "/dashboard-mcp/read-answer", {
        serverId: "10",
        jobId: expiringRoleJob.jobId,
        ok: true,
        result: { type: "roles", roles: [] },
    })
    const answerAfterExpiry = (await answerAfterExpiryRes.json()) as { recorded: boolean }
    assert.equal(answerAfterExpiryRes.status, 200)
    assert.equal(answerAfterExpiry.recorded, false)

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

    const msgChannelsJob = await backend.mutation(api.dashboardMcp.requestChannelRead, {
        bearerToken: msgToken.token,
    })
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
            work: { type: string; catalogOnly?: boolean; channelId?: string }
        }>
    }
    assert.equal(readyRes.status, 200)
    assert.equal(ready.jobs.length, 2)
    assert.equal(ready.jobs[0]!.id, msgChannelsJob.jobId)
    assert.deepEqual(ready.jobs[0]!.work, { type: "channels" })
    assert.equal(ready.jobs[1]!.id, queued.jobId)
    assert.equal(ready.jobs[1]!.filterMode, "denylist")
    assert.deepEqual(ready.jobs[1]!.channelIds, ["500"])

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

test("MCP readAuditLog and readAuditEntry allow all non-private features, block private-data, and normalize sources", async () => {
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
    const seeded = await backend.run(async (ctx) => {
        const base = { serverId: "10", actorId: "20", createdAt: Date.now(), expiresAt: Date.now() + 86400000 }
        const levelingEntryId = await ctx.db.insert("auditLogEntries", {
            ...base,
            kind: "setting",
            source: "website",
            feature: "leveling",
            setting: "settings",
            summary: "xpPerMessage: 15 → 20",
            detail: true,
        })
        await ctx.db.insert("auditLogChanges", {
            serverId: "10",
            entryId: levelingEntryId,
            changes: [{ path: "xpPerMessage", before: 15, after: 20 }],
            expiresAt: base.expiresAt,
        })
        const modEntryId = await ctx.db.insert("auditLogEntries", {
            ...base,
            kind: "setting",
            source: "command",
            feature: "moderation",
            setting: "watchlist-add 77",
            summary: "watchlist: added 1 entry (reason redacted)",
        })
        const privateCaseViewId = await ctx.db.insert("auditLogEntries", {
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
        const foreignEntryId = await ctx.db.insert("auditLogEntries", {
            ...base,
            serverId: "99",
            kind: "setting",
            source: "dashboard",
            feature: "leveling",
            setting: "settings",
            summary: "Other server entry",
            detail: true,
        })
        await ctx.db.insert("auditLogChanges", {
            serverId: "99",
            entryId: foreignEntryId,
            changes: [{ path: "xpPerMessage", before: 10, after: 25 }],
            expiresAt: base.expiresAt,
        })
        return { levelingEntryId, modEntryId, privateCaseViewId, foreignEntryId }
    })

    // private-data remains strictly blocked on both readAuditLog and readAuditEntry
    await assert.rejects(
        () => backend.query(api.dashboardMcp.readAuditLog, { bearerToken: created.token, feature: "private-data" }),
        /blocked for AI access/,
    )
    await assert.rejects(
        () =>
            backend.query(api.dashboardMcp.readAuditEntry, {
                bearerToken: created.token,
                entryId: seeded.privateCaseViewId,
            }),
        /blocked for AI access/,
    )

    // Non-private features including antinuke and moderation are readable
    const antinukeAudit = await backend.query(api.dashboardMcp.readAuditLog, {
        bearerToken: created.token,
        feature: "antinuke",
    })
    assert.equal(antinukeAudit.entries.length, 1)
    assert.equal(antinukeAudit.entries[0]!.feature, "antinuke")

    const auditPage = await backend.query(api.dashboardMcp.readAuditLog, {
        bearerToken: created.token,
        limit: 20,
    })
    assert.deepEqual(
        auditPage.entries.map((e) => [e.feature, e.source, e.kind]),
        [
            ["antinuke", "dashboard", "setting"],
            ["moderation", "chat", "setting"],
            ["leveling", "dashboard", "setting"],
            ["mcp", "dashboard", "setting"],
        ],
    )
    assert.ok(!JSON.stringify(auditPage).includes("Private moderation text"))
    assert.ok(!JSON.stringify(auditPage).includes("Timeline unmask"))

    // readAuditEntry returns redacted changes for same-server detail entries and null for missing/other-server rows
    const detail = await backend.query(api.dashboardMcp.readAuditEntry, {
        bearerToken: created.token,
        entryId: seeded.levelingEntryId,
    })
    assert.deepEqual(detail, {
        changes: [{ path: "xpPerMessage", before: 15, after: 20 }],
        more: 0,
    })
    assert.equal(
        await backend.query(api.dashboardMcp.readAuditEntry, {
            bearerToken: created.token,
            entryId: seeded.modEntryId,
        }),
        null,
    )
    assert.equal(
        await backend.query(api.dashboardMcp.readAuditEntry, {
            bearerToken: created.token,
            entryId: seeded.foreignEntryId,
        }),
        null,
    )
})

test("MCP queueConfig, readConfig and readJob support all config families and operations while blocking internal families", async () => {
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

    // Previously blocked families and operations now queue cleanly on read-write tokens
    const allowedCases: Array<[string, Record<string, unknown>]> = [
        ["antinuke", { type: "module", enabled: true }],
        ["presets", { type: "apply", name: "gaming", token: "a".repeat(32) }],
        ["temproles", { type: "add", userId: "55", roleId: "40", durationSeconds: 3600 }],
        ["leveling", { type: "adjust", userId: "55", xp: 100, reason: "MCP bonus" }],
        ["tickets", { type: "panel-post", categoryName: "support", channelId: "50" }],
        [
            "publishing",
            { type: "edit", kind: "draft", name: "news", expectedRevision: 1, postNo: 1, expectedGeneration: 1 },
        ],
    ]
    let idx = 1
    const queuedIds = new Map<string, string>()
    for (const [family, operation] of allowedCases) {
        const requestId = `00000000-0000-4000-8000-0000000003${String(idx++).padStart(2, "0")}`
        const queued = await backend.mutation(api.dashboardMcp.queueConfig, {
            bearerToken: rw.token,
            family,
            requestId,
            expectedConfigRevision: 0,
            operation,
        })
        assert.equal(queued.queued, true, `expected ${family} operation to queue`)
        assert.ok(queued.jobId)
        queuedIds.set(family, queued.jobId)

        const readBack = await backend.query(api.dashboardMcp.readJob, {
            bearerToken: rw.token,
            jobId: queued.jobId,
        })
        assert.equal(readBack?.id, queued.jobId)
        assert.equal(readBack?.family, family)
    }

    // readConfig exposes queued jobs across leveling, temproles and presets
    for (const family of ["leveling", "temproles", "presets"] as const) {
        const cfg = await backend.query(api.dashboardMcp.readConfig, { bearerToken: rw.token, family })
        assert.ok("jobs" in cfg)
        assert.equal(cfg.jobs[0]?.id, queuedIds.get(family))
    }

    // readJob still refuses internal member and private-action jobs on dashboardConfigurationJobs
    const internalJobIds = await backend.run(async (ctx) => {
        const session = await ctx.db.query("dashboardSessions").first()
        const ids: string[] = []
        for (const [offset, family] of (
            ["private-action", "member", "member-showcase", "member-profile", "member-voice"] as const
        ).entries()) {
            const id = await ctx.db.insert("dashboardConfigurationJobs", {
                serverId: "10",
                family,
                actorId: "20",
                sessionId: session!._id,
                requestId: `00000000-0000-4000-8000-00000000009${offset}`,
                expectedConfigRevision: 0,
                operation: { type: "case-void", caseNo: 1 },
                state: "queued",
                createdAt: Date.now(),
                expiresAt: Date.now() + 60000,
                cleanupAt: Date.now() + 86400000,
            })
            ids.push(id)
        }
        return ids
    })
    for (const internalJobId of internalJobIds) {
        await assert.rejects(
            () => backend.query(api.dashboardMcp.readJob, { bearerToken: rw.token, jobId: internalJobId }),
            /blocked for AI access/,
        )
    }
})

test("MCP queueRoles executes panel creation with publication, attributes mcp audit logs, and invalidates on revoke", async () => {
    const { backend, sessionToken } = await setupSession()
    const rw = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "Roles Agent",
        scope: "read-write",
        ttlDays: 30,
    })

    const roleInput = {
        bearerToken: rw.token,
        section: "verification" as const,
        requestId: "55555555-5555-4555-8555-555555555551",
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
    }
    const queued = await backend.mutation(api.dashboardMcp.queueRoles, roleInput)
    assert.equal(queued.queued, true)
    assert.ok(queued.jobId)

    // Same requestId + payload is idempotent, differing payload conflicts
    assert.equal((await backend.mutation(api.dashboardMcp.queueRoles, roleInput)).jobId, queued.jobId)
    await assert.rejects(
        () =>
            backend.mutation(api.dashboardMcp.queueRoles, {
                ...roleInput,
                expectedRevision: 1,
            }),
        /already used/,
    )

    const initialJob = await backend.query(api.dashboardMcp.readRoleJob, {
        bearerToken: rw.token,
        jobId: queued.jobId,
    })
    assert.equal(initialJob?.state, "queued")
    assert.equal(
        await backend.query(api.dashboardMcp.readRoleJob, { bearerToken: rw.token, jobId: "nonexistent" }),
        null,
    )

    const post = async (route: string, body: object) => {
        const res = await botCall(backend, route, { serverId: "10", ...body })
        assert.equal(res.status, 200, JSON.stringify(await res.clone().json()))
        return res.json() as Promise<Record<string, any>>
    }

    const ready = await post("/dashboard-roles/ready", {})
    assert.equal(ready.jobs[0]!.id, queued.jobId)

    const executed = await post("/dashboard-roles/execute", {
        originServerId: "10",
        jobId: queued.jobId,
        actorId: "20",
        managerAuthorized: true,
        observedAt: now,
        roles: [{ originServerId: "10", roleId: "40", permissions: "0", botCanManage: true, actorCanManage: true }],
    })
    assert.equal(executed.job.state, "configured")
    assert.deepEqual(
        await backend.run(async (ctx) =>
            (await ctx.db.query("dashboardMcpTokens").collect()).map((t) => t.creatorCheckAt),
        ),
        [now],
    )

    const context = {
        originServerId: "10",
        jobId: queued.jobId,
        actorId: "20",
        managerAuthorized: true,
        observedAt: now,
        botId: "60",
        channelId: "50",
    }
    const reserved = await post("/dashboard-roles/reserve", context)
    const grant = reserved.grant as {
        postNo: number
        attemptId: string
        generation: number
        sourceId: string
        source: { type: string }
    }
    assert.equal(grant.source.type, "dashboard-role")

    const binding = {
        postNo: grant.postNo,
        attemptId: grant.attemptId,
        generation: grant.generation,
        sourceId: grant.sourceId,
    }
    const claimed = await post("/publishing/dispatch", {
        ...binding,
        claimToken: "a".repeat(32),
        dashboardContext: context,
    })
    assert.equal(claimed.claimed, true)
    await post("/publishing/outcome", {
        ...binding,
        claimToken: "a".repeat(32),
        outcome: "sent",
        messageId: "70",
    })
    const completed = await post("/dashboard-roles/complete", { jobId: queued.jobId })
    assert.equal(completed.job.state, "applied")

    const doneJob = await backend.query(api.dashboardMcp.readRoleJob, {
        bearerToken: rw.token,
        jobId: queued.jobId,
    })
    assert.equal(doneJob?.state, "applied")

    const rolesView = await backend.query(api.dashboardMcp.readConfig, { bearerToken: rw.token, family: "roles" })
    assert.ok("roles" in rolesView)
    assert.equal(rolesView.roles.panels[0]!.published?.messageId, "70")

    const audit = await backend.query(api.dashboardMcp.readAuditLog, {
        bearerToken: rw.token,
        feature: "roles",
    })
    assert.ok(
        audit.entries.some((entry) => entry.source === "mcp" && entry.actorName === "Manager (AI access: Roles Agent)"),
    )

    // Queue a second role job, revoke the token, and confirm bot execution fails immediately
    const queued2 = await backend.mutation(api.dashboardMcp.queueRoles, {
        bearerToken: rw.token,
        section: "autorole",
        requestId: "55555555-5555-4555-8555-555555555552",
        expectedRevision: rolesView.roles.revision,
        operation: { type: "settings", patch: { autoroleEnabled: true } },
    })
    assert.equal(queued2.queued, true)
    await backend.action(api.dashboardMcp.revoke, {
        sessionToken,
        serverId: "10",
        tokenId: rw.record.id,
    })
    const afterRevoke = await post("/dashboard-roles/execute", {
        originServerId: "10",
        jobId: queued2.jobId,
        actorId: "20",
        managerAuthorized: true,
        observedAt: now,
        roles: [],
    })
    assert.equal(afterRevoke.job.state, "failed")
})

test("MCP queueMessage sends messages through publishing fence, records mcp audit logs, and rejects revoked tokens", async () => {
    const { backend, sessionToken } = await setupSession()
    const rw = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "Message Agent",
        scope: "read-write",
        ttlDays: 30,
    })

    const msgInput = {
        bearerToken: rw.token,
        requestId: "66666666-6666-4666-8666-666666666661",
        channelId: "50",
        content: { content: "Scheduled maintenance tonight", embed: { title: "Notice" } },
    }
    const queued = await backend.mutation(api.dashboardMcp.queueMessage, msgInput)
    assert.ok(queued.jobId)
    assert.equal((await backend.mutation(api.dashboardMcp.queueMessage, msgInput)).jobId, queued.jobId)

    const initialJob = await backend.query(api.dashboardMcp.readMessageJob, {
        bearerToken: rw.token,
        jobId: queued.jobId,
    })
    assert.equal(initialJob?.state, "queued")
    assert.equal(
        await backend.query(api.dashboardMcp.readMessageJob, { bearerToken: rw.token, jobId: "nonexistent" }),
        null,
    )

    const messagesView = await backend.query(api.dashboardMcp.readConfig, {
        bearerToken: rw.token,
        family: "messages",
    })
    assert.ok("jobs" in messagesView)
    assert.equal(messagesView.jobs[0]?.id, queued.jobId)

    const post = async (route: string, body: object) => {
        const res = await botCall(backend, route, { serverId: "10", ...body })
        assert.equal(res.status, 200, JSON.stringify(await res.clone().json()))
        return res.json() as Promise<Record<string, any>>
    }

    const ready = await post("/dashboard-messages/ready", {})
    assert.equal(ready.jobs[0]!.id, queued.jobId)

    const context = {
        originServerId: "10",
        jobId: queued.jobId,
        actorId: "20",
        managerAuthorized: true,
        observedAt: now,
        botId: "60",
        channelId: "50",
    }
    const reserved = await post("/dashboard-messages/reserve", context)
    const grant = reserved.grant as {
        postNo: number
        attemptId: string
        generation: number
        sourceId: string
        source: { type: string }
    }
    assert.equal(grant.source.type, "dashboard-message")
    assert.deepEqual(
        await backend.run(async (ctx) =>
            (await ctx.db.query("dashboardMcpTokens").collect()).map((t) => t.creatorCheckAt),
        ),
        [now],
    )

    const binding = {
        postNo: grant.postNo,
        attemptId: grant.attemptId,
        generation: grant.generation,
        sourceId: grant.sourceId,
    }
    const dispatched = await post("/publishing/dispatch", {
        ...binding,
        claimToken: "b".repeat(32),
        dashboardContext: context,
    })
    assert.equal(dispatched.claimed, true)
    await post("/publishing/outcome", {
        ...binding,
        claimToken: "b".repeat(32),
        outcome: "sent",
        messageId: "71",
    })
    const completed = await post("/dashboard-messages/complete", { jobId: queued.jobId })
    assert.equal(completed.job.state, "sent")
    assert.equal(completed.job.messageId, "71")

    const doneJob = await backend.query(api.dashboardMcp.readMessageJob, {
        bearerToken: rw.token,
        jobId: queued.jobId,
    })
    assert.equal(doneJob?.state, "sent")
    assert.equal(doneJob?.messageId, "71")

    const audit = await backend.query(api.dashboardMcp.readAuditLog, {
        bearerToken: rw.token,
        feature: "publishing",
    })
    assert.ok(
        audit.entries.some(
            (entry) =>
                entry.source === "mcp" &&
                entry.actorName === "Manager (AI access: Message Agent)" &&
                entry.summary.includes("<#50>") &&
                entry.summary.includes(queued.jobId),
        ),
    )

    // Revoking the token immediately blocks reserving a queued message job
    const queued2 = await backend.mutation(api.dashboardMcp.queueMessage, {
        bearerToken: rw.token,
        requestId: "66666666-6666-4666-8666-666666666662",
        channelId: "50",
        content: { content: "After revoke" },
    })
    await backend.action(api.dashboardMcp.revoke, {
        sessionToken,
        serverId: "10",
        tokenId: rw.record.id,
    })
    const reserveAfterRevoke = await botCall(backend, "/dashboard-messages/reserve", {
        serverId: "10",
        ...context,
        jobId: queued2.jobId,
    })
    assert.equal(reserveAfterRevoke.status, 403)
})

test("MCP queueLogs executes metadata log updates, supports readConfig logs, and invalidates on revoke", async () => {
    const { backend, sessionToken } = await setupSession()
    const rw = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "Logs Agent",
        scope: "read-write",
        ttlDays: 30,
    })

    const initial = await backend.query(api.dashboardMcp.readConfig, { bearerToken: rw.token, family: "logs" })
    assert.ok("settings" in initial && "configRevision" in initial.settings)
    assert.equal(initial.settings.configRevision, 0)
    assert.equal(initial.settings.enabled, false)

    const queued = await backend.mutation(api.dashboardMcp.queueLogs, {
        bearerToken: rw.token,
        requestId: "77777777-7777-4777-8777-777777777771",
        expectedConfigRevision: 0,
        operation: { type: "module", expectedRevision: 1, enabled: true },
    })
    assert.equal(queued.queued, true)
    assert.ok(queued.jobId)

    const queuedJob = await backend.query(api.dashboardMcp.readLogsJob, {
        bearerToken: rw.token,
        jobId: queued.jobId,
    })
    assert.equal(queuedJob?.state, "queued")
    assert.equal(
        await backend.query(api.dashboardMcp.readLogsJob, { bearerToken: rw.token, jobId: "nonexistent" }),
        null,
    )

    const readyRes = await botCall(backend, "/dashboard-metadata/ready", { serverId: "10" })
    assert.equal(readyRes.status, 200)
    const ready = (await readyRes.json()) as { jobs: Array<{ id: string }> }
    assert.equal(ready.jobs[0]!.id, queued.jobId)

    const execRes = await botCall(backend, "/dashboard-metadata/execute", {
        serverId: "10",
        originServerId: "10",
        jobId: queued.jobId,
        actorId: "20",
        managerAuthorized: true,
        observedAt: now,
    })
    assert.equal(execRes.status, 200)
    const executed = (await execRes.json()) as { job: { state: string }; settings: { enabled: boolean } }
    assert.equal(executed.job.state, "applied")
    assert.equal(executed.settings.enabled, true)
    assert.equal((await tokenRow(backend, "Logs Agent")).creatorCheckAt, now)

    const doneJob = await backend.query(api.dashboardMcp.readLogsJob, {
        bearerToken: rw.token,
        jobId: queued.jobId,
    })
    assert.equal(doneJob?.state, "applied")

    const updated = await backend.query(api.dashboardMcp.readConfig, { bearerToken: rw.token, family: "logs" })
    assert.ok("settings" in updated && "configRevision" in updated.settings)
    assert.equal(updated.settings.enabled, true)
    assert.equal(updated.settings.configRevision, 1)

    // Stale expectedConfigRevision returns a conflict without queuing
    const conflict = await backend.mutation(api.dashboardMcp.queueLogs, {
        bearerToken: rw.token,
        requestId: "77777777-7777-4777-8777-777777777772",
        expectedConfigRevision: 0,
        operation: { type: "webhook-posts", expectedRevision: 2, enabled: true },
    })
    assert.deepEqual(conflict, { queued: false, conflict: true, revision: 1 })

    const audit = await backend.query(api.dashboardMcp.readAuditLog, { bearerToken: rw.token, feature: "logs" })
    assert.ok(
        audit.entries.some((entry) => entry.source === "mcp" && entry.actorName === "Manager (AI access: Logs Agent)"),
    )

    // Revoking the token fails any queued metadata job on execute
    const queued2 = await backend.mutation(api.dashboardMcp.queueLogs, {
        bearerToken: rw.token,
        requestId: "77777777-7777-4777-8777-777777777773",
        expectedConfigRevision: 1,
        operation: { type: "webhook-posts", expectedRevision: 2, enabled: true },
    })
    await backend.action(api.dashboardMcp.revoke, {
        sessionToken,
        serverId: "10",
        tokenId: rw.record.id,
    })
    const execAfterRevoke = await botCall(backend, "/dashboard-metadata/execute", {
        serverId: "10",
        originServerId: "10",
        jobId: queued2.jobId,
        actorId: "20",
        managerAuthorized: true,
        observedAt: now,
    })
    const failed = (await execAfterRevoke.json()) as { job: { state: string } }
    assert.equal(failed.job.state, "failed")
})

test("MCP updateAnalytics, readConfig analytics and readConfig recovery work end to end", async () => {
    const { backend, sessionToken } = await setupSession()
    const rw = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "Analytics Agent",
        scope: "read-write",
        ttlDays: 30,
    })

    const initialAnalytics = await backend.query(api.dashboardMcp.readConfig, {
        bearerToken: rw.token,
        family: "analytics",
    })
    assert.ok("enabled" in initialAnalytics && "topChannels" in initialAnalytics)
    assert.equal(initialAnalytics.enabled, false)
    assert.equal(initialAnalytics.revision, 0)
    assert.equal(initialAnalytics.range, 7)
    assert.equal(initialAnalytics.channelId, null)

    const savedJob = await backend.mutation(api.dashboardMcp.updateAnalytics, {
        bearerToken: rw.token,
        expectedRevision: 0,
        enabled: true,
    })
    const saved = await confirmSave(backend, rw.token, savedJob.jobId)
    assert.equal(saved.saved, true)
    assert.equal(saved.revision, 1)

    const staleJob = await backend.mutation(api.dashboardMcp.updateAnalytics, {
        bearerToken: rw.token,
        expectedRevision: 0,
        enabled: false,
    })
    const stale = await confirmSave(backend, rw.token, staleJob.jobId)
    assert.equal(stale.saved, false)
    if (!stale.saved) assert.equal(stale.conflict, true)

    const filteredAnalytics = await backend.query(api.dashboardMcp.readConfig, {
        bearerToken: rw.token,
        family: "analytics",
        range: 30,
        channelId: "50",
    })
    assert.ok("enabled" in filteredAnalytics && "topChannels" in filteredAnalytics)
    assert.equal(filteredAnalytics.enabled, true)
    assert.equal(filteredAnalytics.revision, 1)
    assert.equal(filteredAnalytics.range, 30)
    assert.equal(filteredAnalytics.channelId, "50")
    assert.equal(filteredAnalytics.fieldMeta?.enabled?.source, "mcp")

    const audit = await backend.query(api.dashboardMcp.readAuditLog, {
        bearerToken: rw.token,
        feature: "analytics",
    })
    assert.equal(audit.entries.length, 1)
    assert.equal(audit.entries[0]!.source, "mcp")
    assert.equal(audit.entries[0]!.actorName, "Manager (AI access: Analytics Agent)")
    assert.equal(audit.entries[0]!.detail, true)

    const detail = await backend.query(api.dashboardMcp.readAuditEntry, {
        bearerToken: rw.token,
        entryId: audit.entries[0]!.id,
    })
    assert.deepEqual(detail, {
        changes: [{ path: "enabled", before: false, after: true }],
        more: 0,
    })

    // Seed a stopped role withdrawal and verify readConfig("recovery") returns it
    await backend.run(async (ctx) => {
        await ctx.db.insert("roleWithdrawals", {
            serverId: "10",
            consumerKey: "autorole:1",
            deletePanel: false,
            status: "blocked",
            step: 1,
            createdAt: now - 1000,
        })
    })
    const inbox = await backend.query(api.dashboardMcp.readConfig, {
        bearerToken: rw.token,
        family: "recovery",
    })
    assert.ok("entries" in inbox && "truncated" in inbox)
    assert.ok(inbox.entries.some((entry) => entry.kind === "work" && entry.source === "removals"))

    const olderPage = await backend.query(api.dashboardMcp.readConfig, {
        bearerToken: rw.token,
        family: "recovery",
        removalsBefore: now - 5000,
    })
    assert.ok("entries" in olderPage && "truncated" in olderPage)
    assert.equal(olderPage.entries.length, 0)
})

test("MCP structure endpoints read, preview, and save channel changes with mcp audit attribution", async () => {
    const { backend, sessionToken } = await setupSession()
    const readOnly = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "Structure Reader",
        scope: "read",
        ttlDays: 30,
    })
    const rw = await backend.action(api.dashboardMcp.create, {
        sessionToken,
        serverId: "10",
        name: "Structure Agent",
        scope: "read-write",
        ttlDays: 30,
    })

    assert.equal(await backend.query(api.dashboardMcp.readStructure, { bearerToken: readOnly.token }), null)
    assert.deepEqual(await backend.mutation(api.dashboardMcp.requestStructure, { bearerToken: readOnly.token }), {
        status: "queued",
    })
    assert.deepEqual(await backend.mutation(api.dashboardMcp.requestStructure, { bearerToken: readOnly.token }), {
        status: "already_queued",
    })

    const base: StructureEntry[] = [
        { id: "100", type: "category", name: "Info", parentId: null },
        { id: "101", type: "text", name: "rules", parentId: "100" },
        { id: "200", type: "category", name: "Chat", parentId: null },
        { id: "201", type: "text", name: "general", parentId: "200" },
    ]
    const draft: StructureEntry[] = base.map((entry) => (entry.id === "201" ? { ...entry, name: "chat" } : entry))

    const readyReadRes = await botCall(backend, "/structure/ready", { serverId: "10" })
    const readyRead = (await readyReadRes.json()) as { jobs: Array<{ userId: string; requestedAt: number }> }
    assert.equal(readyRead.jobs[0]!.userId, "20")

    const answerRes = await botCall(backend, "/structure/answer", {
        serverId: "10",
        originServerId: "10",
        userId: "20",
        requestedAt: now,
        work: "read",
        read: {
            channels: base.map((entry) => ({ ...entry, manage: true })),
            threads: [],
            threadsTruncated: false,
        },
    })
    assert.equal(answerRes.status, 200)

    const view = await backend.query(api.dashboardMcp.readStructure, { bearerToken: readOnly.token })
    assert.equal(view?.state, "done")
    assert.equal(view?.read?.channels.length, 4)

    const preview = await backend.query(api.dashboardMcp.previewStructure, {
        bearerToken: readOnly.token,
        base,
        draft,
    })
    assert.equal(preview?.items.length, 1)
    assert.equal(preview?.items[0]!.change.type, "rename")
    assert.equal(preview?.items[0]!.disposition, "apply")

    now += 1000
    // A different active grant for this same manager must never keep another token's save alive.
    for (const reason of ["revoked", "expired", "unbound"]) {
        const temporary = await backend.action(api.dashboardMcp.create, {
            sessionToken,
            serverId: "10",
            name: reason,
            scope: "read-write",
            ttlDays: 1,
        })
        const pending = await backend.mutation(api.dashboardMcp.saveStructure, {
            bearerToken: temporary.token,
            base,
            draft,
        })
        assert.equal(pending.queued, true)
        if (reason === "revoked") {
            await backend.action(api.dashboardMcp.revoke, {
                sessionToken,
                serverId: "10",
                tokenId: temporary.record.id,
            })
        } else {
            await backend.run(async (ctx) => {
                const row = await ctx.db.query("dashboardStructureJobs").unique()
                assert.equal(row?.mcpTokenId, temporary.record.id)
                if (reason === "expired") await ctx.db.patch(row!.mcpTokenId!, { expiresAt: now })
                else await ctx.db.patch(row!._id, { mcpTokenId: undefined })
            })
        }
        const denied = await botCall(backend, "/structure/claim", {
            serverId: "10",
            originServerId: "10",
            userId: "20",
            requestedAt: pending.requestedAt,
            current: base.map((entry) => ({ ...entry, manage: true })),
        })
        assert.deepEqual(await denied.json(), { claimed: false, applyUntil: 0, apply: [] })
        assert.equal(
            (await backend.query(api.dashboardMcp.readStructure, { bearerToken: rw.token }))?.failure,
            "access",
        )
        now += 1000
    }

    const savedAt = now
    const queuedSave = await backend.mutation(api.dashboardMcp.saveStructure, {
        bearerToken: rw.token,
        base,
        draft,
    })
    assert.deepEqual(queuedSave, { queued: true, requestedAt: savedAt })

    const claimRes = await botCall(backend, "/structure/claim", {
        serverId: "10",
        originServerId: "10",
        userId: "20",
        requestedAt: savedAt,
        current: base.map((entry) => ({ ...entry, manage: true })),
    })
    const claimed = (await claimRes.json()) as { claimed: boolean; apply: Array<{ itemNo: number }> }
    assert.equal(claimed.claimed, true)
    assert.equal(claimed.apply.length, 1)

    const recordRes = await botCall(backend, "/structure/record", {
        serverId: "10",
        userId: "20",
        requestedAt: savedAt,
        results: [{ itemNo: 1, outcome: "applied" }],
    })
    assert.equal(recordRes.status, 200)

    const refresh = await backend.run((ctx) => ctx.db.query("dashboardStructureJobs").unique())
    assert.equal(refresh?.work.type, "read")
    assert.equal(refresh?.mcpTokenId, undefined)
    const afterSave = await backend.query(api.dashboardMcp.readStructure, { bearerToken: rw.token })
    assert.equal(afterSave?.save?.results[0]?.outcome, "applied")

    const audit = await backend.query(api.dashboardMcp.readAuditLog, {
        bearerToken: rw.token,
        feature: "structure",
    })
    assert.equal(audit.entries.length, 1)
    assert.equal(audit.entries[0]!.source, "mcp")
    assert.equal(audit.entries[0]!.actorName, "Manager (AI access: Structure Agent)")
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
        /at most 10 working AI access keys/,
    )
})

test("A key without an expiry still works years later, and the clean-up never takes it", async () => {
    const { backend, sessionToken } = await setupSession()
    const auth = { sessionToken, serverId: "10" }
    const { token, record } = await backend.action(api.dashboardMcp.create, {
        ...auth,
        name: "Home server",
        scope: "read-write",
        ttlDays: null,
    })
    assert.equal(record.expiresAt, MCP_NO_EXPIRY)
    // A change it queues still ends after its two minutes
    const { jobId } = await backend.mutation(api.dashboardMcp.queueMessage, {
        bearerToken: token,
        channelId: "50",
        content: { content: "Hello" },
        requestId: "7f1c8a52-3f0e-4c39-8a43-1f6f0b5f9d10",
    })
    const waiting = await backend.run(async (ctx) => ctx.db.get(ctx.db.normalizeId("dashboardMessageJobs", jobId)!))
    assert.equal(waiting!.expiresAt, now + 120000)
    const audit = await backend.query(api.auditLog.page, { ...auth, feature: "mcp", cursor: null })
    assert.ok(audit.entries.some(({ summary }) => summary.includes("without an expiry")))

    const start = now
    now += 3650 * 86400000
    try {
        await backend.run((ctx) => cleanupMcpTokens(ctx, now))
        const seen = await backend.query(api.dashboardMcp.capabilities, { bearerToken: token })
        assert.deepEqual(seen, { scope: "read-write", readMessages: false })
    } finally {
        now = start
    }
    for (const ttlDays of [0, 91, 1.5])
        await assert.rejects(
            backend.action(api.dashboardMcp.create, { ...auth, name: "Odd", scope: "read", ttlDays }),
            ConvexError,
        )
})

test("Rolling a key gives a new one with the same rights and stops the old one with its waiting changes", async () => {
    const { backend, sessionToken } = await setupSession()
    const auth = { sessionToken, serverId: "10" }
    const create = (name: string, extra: object = {}) =>
        backend.action(api.dashboardMcp.create, { ...auth, name, scope: "read", ttlDays: 7, ...extra })
    const reader = await create("Reader", { readMessages: true, channelFilterMode: "denylist", channelIds: ["123"] })
    const writer = await create("Writer", { scope: "read-write" })
    // Even a server with every key in use can roll one
    for (let index = 2; index < MCP_MAX_TOKENS_PER_SERVER; index++) await create(`Client ${index}`)

    const rolled = await backend.action(api.dashboardMcp.roll, { ...auth, tokenId: reader.record.id, ttlDays: null })
    assert.notEqual(rolled.token, reader.token)
    const { id, tokenPrefix, createdAt, expiresAt, ...same } = rolled.record
    assert.deepEqual(
        { ...reader.record, id, tokenPrefix, createdAt, expiresAt },
        { ...same, id, tokenPrefix, createdAt, expiresAt },
    )
    assert.equal(expiresAt, MCP_NO_EXPIRY)
    assert.ok(rolled.token.startsWith(tokenPrefix))
    await assert.rejects(
        backend.query(api.dashboardMcp.capabilities, { bearerToken: reader.token }),
        /ended or was removed/,
    )
    assert.deepEqual(await backend.query(api.dashboardMcp.capabilities, { bearerToken: rolled.token }), {
        scope: "read",
        readMessages: true,
    })

    const { jobId } = await backend.mutation(api.dashboardMcp.queueMessage, {
        bearerToken: writer.token,
        channelId: "50",
        content: { content: "Hello" },
        requestId: "7f1c8a52-3f0e-4c39-8a43-1f6f0b5f9d11",
    })
    const granted = () =>
        backend.run(async (ctx) =>
            liveGrant(ctx, (await ctx.db.get(ctx.db.normalizeId("dashboardMessageJobs", jobId)!))!),
        )
    assert.ok(await granted())
    await backend.action(api.dashboardMcp.roll, { ...auth, tokenId: writer.record.id, ttlDays: 30 })
    assert.equal(await granted(), null)

    const listed = await backend.query(api.dashboardMcp.list, auth)
    assert.equal(listed.tokens.filter((row) => row.revokedAt === undefined).length, MCP_MAX_TOKENS_PER_SERVER)
    const audit = await backend.query(api.auditLog.page, { ...auth, feature: "mcp", cursor: null })
    const entry = audit.entries.find(({ summary }) => summary.startsWith('Rolled the key "Reader"'))!
    assert.ok(entry.summary.includes("without an expiry"))
    assert.ok(!JSON.stringify(audit.entries).includes(rolled.token))
})

test("Whoever rolls a key becomes its creator, and only a manager of its server can roll one that works", async () => {
    const { backend, sessionToken } = await setupSession()
    const auth = { sessionToken, serverId: "10" }
    const create = (name: string) =>
        backend.action(api.dashboardMcp.create, { ...auth, name, scope: "read-write", ttlDays: 1 })
    const patch = (tokenId: string, change: object) =>
        backend.run((ctx) => ctx.db.patch(ctx.db.normalizeId("dashboardMcpTokens", tokenId)!, change))
    const { record } = await create("Owner's laptop")
    const roll = { ...auth, tokenId: record.id, ttlDays: 7 }
    // Someone else made it and no longer manages the server
    await patch(record.id, { createdByUserId: "21", createdByUserName: "Former owner", creatorManages: false })
    await assert.rejects(backend.action(api.dashboardMcp.roll, { ...roll, sessionToken: "invalid" }), /Sign in/)
    await assert.rejects(backend.action(api.dashboardMcp.roll, { ...roll, serverId: "11" }), /Manage community/)
    const rolled = await backend.action(api.dashboardMcp.roll, roll)
    assert.equal(rolled.record.createdByUserId, "20")
    assert.notEqual(rolled.record.createdByUserName, "Former owner")
    assert.equal(rolled.record.creatorManages, undefined)
    await backend.query(api.dashboardMcp.capabilities, { bearerToken: rolled.token })

    await assert.rejects(backend.action(api.dashboardMcp.roll, roll), /no longer works/)
    const ended = await create("Ended")
    await patch(ended.record.id, { expiresAt: now })
    await assert.rejects(
        backend.action(api.dashboardMcp.roll, { ...roll, tokenId: ended.record.id }),
        /no longer works/,
    )
    const foreign = await create("Other server")
    await patch(foreign.record.id, { serverId: "11" })
    await assert.rejects(
        backend.action(api.dashboardMcp.roll, { ...roll, tokenId: foreign.record.id }),
        /does not exist/,
    )
})

test("renaming an active MCP token changes only its label and records one audit entry per change", async () => {
    const { backend, sessionToken } = await setupSession()
    const auth = { sessionToken, serverId: "10" }
    const { token, record } = await backend.action(api.dashboardMcp.create, {
        ...auth,
        name: "Inspector",
        scope: "read",
        ttlDays: 7,
        readMessages: true,
        channelIds: ["123"],
    })
    const rename = { ...auth, tokenId: record.id, name: "  Review client  " }
    await backend.action(api.dashboardMcp.rename, rename)
    await backend.action(api.dashboardMcp.rename, rename)
    const listed = await backend.query(api.dashboardMcp.list, auth)
    assert.deepEqual(listed.tokens, [{ ...record, name: "Review client" }])
    const overview = await backend.query(api.dashboardMcp.readOverview, { bearerToken: token })
    assert.equal(overview.tokenName, "Review client")
    const audit = await backend.query(api.auditLog.page, { ...auth, feature: "mcp", cursor: null })
    assert.equal(audit.entries.length, 2)
    assert.ok(audit.entries.some(({ summary }) => summary.includes(record.name) && summary.includes("Review client")))
    assert.ok(!JSON.stringify(audit.entries).includes(record.tokenPrefix))
})

test("MCP renames require a valid label, a manager of the same server and a still active token", async () => {
    const { backend, sessionToken } = await setupSession()
    const auth = { sessionToken, serverId: "10" }
    const create = (name: string) =>
        backend.action(api.dashboardMcp.create, { ...auth, name, scope: "read", ttlDays: 1 })
    const { record } = await create("Inspector")
    const target = { ...auth, tokenId: record.id }
    const rename = { ...target, name: "Desktop" }
    for (const name of ["   ", "a".repeat(MCP_NAME_MAX_LENGTH + 1), "bad\nlabel"]) {
        await assert.rejects(backend.action(api.dashboardMcp.rename, { ...target, name }), /name of a key/)
    }
    await assert.rejects(backend.action(api.dashboardMcp.rename, { ...rename, sessionToken: "invalid" }), /Sign in/)
    await assert.rejects(backend.action(api.dashboardMcp.rename, { ...rename, serverId: "11" }), /Manage community/)
    const foreign = await create("Other server")
    await backend.run(async (ctx) => {
        const id = ctx.db.normalizeId("dashboardMcpTokens", foreign.record.id)!
        await ctx.db.patch(id, { serverId: "11" })
    })
    await assert.rejects(
        backend.action(api.dashboardMcp.rename, { ...rename, tokenId: foreign.record.id }),
        /does not exist/,
    )
    await backend.action(api.dashboardMcp.revoke, target)
    await assert.rejects(backend.action(api.dashboardMcp.rename, rename), /no longer works/)
    const expiring = await create("Temporary")
    await backend.run(async (ctx) => {
        const id = ctx.db.normalizeId("dashboardMcpTokens", expiring.record.id)!
        await ctx.db.patch(id, { expiresAt: now })
    })
    await assert.rejects(
        backend.action(api.dashboardMcp.rename, { ...rename, tokenId: expiring.record.id }),
        /no longer works/,
    )
})
