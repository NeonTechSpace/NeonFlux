import { DashboardOverviewSection } from "@neonflux/contracts/setup"
import assert from "node:assert/strict"
import { api } from "../convex/_generated/api.js"
import { tokenHash } from "../convex/dashboard.ts"
import { SETUP_CHECK_INTERVAL_MS, SETUP_CHECK_MS, readSetupSections } from "../convex/setupCheck.ts"
import { convexBackend } from "./convex-backend.ts"
import { botCall } from "./bot-service.ts"
import { defaultAlertSettings } from "../convex/alertsDomain.ts"
import { scopedTest, setTestEnv } from "./test-env.ts"
import { insertDocument } from "./schema-documents.ts"
import { defaultGreetings } from "../convex/greetingsDomain.ts"
import { defaultRolesSettings } from "../convex/rolesDomain.ts"

const modules = {
    "../convex/setupCheck.ts": () => import("../convex/setupCheck.ts"),
    "../convex/botService.ts": () => import("../convex/botService.ts"),
    "../convex/installations.ts": () => import("../convex/installations.ts"),
    "../convex/_generated/api.js": () => import("../convex/_generated/api.js"),
    "../convex/_generated/server.js": () => import("../convex/_generated/server.js"),
}
const keys = ["NEONFLUX_SERVER_ID", "NEONFLUX_SERVER_MODE", "NEONFLUX_BOT_API_SECRET"] as const
let now = Date.parse("2026-10-01T00:00:00Z")
const test = scopedTest({
    clearEnv: keys,
    env: { NEONFLUX_SERVER_ID: "10", NEONFLUX_BOT_API_SECRET: "synthetic-setup-check-secret-000000000000" },
    setup: (t) => {
        t.mock.method(Date, "now", () => now)
        t.mock.timers.enable({ apis: ["setTimeout"] })
    },
})
const backend = () => convexBackend(modules)
// A manager's dashboard session for server 10, as admission stores it
async function session(t: ReturnType<typeof backend>) {
    const sessionToken = "a".repeat(64)
    await t.run(async (ctx) => {
        await ctx.db.insert("dashboardSessions", {
            memberServers: [],
            tokenHash: await tokenHash(sessionToken),
            accessToken: "synthetic-sealed-token",
            userId: "20",
            userName: "Synthetic manager",
            servers: [{ id: "10", name: "Synthetic server" }],
            expiresAt: now + 3600000,
            lifetimeAt: now + 86400000,
        })
    })
    return { sessionToken, serverId: "10" }
}
const problem = { kind: "permissions", feature: "moderation", permissions: ["KickMembers"] }

test("the website asks the bot for a permission check, the bot answers once and the dashboard reads the answer", async () => {
    const t = backend(),
        args = await session(t)
    assert.equal(await t.query(api.setupCheck.view, args), null)
    assert.deepEqual(await t.mutation(api.setupCheck.request, args), { status: "queued" })
    assert.deepEqual(await t.mutation(api.setupCheck.request, args), { status: "already_queued" })
    assert.deepEqual(await t.query(api.setupCheck.view, args), {
        serverId: "10",
        state: "queued",
        requestedAt: now,
        problems: [],
    })
    // The work dispatcher wakes the server's dashboard worker for it
    assert.deepEqual(
        ((await (await botCall(t, "/service/work", { cursor: null })).json()) as { kinds: { dashboard: string[] } })
            .kinds.dashboard,
        ["10"],
    )
    assert.deepEqual(await (await botCall(t, "/setup/ready", { serverId: "10" })).json(), { queued: true })
    assert.equal(
        (
            await botCall(t, "/setup/record", {
                serverId: "10",
                problems: [{ kind: "permissions", feature: "moderation", permissions: ["Kick members"] }],
            })
        ).status,
        400,
    )
    assert.deepEqual(await (await botCall(t, "/setup/record", { serverId: "10", problems: [problem] })).json(), {
        recorded: true,
    })
    assert.deepEqual(await (await botCall(t, "/setup/record", { serverId: "10", problems: [] })).json(), {
        recorded: false,
    })
    assert.deepEqual(await t.query(api.setupCheck.view, args), {
        serverId: "10",
        state: "done",
        requestedAt: now,
        checkedAt: now,
        problems: [problem],
    })
    // A refresh right after a check reports its cooldown, so the button cannot keep the bot reading Fluxer
    now += SETUP_CHECK_INTERVAL_MS - 1
    assert.deepEqual(await t.mutation(api.setupCheck.request, args), { status: "cooldown", retryAfterMs: 1 })
    assert.equal((await t.query(api.setupCheck.view, args))?.state, "done")
    now += 1
    assert.deepEqual(await t.mutation(api.setupCheck.request, args), { status: "queued" })
    assert.equal((await t.query(api.setupCheck.view, args))?.state, "queued")
    await assert.rejects(t.query(api.setupCheck.view, { ...args, serverId: "11" }))
})

test("what the bot says about itself reaches the dashboard with its answer, and a sentence in it is refused", async () => {
    const t = backend(),
        args = await session(t),
        report = {
            commit: "9363a5c",
            fluxerly: "1017.1.0",
            node: "26.15.0",
            startedAt: now - 1000,
            totals: { reconnects: 1, rateLimitWaits: 0, eventsDropped: 0, handlerFailures: 2 },
            failures: [{ error: "RolesStoreError", status: 503, operation: "evaluate", count: 2, lastAt: now }],
            fluxer: [{ code: "lifecycle.connectionLost", count: 1, lastAt: now }],
        },
        record = (body: object) =>
            botCall(t, "/setup/record", { serverId: "10", problems: [], unasked: true, ...body }),
        shown = async () => (await t.query(api.setupCheck.view, args))?.report
    assert.equal((await record({ report })).status, 200)
    assert.deepEqual(await shown(), report)
    const told = { ...report, failures: [{ ...report.failures[0]!, reason: "Synthetic member said hi" }] }
    assert.equal((await record({ report: told })).status, 400)
    assert.equal((await record({ report: { ...report, commit: "1456074443980800001" } })).status, 400)
    assert.deepEqual(await shown(), report)
    // An answer of a bot without one leaves nothing that could pass for the running bot
    assert.equal((await record({})).status, 200)
    assert.equal(await shown(), undefined)
})

test("a check the bot made on its own becomes the latest one, so the inbox drops a problem that was fixed", async () => {
    const t = backend(),
        args = await session(t),
        record = async (problems: unknown[], extra = {}) =>
            (await botCall(t, "/setup/record", { serverId: "10", problems, ...extra })).json(),
        shown = async () => (await t.query(api.setupCheck.view, args))?.problems
    // Nobody ever opened the website, so there is no check to answer
    assert.deepEqual(await record([problem]), { recorded: false })
    assert.deepEqual(await record([problem], { unasked: true }), { recorded: true })
    assert.deepEqual(await shown(), [problem])
    now += 1000
    assert.deepEqual(await record([], { unasked: true }), { recorded: true })
    assert.deepEqual(await shown(), [])
    assert.equal((await t.query(api.setupCheck.view, args))?.checkedAt, now)
})

test("the bot can report a missing permission for every overview section, including the dashboard link and security alerts", async () => {
    const t = backend(),
        args = await session(t)
    await t.mutation(api.setupCheck.request, args)
    const problems = [
        { kind: "permissions", feature: "sidebar", permissions: ["ManageChannels"] },
        { kind: "permissions", feature: "alerts", permissions: ["ViewAuditLog", "ManageGuild"] },
        { kind: "permissions", feature: "helpdesk", permissions: ["ManageThreads"] },
    ]
    assert.deepEqual(await (await botCall(t, "/setup/record", { serverId: "10", problems })).json(), { recorded: true })
    assert.deepEqual((await t.query(api.setupCheck.view, args))?.problems, problems)
})

test("a check the bot does not answer in time fails, and its late answer is dropped", async (tc) => {
    const t = backend(),
        args = await session(t)
    await t.mutation(api.setupCheck.request, args)
    now += SETUP_CHECK_MS
    await t.finishAllScheduledFunctions(() => tc.mock.timers.tick(SETUP_CHECK_MS))
    assert.equal((await t.query(api.setupCheck.view, args))?.state, "failed")
    assert.deepEqual(await (await botCall(t, "/setup/ready", { serverId: "10" })).json(), { queued: false })
    assert.deepEqual(await (await botCall(t, "/setup/record", { serverId: "10", problems: [problem] })).json(), {
        recorded: false,
    })
})

test("the bot reads every feature's state and the roles each enabled feature assigns", async () => {
    const t = backend()
    await t.run(async (ctx) => {
        await ctx.db.insert("roleSettings", {
            dashboardRevision: 0,
            serverId: "10",
            config: {
                panelsEnabled: false,
                verificationEnabled: false,
                autoroleEnabled: true,
                humansOnly: true,
                autoroleIds: ["40"],
                reservations: [{ userId: "21", roleIds: ["41", "40"] }],
                revision: 1,
            },
            nextPanelRevision: 1,
        })
    })
    const status = (await (await botCall(t, "/setup/status", { serverId: "10" })).json()) as {
        sections: { id: string; state: string }[]
        managedRoles: unknown[]
    }
    assert.equal(status.sections.length, DashboardOverviewSection.literals.length)
    assert.deepEqual(
        status.sections.find((row) => row.id === "alerts"),
        { id: "alerts", state: "off" },
    )
    assert.deepEqual(
        status.sections.find((row) => row.id === "autorole"),
        { id: "autorole", state: "on" },
    )
    assert.deepEqual(status.managedRoles, [{ feature: "autorole", roleIds: ["40", "41"] }])
})
test("rules verification with the website check is ready without Turnstile keys, and needs a step only when they cannot work", async () => {
    const t = backend(),
        mappings = [{ emoji: "✅", roleId: "40", prerequisiteRoleIds: [], exclusionRoleIds: [] }],
        settings = await t.run(async (ctx) => {
            await ctx.db.insert("rolePanels", {
                serverId: "10",
                name: "rules",
                kind: "verification",
                revision: 1,
                enabled: true,
                exclusive: false,
                mappings,
                withdrawing: false,
                published: {
                    revision: 1,
                    publishedAt: now,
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
            return ctx.db.insert("roleSettings", {
                serverId: "10",
                dashboardRevision: 0,
                nextPanelRevision: 2,
                config: { ...defaultRolesSettings(), verificationEnabled: true },
            })
        })
    const state = async () => {
        const status = (await (await botCall(t, "/setup/status", { serverId: "10" })).json()) as {
            sections: { id: string; state: string }[]
        }
        return status.sections.find((row) => row.id === "verification")?.state
    }
    setTestEnv({ NEONFLUX_WEBSITE_URL: "https://dashboard.example.test", TURNSTILE_SECRET_KEY: undefined })
    assert.equal(await state(), "on")
    setTestEnv({ TURNSTILE_SECRET_KEY: "synthetic-widget-secret" })
    assert.equal(await state(), "on")
    setTestEnv({ TURNSTILE_HOSTNAMES: "other.example.test" })
    // Cloudflare starts off, so keys that cannot work matter only once it is chosen
    assert.equal(await state(), "on")
    await t.run(async (ctx) => {
        const row = (await ctx.db.get(settings))!
        await ctx.db.patch(settings, { config: { ...row.config, turnstileEnabled: true } })
    })
    assert.equal(await state(), "setup")
    setTestEnv({ TURNSTILE_HOSTNAMES: undefined, TURNSTILE_SECRET_KEY: undefined, NEONFLUX_WEBSITE_URL: undefined })
})
test("the bot reads every role a feature assigns, with temporary role defaults first and one role of every grant", async () => {
    const t = backend(),
        picked = Array.from({ length: 150 }, (_, i) => String(1000 + i))
    await t.run(async (ctx) => {
        await ctx.db.insert("rolePickerSettings", {
            serverId: "10",
            enabled: true,
            menus: [
                { name: "first", mode: "multi", roleIds: picked.slice(0, 100) },
                { name: "second", mode: "multi", roleIds: picked.slice(100) },
            ],
        })
        await ctx.db.insert("temporaryRoleSettings", { serverId: "10", roles: [{ roleId: "701" }, { roleId: "700" }] })
        // 120 grants of one role end first, and a grant of another role ends after them
        for (let i = 0; i <= 120; i++)
            await ctx.db.insert("temporaryRoleGrants", {
                serverId: "10",
                userId: String(5000 + i),
                roleId: i < 120 ? "800" : "801",
                joinedAt: "2026-01-01T00:00:00.000Z",
                grantedBy: "20",
                generation: 1,
                endsAt: now + 60000 + i,
                nextCheckAt: now + 60000 + i,
                createdAt: now,
                updatedAt: now,
            })
    })
    const status = (await (await botCall(t, "/setup/status", { serverId: "10" })).json()) as {
        managedRoles: { feature: string; roleIds: string[] }[]
    }
    assert.deepEqual(status.managedRoles, [
        { feature: "rolepicker", roleIds: picked },
        { feature: "temproles", roleIds: ["701", "700", "800", "801"] },
    ])
})

test("a check stores every role that ranks above the bot, for every feature at once", async () => {
    const t = backend(),
        args = await session(t)
    await t.mutation(api.setupCheck.request, args)
    // Fluxer allows 250 roles, each named with up to 100 characters. Verification panels, level rewards and the checklist assign at most
    // 20, 20 and 1, and the other 43 problems name a role each with its dangerous permissions
    const role = (i: number) => ({ id: String(1000000000000000000n + BigInt(i)), name: "n".repeat(100) })
    const roles = (count: number) => Array.from({ length: count }, (_, i) => role(i))
    const problems = [
        ...(["autorole", "reaction", "rolepicker", "temproles"] as const).map((feature) => ({
            kind: "hierarchy",
            feature,
            roles: roles(250),
        })),
        { kind: "hierarchy", feature: "verification", roles: roles(20) },
        { kind: "hierarchy", feature: "leveling", roles: roles(20) },
        { kind: "hierarchy", feature: "onboarding", roles: roles(1) },
        ...Array.from({ length: 43 }, (_, i) => ({
            kind: "dangerous-role",
            role: role(i),
            permissions: [
                "Administrator",
                "ManageGuild",
                "ManageRoles",
                "ManageChannels",
                "ManageWebhooks",
                "BanMembers",
                "KickMembers",
                "ModerateMembers",
                "ManageMessages",
                "MentionEveryone",
            ],
            members: 100000,
        })),
    ]
    assert.deepEqual(await (await botCall(t, "/setup/record", { serverId: "10", problems })).json(), {
        recorded: true,
    })
    assert.deepEqual((await t.query(api.setupCheck.view, args))?.problems, problems)
})

test("events with discussion threads on are named, so the bot checks Create public threads", async () => {
    const t = backend()
    const read = async () =>
        ((await (await botCall(t, "/setup/status", { serverId: "10" })).json()) as { threadFeatures: string[] })
            .threadFeatures
    assert.deepEqual(await read(), [])
    await t.run(async (ctx) => {
        await ctx.db.insert("eventSettings", {
            serverId: "10",
            enabled: true,
            threads: true,
            revision: 2,
            nextEventNo: 1,
            nextOccurrenceNo: 1,
            definitions: 0,
            occurrences: 0,
            rsvps: 0,
            receipts: 0,
        })
    })
    assert.deepEqual(await read(), ["events"])
})

test("alert actions that are on with their alert are named, so the bot checks their own permissions", async () => {
    const t = backend()
    const read = async () =>
        ((await (await botCall(t, "/setup/status", { serverId: "10" })).json()) as { alertActions?: string[] })
            .alertActions
    assert.equal(await read(), undefined)
    await t.run(async (ctx) => {
        await ctx.db.insert("alertSettings", {
            serverId: "10",
            ...defaultAlertSettings(),
            bots: true,
            kickBots: true,
            deleteWebhooks: true,
            updatedAt: 1,
            updatedBy: "10",
        })
    })
    // The webhook action waits for its alert, so only the kick counts
    assert.deepEqual(await read(), ["kickBots"])
})
test("the bot reads the moderation staff roles, and the safety audit's problems are stored only when well formed", async () => {
    const t = backend(),
        args = await session(t)
    await t.run(async (ctx) => {
        await ctx.db.insert("moderationSettings", {
            serverId: "10",
            nextCaseNo: 1,
            nextAppealNo: 1,
            config: {
                staffRoleIds: { moderation: ["50"], cases: [], automod: [], security: ["51"], appeals: [] },
                logChannelId: null,
                manualModerationEnabled: true,
                automodEnabled: false,
                automodBotMessagesEnabled: false,
                automodMode: "dry-run",
                securityEnabled: false,
                securityMode: "dry-run",
                joinEnabled: false,
                joinThreshold: 10,
                joinWindowSeconds: 10,
                joinDefcon2: false,
                honeypotEnabled: false,
                honeypotChannelIds: [],
                watchlistEnabled: false,
                appealsEnabled: true,
                defcon: 3,
            },
        })
    })
    const status = (await (await botCall(t, "/setup/status", { serverId: "10" })).json()) as {
        staffRoleIds: Record<string, string[]>
    }
    assert.deepEqual(status.staffRoleIds, { moderation: ["50"], cases: [], automod: [], security: ["51"], appeals: [] })
    const audit = [
        { kind: "dangerous-role", role: { id: "10", name: "@everyone" }, permissions: ["BanMembers"] },
        { kind: "dangerous-role", role: { id: "60", name: "Member" }, permissions: ["Administrator"], members: 120 },
        {
            kind: "staff-permissions",
            staffClass: "moderation",
            role: { id: "50", name: "Mods" },
            permissions: ["KickMembers"],
        },
        { kind: "verification-bypass", features: ["autorole", "reaction"] },
    ]
    await t.mutation(api.setupCheck.request, args)
    for (const malformed of [
        { ...audit[1], members: -1 },
        { ...audit[2], staffClass: "owners" },
        { kind: "verification-bypass", features: ["general"] },
        { kind: "verification-bypass", features: [] },
    ]) {
        assert.equal((await botCall(t, "/setup/record", { serverId: "10", problems: [malformed] })).status, 400)
    }
    assert.deepEqual(await (await botCall(t, "/setup/record", { serverId: "10", problems: audit })).json(), {
        recorded: true,
    })
    assert.deepEqual((await t.query(api.setupCheck.view, args))?.problems, audit)
})

test("setup status exposes enabled security and invite log channels and records security-log-public problems", async () => {
    const t = backend(),
        args = await session(t)
    const { metadataState } = await import("../convex/metadataLogsStore.ts")
    await t.run(async (ctx) => {
        const logs = await metadataState(ctx, "10")
        await ctx.db.patch(logs._id, {
            enabled: true,
            routes: logs.routes.map((route) =>
                route.category === "security" ? { ...route, enabled: true, channelId: "701", ownerId: "20" } : route,
            ),
            eventRoutes: [
                { eventType: "invite-used", revision: 1, enabled: true, channelId: "702", ownerId: "20" },
                { eventType: "invite-create", revision: 1, enabled: true, channelId: "701", ownerId: "20" },
                { eventType: "invite-delete", revision: 1, enabled: false, channelId: "703", ownerId: "20" },
            ],
        })
    })
    const readStatus = async () =>
        (await (await botCall(t, "/setup/status", { serverId: "10" })).json()) as {
            securityLogChannelIds?: string[]
            reportChannelId?: string
        }
    const status = await readStatus()
    assert.deepEqual(status.securityLogChannelIds?.sort(), ["701", "702"])
    assert.equal("reportChannelId" in status, false)
    await t.mutation(api.setupCheck.request, args)
    const publicLogProblem = [
        { kind: "security-log-public", channel: { id: "701", name: "security-logs" } },
        { kind: "security-log-public", feature: "reports", channel: { id: "704", name: "reports" } },
    ]
    assert.deepEqual(await (await botCall(t, "/setup/record", { serverId: "10", problems: publicLogProblem })).json(), {
        recorded: true,
    })
    assert.deepEqual((await t.query(api.setupCheck.view, args))?.problems, publicLogProblem)
})

test("setupCheck.request returns queued, already_queued and cooldown with remaining milliseconds", async () => {
    const t = backend(),
        args = await session(t)
    assert.deepEqual(await t.mutation(api.setupCheck.request, args), { status: "queued" })
    assert.deepEqual(await t.mutation(api.setupCheck.request, args), { status: "already_queued" })
    assert.deepEqual(await (await botCall(t, "/setup/record", { serverId: "10", problems: [] })).json(), {
        recorded: true,
    })
    now += 3500
    assert.deepEqual(await t.mutation(api.setupCheck.request, args), {
        status: "cooldown",
        retryAfterMs: SETUP_CHECK_INTERVAL_MS - 3500,
    })
    now += SETUP_CHECK_INTERVAL_MS - 3500
    assert.deepEqual(await t.mutation(api.setupCheck.request, args), { status: "queued" })
})

test("Setup follows usable definitions, live schedules, ticket categories and nonempty role menus", async () => {
    const t = backend()
    const menu = { name: "colors", mode: "multi" as const, roleIds: [] }
    const category = {
        name: "support",
        revision: 1,
        enabled: false,
        visibility: "private" as const,
        description: "Help",
        parentId: null,
        supportRoleIds: [],
        questions: [],
        cannedReplies: [],
    }
    const ids = await t.run(async (ctx) => {
        await ctx.db.insert("responseSettings", { serverId: "10", customEnabled: true, autoEnabled: true })
        await insertDocument(ctx, "scheduleSettings", "10", { enabled: true, definitions: 1 })
        await insertDocument(ctx, "ticketSettings", "10", { config: { enabled: true, retentionDays: 30 } })
        await insertDocument(ctx, "schedules", "10", { enabled: true, cancelled: true })
        await insertDocument(ctx, "schedules", "10", { enabled: true, released: true })
        await insertDocument(ctx, "responseDefinitions", "10", { kind: "custom", name: "disabled" })
        await insertDocument(ctx, "responseDefinitions", "11", { kind: "auto", enabled: true })
        return {
            auto: await insertDocument(ctx, "responseDefinitions", "10", {
                kind: "auto",
                trigger: { mode: "exact", text: "hello" },
            }),
            custom: await insertDocument(ctx, "responseDefinitions", "10", { kind: "custom", name: "later" }),
            tickets: await ctx.db.insert("ticketCategories", { serverId: "10", config: category }),
            schedules: await insertDocument(ctx, "schedules", "10", { enabled: false }),
            rolepicker: await ctx.db.insert("rolePickerSettings", { serverId: "10", enabled: true, menus: [menu] }),
        }
    })
    const check = async (expected: "setup" | "on") => {
        const sections = await t.run((ctx) => readSetupSections(ctx, "10"))
        for (const id of Object.keys(ids)) assert.equal(sections.find((row) => row.id === id)?.state, expected, id)
    }
    await check("setup")
    await t.run(async (ctx) => {
        await ctx.db.patch(ids.auto, { enabled: true })
        await ctx.db.patch(ids.custom, { enabled: true })
        await ctx.db.patch(ids.tickets, { config: { ...category, enabled: true } })
        await ctx.db.patch(ids.schedules, { enabled: true })
        await ctx.db.patch(ids.rolepicker, { menus: [menu, { ...menu, name: "games", roleIds: ["40"] }] })
    })
    await check("on")
    await t.run(async (ctx) => {
        await ctx.db.patch(ids.auto, { enabled: false })
        await ctx.db.delete(ids.custom)
        await ctx.db.delete(ids.tickets)
        await ctx.db.patch(ids.schedules, { released: true })
        await ctx.db.patch(ids.rolepicker, { menus: [menu] })
    })
    await check("setup")
})

test("A greeting after the verification needs a step until newcomers can verify", async () => {
    const t = backend()
    const config = (timing: "join" | "verified") => {
        const settings = defaultGreetings()
        return {
            ...settings,
            routes: {
                ...settings.routes,
                welcome: { revision: 2, enabled: true, timing, channelId: "50", content: { content: "Hi" } },
            },
        }
    }
    const row = await t.run((ctx) =>
        insertDocument(ctx, "greetingSettings", "10", {
            config: config("verified"),
            activatedAt: { welcome: now, dm: 0, goodbye: 0 },
            nextGeneration: 1,
            nextDeliveryNo: 1,
            nextClaimAt: 0,
        }),
    )
    const state = async () =>
        (await t.run((ctx) => readSetupSections(ctx, "10"))).find((section) => section.id === "greetings")?.state
    assert.equal(await state(), "setup")
    await t.run((ctx) => ctx.db.patch(row, { config: config("join") }))
    assert.equal(await state(), "on")
})

test("A newcomer checklist needs a step while the greeting it goes with is off", async () => {
    const t = backend()
    const settings = defaultGreetings(),
        config = (enabled: boolean) => ({
            ...settings,
            routes: { ...settings.routes, dm: { ...settings.routes.dm, enabled } },
        })
    const greetings = await t.run(async (ctx) => {
        await ctx.db.insert("onboardingSettings", {
            serverId: "10",
            enabled: true,
            delivery: "dm",
            steps: [{ type: "rules" }],
            completionRoleId: null,
        })
        return insertDocument(ctx, "greetingSettings", "10", {
            config: config(false),
            activatedAt: { welcome: 0, dm: 0, goodbye: 0 },
            nextGeneration: 1,
            nextDeliveryNo: 1,
            nextClaimAt: 0,
        })
    })
    const state = async () =>
        (await t.run((ctx) => readSetupSections(ctx, "10"))).find((section) => section.id === "onboarding")?.state
    assert.equal(await state(), "setup")
    await t.run((ctx) => ctx.db.patch(greetings, { config: config(true) }))
    assert.equal(await state(), "on")
})

test("Reaction readiness requires an enabled, posted panel with usable mappings", async () => {
    const t = backend()
    const mappings = [{ emoji: "🟢", roleId: "40", prerequisiteRoleIds: [], exclusionRoleIds: [] }]
    const published = {
        revision: 2,
        publishedAt: now,
        postNo: 1,
        postGeneration: 1,
        channelId: "30",
        messageId: "50",
        botId: "60",
        content: { content: "Colors" },
        mappings,
        exclusive: false,
    }
    const panel = await t.run(async (ctx) => {
        await insertDocument(ctx, "roleSettings", "10", { config: { ...defaultRolesSettings(), panelsEnabled: true } })
        await insertDocument(ctx, "rolePanels", "10", {
            kind: "reaction",
            enabled: false,
            published,
            mappings,
            revision: 2,
        })
        return insertDocument(ctx, "rolePanels", "10", {
            kind: "reaction",
            enabled: true,
            name: "colors",
            revision: 2,
            mappings,
        })
    })
    const read = async () =>
        (await t.run((ctx) => readSetupSections(ctx, "10"))).find((row) => row.id === "reaction")?.state
    assert.equal(await read(), "setup")
    // The posted message works on while a newer version waits to be posted
    await t.run((ctx) => ctx.db.patch(panel, { published: { ...published, revision: 1 } }))
    assert.equal(await read(), "on")
    await t.run((ctx) => ctx.db.patch(panel, { published: { ...published, mappings: [] } }))
    assert.equal(await read(), "setup")
    await t.run((ctx) => ctx.db.patch(panel, { published }))
    assert.equal(await read(), "on")
    await t.run((ctx) => ctx.db.patch(panel, { withdrawing: true }))
    assert.equal(await read(), "setup")
})

test("Only a working board or active counter makes its enabled module ready", async () => {
    const t = backend()
    const { board, counter } = await t.run(async (ctx) => {
        await ctx.db.insert("boardSettings", { serverId: "10", enabled: true })
        await ctx.db.insert("counterSettings", { serverId: "10", enabled: true })
        await insertDocument(ctx, "boards", "10", { problem: "permission" })
        await insertDocument(ctx, "counters", "10", { enabled: false })
        return {
            board: await insertDocument(ctx, "boards", "10", { name: "second", problem: "channel" }),
            counter: await insertDocument(ctx, "counters", "10", { channelId: "2", enabled: false }),
        }
    })
    const read = async () =>
        (await t.run((ctx) => readSetupSections(ctx, "10")))
            .filter((row) => row.id === "boards" || row.id === "counters")
            .map((row) => row.state)
    assert.deepEqual(await read(), ["setup", "setup"])
    await t.run(async (ctx) => {
        await ctx.db.patch(board, { problem: undefined })
        await ctx.db.patch(counter, { enabled: true })
    })
    assert.deepEqual(await read(), ["on", "on"])
})
