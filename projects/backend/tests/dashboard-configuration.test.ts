import assert from "node:assert/strict"
import { api, internal } from "../convex/_generated/api.js"
import type { DashboardConfigurationFamily, DashboardConfigurationOperationMap } from "@neonflux/contracts/dashboard"
import { EVENTS_DESCRIPTION_LIMIT } from "@neonflux/contracts/events"
import { validateEventCalendar } from "../convex/eventsDomain.ts"
import { resolveCivilInstant } from "../convex/civilDomain.ts"
import { backupWriteConfig } from "../convex/backupWrites.ts"
import { configurationNativeTarget } from "../convex/configurationNative.ts"
import { convexBackend } from "./convex-backend.ts"
import { botCall } from "./bot-service.ts"
import { fluxerDiscovery, fluxerGuild, fluxerOAuthMe, scopedTest } from "./test-env.ts"

const modules = Object.fromEntries(
    [
        "dashboard",
        "dashboardConfiguration",
        "dashboardRoles",
        "dashboardMetadata",
        "dashboardMessages",
        "generalSettings",
        "responses",
        "moderation",
        "publishing",
        "greetings",
        "tickets",
        "leveling",
        "milestones",
        "suggestions",
        "cleanup",
        "events",
        "eventsWork",
        "eventsDelivery",
        "schedules",
        "schedulesWork",
        "metadataLogs",
        "botService",
        "_generated/api",
        "_generated/server",
    ].map((name) => [
        `../convex/${name}.${name.startsWith("_generated") ? "js" : "ts"}`,
        () => import(`../convex/${name}.${name.startsWith("_generated") ? "js" : "ts"}`),
    ]),
)
const now = Date.parse("2026-01-01T00:00:00Z"),
    secret = "synthetic-dashboard-configuration-test-secret"
let time = now
const test = scopedTest({
    env: {
        NEONFLUX_SERVER_ID: "10",
        FLUXER_CLIENT_ID: "30",
        NEONFLUX_BOT_API_SECRET: secret,
        NEONFLUX_SERVER_MODE: undefined,
    },
    setup: (t) => {
        t.mock.timers.enable({ apis: ["setTimeout"] })
        time = now
        t.mock.method(Date, "now", () => time)
        t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
            const url = String(input)
            if (url === "https://fluxer.com/.well-known/fluxer") return Response.json(fluxerDiscovery())
            if (url.endsWith("/v1/oauth2/@me"))
                return Response.json(fluxerOAuthMe({ clientId: "30", user: { id: "20", username: "Manager" } }))
            if (url.endsWith("/v1/users/@me/guilds?limit=100"))
                return Response.json([
                    fluxerGuild({ id: "10", name: "Synthetic server", owner_id: "99", permissions: "32" }),
                ])
            throw new Error("Unexpected synthetic provider request")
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
    },
    owner = { ...manager, userId: "99", isOwner: true }
const member = (userId: string) => ({
    userId,
    joinedAt: "2020-01-01T00:00:00Z",
    roleIds: [],
    isBot: false,
    timeoutUntil: null,
    canView: true,
    canReadHistory: true,
})
const context = (channelId = "50") => ({
    observedAt: now,
    actor: owner,
    channelId,
    botId: "999",
    botAuthorized: true,
    actorAuthorized: true,
    member: member("99"),
})
async function fixture() {
    const t = convexBackend(modules),
        session = await t.action(api.dashboard.admit, { accessToken: "synthetic-config-provider-token" }),
        args = { sessionToken: session.sessionToken, serverId: "10" }
    let sequence = 0
    const snapshot = (family: DashboardConfigurationFamily, cursors?: unknown) =>
        t.query(api.dashboardConfiguration.snapshot, { ...args, family, ...(cursors ? { cursors } : {}) })
    const queue = async <F extends DashboardConfigurationFamily>(
        family: F,
        operation: DashboardConfigurationOperationMap[F],
        expectedConfigRevision?: number,
    ) =>
        t.action(api.dashboardConfiguration.queue, {
            ...args,
            family,
            operation,
            expectedConfigRevision: expectedConfigRevision ?? (await snapshot(family)).configRevision,
            requestId: `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`,
        })
    const execute = async (jobId: string, extra: Record<string, unknown> = {}) => {
        const response = await botCall(t, "/dashboard-configuration/execute", {
            serverId: "10",
            originServerId: "10",
            jobId,
            actorId: "20",
            managerAuthorized: true,
            observedAt: now,
            actor: manager,
            ...extra,
        })
        const body = await response.json()
        assert.equal(response.status, 200, JSON.stringify(body))
        return body
    }
    const apply = async <F extends DashboardConfigurationFamily>(
        family: F,
        operation: DashboardConfigurationOperationMap[F],
        extra: Record<string, unknown> = {},
    ) => {
        const job = await queue(family, operation)
        assert(job.jobId)
        if (job.applied) return { job: { id: job.jobId, state: "applied" as const } }
        const result = await execute(job.jobId, extra)
        assert.equal(result.job.state, "applied")
        return result
    }
    const references = (channelIds: string[] = [], roleIds: string[] = []) => [
        ...channelIds.map((id) => ({ id, type: "channel", serverId: "10", exists: true })),
        ...roleIds.map((id) => ({ id, type: "role", serverId: "10", exists: true })),
    ]
    return { t, args, snapshot, queue, execute, apply, references }
}
test("All eleven configuration families accept real Manager authority and expose authored definitions only", async () => {
    const f = await fixture()
    for (const family of [
        "responses",
        "moderation",
        "publishing",
        "greetings",
        "tickets",
        "leveling",
        "milestones",
        "suggestions",
        "cleanup",
        "events",
        "schedules",
    ] as const)
        assert.equal((await f.snapshot(family)).configRevision, 0)
    await f.apply("responses", {
        kind: "custom",
        operation: {
            type: "definition-create",
            definition: {
                name: "hello",
                reply: { type: "text", text: "Hello" },
                channelIds: [],
                roleIds: [],
                cooldownSeconds: 15,
                priority: 0,
                enabled: true,
            },
        },
    })
    await f.apply("moderation", {
        type: "rule-create",
        rule: {
            name: "spam",
            type: "spam",
            enabled: true,
            priority: 0,
            action: "delete",
            threshold: 3,
            windowSeconds: 10,
            durationSeconds: 30,
            patterns: [],
            domainMode: "block",
            channelIds: [],
            exemptChannelIds: [],
            exemptRoleIds: [],
        },
    })
    await f.apply("moderation", { type: "rule-update", name: "spam", patch: { threshold: 5 } })
    await f.apply("moderation", { type: "watchlist-add", userId: "70", reason: "Synthetic authored reason" })
    await f.apply("publishing", {
        type: "draft-create",
        kind: "template",
        name: "welcome",
        content: { content: "Hello {user.name}" },
    })
    await f.apply(
        "greetings",
        {
            type: "configure",
            route: "welcome",
            channelId: "50",
            templateName: "welcome",
            expectedTemplateRevision: 1,
            timing: "join",
        },
        { context: { ...context(), actor: manager, member: member("20") }, references: f.references(["50"]) },
    )
    const ticket = {
        observedAt: now,
        actor: { ...manager, ...member("20"), privateChannelVerified: false, canSend: true },
        botId: "999",
        botAuthorized: true,
    }
    await f.apply(
        "tickets",
        {
            type: "category-create",
            name: "support",
            visibility: "private",
            description: "",
            parentId: null,
            supportRoleIds: [],
        },
        { context: ticket, roles: [] },
    )
    await f.apply("leveling", { type: "settings", expectedRevision: 1, patch: { xpPerMessage: 25 } })
    await f.apply("milestones", { type: "settings", expectedRevision: 1, enabled: true })
    await f.apply(
        "suggestions",
        { type: "configure", expectedRevision: 1, channelId: "50", ownerId: "99" },
        { context: context(), references: f.references(["50"]) },
    )
    const cleanup = {
        ...context(),
        channelType: 0,
        actorKind: "human",
        botKind: "bot",
        botMember: { ...member("999"), isBot: true },
    }
    await f.apply(
        "cleanup",
        { type: "configure", channelId: "50", ownerId: "99", expectedRevision: 0, ageMs: 3600000 },
        { context: cleanup, references: f.references(["50"]) },
    )
    await f.apply(
        "events",
        { type: "create", name: "event", title: "Event", description: "", channelId: "50", ownerId: "99" },
        { context: context(), references: f.references(["50"]) },
    )
    await f.apply(
        "events",
        {
            type: "content",
            eventNo: 1,
            expectedRevision: 1,
            title: "Event",
            description: "x".repeat(EVENTS_DESCRIPTION_LIMIT),
        },
        { context: context(), references: f.references(["50"]) },
    )
    const localMinute = "2026-01-02T10:00",
        resolved = resolveCivilInstant(localMinute, "UTC", "reject"),
        calendar = {
            localMinute,
            zone: "UTC",
            fold: "reject" as const,
            recurrence: { type: "none" as const },
            dates: [{ localMinute, dueAt: resolved.instantAt, offsetMinutes: resolved.offsetMinutes }],
        }
    await f.apply(
        "schedules",
        {
            type: "create",
            name: "daily",
            channelId: "50",
            source: { kind: "template", name: "welcome", revision: 1 },
            calendar: { localMinute, zone: "UTC", fold: "reject", recurrence: { type: "none" } },
        },
        { context: context(), references: f.references(["50"]), calendar },
    )
    const moderation = await f.snapshot("moderation")
    assert.equal(moderation.family, "moderation")
    if (moderation.family !== "moderation") throw new Error("Wrong family")
    assert.equal(moderation.data.rules[0]!.threshold, 5)
    assert.equal(moderation.data.watchlist[0]!.reason, "Synthetic authored reason")
    const all = await Promise.all(
        [
            "responses",
            "moderation",
            "publishing",
            "greetings",
            "tickets",
            "leveling",
            "milestones",
            "suggestions",
            "cleanup",
            "events",
            "schedules",
        ].map((family) => f.snapshot(family as DashboardConfigurationFamily)),
    )
    assert(all.every((section) => section.configRevision > 0))
    assert(!JSON.stringify(all).includes("synthetic-config-provider-token"))
    assert(!JSON.stringify(all).includes("targets"))
})
test("A ticket category deleted on the dashboard hands the bot its panel, so the message goes too", async () => {
    const f = await fixture()
    const ticket = {
        observedAt: now,
        actor: { ...manager, ...member("20"), privateChannelVerified: false, canSend: true },
        botId: "999",
        botAuthorized: true,
    }
    await f.apply(
        "tickets",
        {
            type: "category-create",
            name: "support",
            visibility: "private",
            description: "",
            parentId: null,
            supportRoleIds: [],
        },
        { context: ticket, roles: [] },
    )
    await f.t.run((ctx) =>
        ctx.db.insert("ticketPanels", {
            serverId: "10",
            categoryName: "support",
            channelId: "50",
            messageId: "60",
            createdAt: 1,
        }),
    )
    const deleted = await f.apply(
        "tickets",
        { type: "category-delete", name: "support", expectedRevision: 1 },
        { context: ticket },
    )
    assert.deepEqual(deleted.ticketPanel, { categoryName: "support", channelId: "50", messageId: "60", createdAt: 1 })
    assert.equal((await f.t.run((ctx) => ctx.db.query("ticketPanels").collect())).length, 0)
})
test("Immutable UUID retries, chat and backup drift, session revocation and native proof boundaries preserve newer configuration", async () => {
    const f = await fixture(),
        operation = { type: "settings" as const, expectedRevision: 1, patch: { xpPerMessage: 25 } },
        input = {
            ...f.args,
            family: "leveling" as const,
            operation,
            expectedConfigRevision: 0,
            requestId: "00000000-0000-4000-8000-111111111111",
        }
    // Pure-DB leveling settings commit directly and still preserve UUID idempotency
    const committed = await f.t.action(api.dashboardConfiguration.queue, input)
    assert.equal(committed.applied, true)
    assert(committed.jobId)
    assert.equal((await f.t.action(api.dashboardConfiguration.queue, input)).jobId, committed.jobId)
    await assert.rejects(
        f.t.action(api.dashboardConfiguration.queue, {
            ...input,
            operation: { ...operation, patch: { xpPerMessage: 26 } },
        }),
    )
    // Bot-routed response job (names a channel) queues and detects chat and backup drift on execute
    const pending = await f.queue("responses", {
        kind: "custom",
        operation: {
            type: "definition-create",
            definition: {
                name: "web",
                reply: { type: "text", text: "Web" },
                channelIds: ["50"],
                roleIds: [],
                cooldownSeconds: 0,
                priority: 0,
                enabled: true,
            },
        },
    })
    assert.equal(pending.queued, true)
    await f.t.mutation(internal.responses.manage, {
        request: {
            serverId: "10",
            messageId: "1000",
            createdAt: now,
            actorId: "99",
            adminAuthorized: true,
            kind: "custom",
            operation: { type: "create", name: "chat", reply: { type: "text", text: "Chat" } },
        },
    })
    assert.equal((await f.execute(pending.jobId!, { references: f.references(["50"]) })).job.state, "conflict")
    const backupPending = await f.queue("responses", {
        kind: "custom",
        operation: {
            type: "definition-create",
            definition: {
                name: "web2",
                reply: { type: "text", text: "Web2" },
                channelIds: ["50"],
                roleIds: [],
                cooldownSeconds: 0,
                priority: 0,
                enabled: true,
            },
        },
    })
    assert.equal(backupPending.queued, true)
    await f.t.run((ctx) =>
        backupWriteConfig(
            { ctx, serverId: "10", ownerId: "99", key: "backup:synthetic:1", roles: [], now },
            {
                family: "response",
                sourceId: "custom_restored",
                value: {
                    kind: "custom",
                    name: "restored",
                    reply: { type: "text", text: "Restored" },
                    channelIds: [],
                    roleIds: [],
                    cooldownSeconds: 0,
                    priority: 0,
                    enabled: true,
                },
            },
        ),
    )
    assert.equal((await f.execute(backupPending.jobId!, { references: f.references(["50"]) })).job.state, "conflict")
    const own = await f.queue("events", {
        type: "create",
        name: "owner",
        title: "Owner",
        channelId: "50",
        ownerId: "99",
    })
    await assert.rejects(
        f.t.mutation(internal.dashboardConfiguration.execute, {
            request: {
                serverId: "10",
                jobId: own.jobId,
                actorId: "20",
                managerAuthorized: true,
                observedAt: now,
                actor: manager,
                context: { ...context(), actor: manager },
                references: f.references(["50"]),
            },
        }),
    )
    await assert.rejects(
        f.t.action(api.dashboardConfiguration.queue, {
            ...input,
            requestId: "00000000-0000-4000-8000-222222222222",
            operation: { type: "settings", expectedRevision: 2, patch: { xpPerMessage: 30, unknown: true } },
            expectedConfigRevision: 1,
        }),
    )
    await f.t.mutation(internal.dashboard.revoke, { sessionToken: f.args.sessionToken })
    assert.equal(
        (await f.execute(own.jobId!, { context: context(), references: f.references(["50"]) })).job.state,
        "failed",
    )
})
test("Schedules, celebrations and greetings need Embed links only for content with an embed", async () => {
    const f = await fixture()
    await f.apply("publishing", { type: "draft-create", kind: "template", name: "text", content: { content: "Hello" } })
    await f.apply("publishing", {
        type: "draft-create",
        kind: "template",
        name: "rich",
        content: { content: "", embed: { title: "Notice" } },
    })
    const hasEmbed = <F extends DashboardConfigurationFamily>(
        family: F,
        operation: DashboardConfigurationOperationMap[F],
    ) => f.t.run(async (ctx) => (await configurationNativeTarget(ctx, "10", family, operation)).hasEmbed)
    const localMinute = "2026-01-02T10:00",
        resolved = resolveCivilInstant(localMinute, "UTC", "reject")
    const create = (name: string): DashboardConfigurationOperationMap["schedules"] => ({
        type: "create",
        name: "daily",
        channelId: "50",
        source: { kind: "template", name, revision: 1 },
        calendar: { localMinute, zone: "UTC", fold: "reject", recurrence: { type: "none" } },
    })
    assert.equal(await hasEmbed("schedules", create("text")), false)
    assert.equal(await hasEmbed("schedules", create("rich")), true)
    await f.apply("schedules", create("text"), {
        context: context(),
        references: f.references(["50"]),
        calendar: {
            localMinute,
            zone: "UTC",
            fold: "reject",
            recurrence: { type: "none" },
            dates: [{ localMinute, dueAt: resolved.instantAt, offsetMinutes: resolved.offsetMinutes }],
        },
    })
    assert.equal(
        await hasEmbed("schedules", { type: "destination", scheduleNo: 1, expectedRevision: 1, channelId: "51" }),
        false,
    )
    const configure = (name: string): DashboardConfigurationOperationMap["milestones"] => ({
        type: "configure",
        kind: "birthday",
        expectedRevision: 0,
        channelId: "50",
        zone: "UTC",
        time: "00:02",
        fold: "reject",
        template: { name, revision: 1 },
    })
    assert.equal(await hasEmbed("milestones", configure("text")), false)
    assert.equal(await hasEmbed("milestones", configure("rich")), true)
    await f.apply("milestones", configure("text"), { context: context(), references: f.references(["50"]) })
    const enable: DashboardConfigurationOperationMap["milestones"] = {
        type: "enable",
        kind: "birthday",
        expectedRevision: 1,
    }
    // A greeting follows its template, so an embed added to the template later needs Embed links too
    const greeting: DashboardConfigurationOperationMap["greetings"] = {
        type: "configure",
        route: "welcome",
        channelId: "50",
        templateName: "text",
        expectedTemplateRevision: 1,
        timing: "join",
    }
    await f.apply("greetings", greeting, {
        context: { ...context(), actor: manager, member: member("20") },
        references: f.references(["50"]),
    })
    await f.apply("publishing", {
        type: "draft-set",
        kind: "template",
        name: "text",
        expectedRevision: 1,
        content: { content: "Hello", embed: { title: "Notice" } },
    })
    assert.equal(await hasEmbed("greetings", greeting), true)
    assert.equal(await hasEmbed("greetings", { type: "module", route: "welcome", enabled: true }), true)
    assert.equal(await hasEmbed("greetings", { ...greeting, expectedTemplateRevision: 2 }), true)
    // A greeting written in one step posts text alone, and its channel is read like any other destination
    const written = { type: "set", route: "welcome", text: "Hi {user.name}", channelId: "61" } as const
    assert.deepEqual(await f.t.run((ctx) => configurationNativeTarget(ctx, "10", "greetings", written)), {
        channelId: "61",
        hasEmbed: false,
    })
    assert.equal(await hasEmbed("milestones", enable), true)
    // Once the template is gone, the route posts the text saved with it
    await f.apply("publishing", { type: "draft-delete", kind: "template", name: "text", expectedRevision: 2 })
    assert.equal(await hasEmbed("greetings", { type: "module", route: "welcome", enabled: true }), false)
    assert.equal(await hasEmbed("milestones", enable), false)
})
test("Turning a saved greeting or celebration back on checks the saved text when its template became invalid for the route", async () => {
    const f = await fixture()
    await f.apply("publishing", {
        type: "draft-create",
        kind: "template",
        name: "plain",
        content: { content: "Hello" },
    })
    const hasEmbed = <F extends DashboardConfigurationFamily>(
        family: F,
        operation: DashboardConfigurationOperationMap[F],
    ) => f.t.run(async (ctx) => (await configurationNativeTarget(ctx, "10", family, operation)).hasEmbed)
    await f.apply(
        "greetings",
        {
            type: "configure",
            route: "welcome",
            channelId: "50",
            templateName: "plain",
            expectedTemplateRevision: 1,
            timing: "join",
        },
        { context: { ...context(), actor: manager, member: member("20") }, references: f.references(["50"]) },
    )
    await f.apply(
        "milestones",
        {
            type: "configure",
            kind: "birthday",
            expectedRevision: 0,
            channelId: "50",
            zone: "UTC",
            time: "00:02",
            fold: "reject",
            template: { name: "plain", revision: 1 },
        },
        { context: context(), references: f.references(["50"]) },
    )
    // {years} fits neither a greeting nor a birthday, so both keep sending the plain text saved with them
    await f.apply("publishing", {
        type: "draft-set",
        kind: "template",
        name: "plain",
        expectedRevision: 1,
        content: { content: "{years} years", embed: { title: "Notice" } },
    })
    const enableGreeting = { type: "module", route: "welcome", enabled: true } as const,
        enableBirthday = { type: "enable", kind: "birthday", expectedRevision: 1 } as const
    assert.equal(await hasEmbed("greetings", enableGreeting), false)
    assert.equal(await hasEmbed("milestones", enableBirthday), false)
    await f.apply("greetings", enableGreeting, {
        context: { ...context(), actor: manager, member: member("20") },
        references: f.references(["50"]),
    })
    await f.apply("milestones", enableBirthday, { context: context(), references: f.references(["50"]) })
    const routes = await f.t.run(async (ctx) => ({
        greeting: (await ctx.db.query("greetingSettings").first())?.config.routes.welcome,
        birthday: await ctx.db.query("milestoneRoutes").first(),
    }))
    assert.equal(routes.greeting?.enabled, true)
    assert.equal(routes.greeting?.content?.content, "Hello")
    assert.equal(routes.birthday?.enabled, true)
    assert.equal(routes.birthday?.content.content, "Hello")
})
test("A dashboard honeypot change checks only the channels it adds, so a deleted saved channel does not block it", async () => {
    const f = await fixture()
    await f.apply(
        "moderation",
        { type: "settings", patch: { honeypotChannelIds: ["60", "61"] } },
        { references: f.references(["60", "61"]) },
    )
    // Channel 61 was deleted since, and the change adds 62
    const operation: DashboardConfigurationOperationMap["moderation"] = {
        type: "settings",
        patch: { honeypotChannelIds: ["60", "61", "62"] },
    }
    const target = await f.t.run((ctx) => configurationNativeTarget(ctx, "10", "moderation", operation))
    assert.deepEqual(target.channelIds, ["62"])
    await f.apply("moderation", operation, { references: f.references(["62"]) })
    const moderation = await f.snapshot("moderation")
    if (moderation.family !== "moderation") throw new Error("Wrong family")
    assert.deepEqual(moderation.data.settings.honeypotChannelIds, ["60", "61", "62"])
})
test("Dashboard event card grants retain the exact queue source and require both manager and organizer again at native claim", async () => {
    const f = await fixture()
    await f.apply("events", { type: "settings", expectedRevision: 1, enabled: true })
    await f.apply(
        "events",
        { type: "create", name: "card", title: "Card", channelId: "50", ownerId: "99" },
        { context: context(), references: f.references(["50"]) },
    )
    const localMinute = "2026-01-02T10:00",
        resolved = resolveCivilInstant(localMinute, "UTC", "reject"),
        calendar = validateEventCalendar(
            {
                localMinute,
                zone: "UTC",
                fold: "reject",
                durationMinutes: 60,
                recurrence: { type: "none" },
                dates: [
                    {
                        localMinute,
                        startsAt: resolved.instantAt,
                        endsAt: resolved.instantAt + 3600000,
                        offsetMinutes: resolved.offsetMinutes,
                    },
                ],
            },
            now,
        )
    const { dates, ...intent } = calendar
    await f.apply(
        "events",
        { type: "calendar", eventNo: 1, expectedRevision: 1, calendar: intent },
        { context: context(), references: f.references(["50"]), calendar },
    )
    const result = await f.apply(
            "events",
            { type: "publish", eventNo: 1, expectedRevision: 2 },
            { context: context(), references: f.references(["50"]) },
        ),
        grant = result.grant
    assert(grant)
    assert.equal(grant.sourceId, result.job.id)
    assert.deepEqual(grant.source, {
        type: "dashboard-configuration",
        family: "events",
        jobId: result.job.id,
        createdAt: now,
    })
    assert.equal(grant.actorId, "99")
    const claim = {
        serverId: "10",
        postNo: grant.postNo,
        attemptId: grant.attemptId,
        generation: grant.generation,
        sourceId: grant.sourceId,
        claimToken: "a".repeat(32),
        eventContext: context(),
        dashboardContext: {
            jobId: result.job.id,
            actorId: "20",
            managerAuthorized: true,
            observedAt: now,
            botId: "999",
            channelId: "50",
        },
    }
    await assert.rejects(
        f.t.mutation(internal.publishing.dispatch, {
            request: { ...claim, dashboardContext: { ...claim.dashboardContext, managerAuthorized: false } },
        }),
    )
    await assert.rejects(
        f.t.mutation(internal.publishing.dispatch, {
            request: { ...claim, eventContext: { ...context(), actor: manager } },
        }),
    )
    assert.equal((await f.t.mutation(internal.publishing.dispatch, { request: claim })).claimed, true)
    assert.equal((await f.t.mutation(internal.publishing.dispatch, { request: claim })).claimed, false)
})
test("Scoped bounded authored pages cover both response kinds and moderation collections without private history", async () => {
    const f = await fixture()
    await f.t.run(async (ctx) => {
        for (let i = 0; i < 45; i++)
            await ctx.db.insert("responseDefinitions", {
                serverId: "10",
                kind: i < 24 ? "custom" : "auto",
                name: `item${String(i).padStart(2, "0")}`,
                reply: { type: "text", text: "Synthetic" },
                ...(i < 24 ? {} : { trigger: { mode: "exact", text: "Synthetic" } }),
                channelIds: [],
                roleIds: [],
                cooldownSeconds: 0,
                priority: 0,
                enabled: true,
                createdAt: now,
                updatedAt: now,
            })
        for (let i = 0; i < 24; i++)
            await ctx.db.insert("securityWatchlist", {
                serverId: "10",
                userId: String(100 + i),
                reason: "Synthetic authored reason",
                createdAt: now,
            })
    })
    // Both kinds share one list, so with more than a page of custom commands every autoresponder still arrives
    const responses = await f.snapshot("responses")
    if (responses.family !== "responses") throw new Error("Wrong family")
    assert.equal(responses.nextCursors?.definitions, undefined)
    assert.equal(responses.data.definitions.filter((row) => row.kind === "custom").length, 24)
    assert.equal(responses.data.definitions.filter((row) => row.kind === "auto").length, 21)
    const moderation = await f.snapshot("moderation")
    if (moderation.family !== "moderation") throw new Error("Wrong family")
    assert.equal(moderation.data.watchlist.length, 20)
    assert(moderation.nextCursors?.watchlist)
    await assert.rejects(f.snapshot("publishing", { drafts: moderation.nextCursors.watchlist }))
    const rest = await f.snapshot("moderation", { watchlist: moderation.nextCursors.watchlist })
    if (rest.family !== "moderation") throw new Error("Wrong family")
    assert.equal(rest.data.watchlist.length, 4)
})
test("Emergency disable remains available while changing DEFCON requires actual Owner or Administrator", async () => {
    const f = await fixture()
    await f.apply("publishing", { type: "settings", patch: { enabled: false } })
    await f.apply(
        "moderation",
        { type: "settings", patch: { defcon: 1 } },
        { actor: { ...manager, isAdministrator: true } },
    )
    await f.apply("publishing", { type: "settings", patch: { enabled: false } })
    await f.apply("leveling", { type: "settings", expectedRevision: 1, patch: { enabled: false } })
    await f.apply("leveling", { type: "mappings", expectedMappingRevision: 1, mappings: [] }, { roles: [] })
    const recovery = await f.queue("moderation", { type: "settings", patch: { defcon: 3 } })
    await assert.rejects(
        f.t.mutation(internal.dashboardConfiguration.execute, {
            request: {
                serverId: "10",
                jobId: recovery.jobId,
                actorId: "20",
                actor: manager,
                managerAuthorized: true,
                observedAt: now,
            },
        }),
    )
    const result = await f.execute(recovery.jobId!, { actor: { ...manager, isAdministrator: true } })
    assert.equal(result.job.state, "applied")
})
test("A change the bot carries out is refused with a sentence the website can show", async () => {
    const f = await fixture()
    const refusal = async <F extends DashboardConfigurationFamily>(
        family: F,
        operation: DashboardConfigurationOperationMap[F],
        extra: Record<string, unknown>,
    ) => {
        const { jobId } = await f.queue(family, operation),
            response = await botCall(f.t, "/dashboard-configuration/execute", {
                serverId: "10",
                originServerId: "10",
                jobId,
                actorId: "20",
                managerAuthorized: true,
                observedAt: now,
                actor: manager,
                ...extra,
            })
        // The bot gives up the job, so the next request finds the queue free
        await botCall(f.t, "/dashboard-configuration/fail", { serverId: "10", jobId })
        return { status: response.status, ...((await response.json()) as { error: string; code?: string }) }
    }
    const forum = { type: "forum-add", channelId: "31" } as const,
        proof = { references: f.references(["31"]) }
    await f.apply("helpdesk", forum, proof)
    assert.deepEqual(await refusal("helpdesk", forum, proof), {
        status: 409,
        error: "This forum already uses the help desk",
        code: "REFUSED",
    })
    // An AI assistant meets the limits that a website form prevents, and a feature nobody has set up
    assert.deepEqual(
        await refusal(
            "temproles",
            { type: "role", roleId: "41", defaultSeconds: 7200, maxSeconds: 3600 },
            { references: f.references([], ["41"]) },
        ),
        { status: 400, error: "The default duration is longer than the maximum", code: "REFUSED" },
    )
    assert.deepEqual(
        await refusal(
            "youtube",
            { type: "add", youtubeChannelId: "UC0000000000000000000001", channelId: "31" },
            { references: f.references(["31"]) },
        ),
        { status: 503, error: "YouTube alerts are not configured", code: "REFUSED" },
    )
    assert.deepEqual(
        await refusal(
            "moderation",
            { type: "private-role", roleId: "41" },
            {
                references: f.references([], ["41"]),
                actor: { ...manager, isAdministrator: true },
            },
        ),
        {
            status: 403,
            error: "Only the server owner can choose which role may open cases",
            code: "REFUSED",
        },
    )
    await f.apply(
        "moderation",
        { type: "settings", patch: { defcon: 1 } },
        { actor: { ...manager, isAdministrator: true } },
    )
    assert.deepEqual(
        await refusal("helpdesk", { type: "forum-add", channelId: "32" }, { references: f.references(["32"]) }),
        {
            status: 403,
            error: "This setting cannot be changed while DEFCON 1 is active",
            code: "REFUSED",
        },
    )
})
test("A dashboard level-up channel must be proven in this server like other channels", async () => {
    const f = await fixture()
    const operation: DashboardConfigurationOperationMap["leveling"] = {
        type: "settings",
        expectedRevision: 1,
        patch: { levelUp: { channelId: "60", rewardsOnly: false } },
    }
    const target = await f.t.run((ctx) => configurationNativeTarget(ctx, "10", "leveling", operation))
    assert.deepEqual(target.channelIds, ["60"])
    // Without the bot's proof that the channel is in this server, nothing is saved
    const job = await f.queue("leveling", operation)
    assert(job.jobId)
    const refused = await botCall(f.t, "/dashboard-configuration/execute", {
        serverId: "10",
        originServerId: "10",
        jobId: job.jobId,
        actorId: "20",
        managerAuthorized: true,
        observedAt: now,
        actor: manager,
    })
    assert.equal(refused.status, 403)
    const before = await f.snapshot("leveling")
    if (before.family !== "leveling") throw new Error("Wrong family")
    assert.equal(before.data.settings.levelUp, undefined)
    await f.execute(job.jobId, { references: f.references(["60"]) })
    const after = await f.snapshot("leveling")
    if (after.family !== "leveling") throw new Error("Wrong family")
    assert.deepEqual(after.data.settings.levelUp, { channelId: "60", rewardsOnly: false })
    // Where the member levels up needs no channel proof
    const here = await f.t.run((ctx) =>
        configurationNativeTarget(ctx, "10", "leveling", {
            type: "settings",
            expectedRevision: 2,
            patch: { levelUp: { channelId: null, rewardsOnly: true } },
        }),
    )
    assert.equal(here.channelIds, undefined)
    // The channels that earn XP are proven like the excluded ones
    const only = await f.t.run((ctx) =>
        configurationNativeTarget(ctx, "10", "leveling", {
            type: "settings",
            expectedRevision: 2,
            patch: { onlyChannelIds: ["61", "62"], excludedChannelIds: ["63"] },
        }),
    )
    assert.deepEqual(only.channelIds, ["61", "62", "63"])
})

test("A dashboard job holds the largest lists the families allow, such as an automod rule of 1,000 patterns of 200 characters", async () => {
    const f = await fixture()
    const patterns = Array.from({ length: 1000 }, (_, index) => `${String(index).padStart(4, "0")}${"x".repeat(196)}`)
    const rule = (name: string, list: string[]) => ({
        name,
        type: "words" as const,
        enabled: true,
        priority: 0,
        action: "warn" as const,
        threshold: 1,
        windowSeconds: 10,
        durationSeconds: 30,
        patterns: list,
        domainMode: "block" as const,
        channelIds: [],
        exemptChannelIds: [],
        exemptRoleIds: [],
    })
    await f.apply("moderation", { type: "rule-create", rule: rule("long", patterns) })
    const view = await f.snapshot("moderation")
    if (view.family !== "moderation") throw new Error("Wrong family")
    assert.equal(view.data.rules.find((row) => row.name === "long")?.patterns.length, 1000)
    // A request past the bound is refused before it is stored
    await assert.rejects(
        f.queue("moderation", {
            type: "rule-create",
            rule: rule(
                "huge",
                patterns.map((pattern) => pattern.repeat(3)),
            ),
        }),
        /Configuration is too large/,
    )
})

test("Changing staff or support roles needs the owner or an Administrator, while saving the same lists does not", async () => {
    const f = await fixture()
    const needsAdmin = (family: DashboardConfigurationFamily, operation: unknown) =>
        f.t.run(
            async (ctx) => (await configurationNativeTarget(ctx, "10", family, operation)).requiresOwnerAdmin === true,
        )
    const settings = (staffRoleIds: Record<string, string[]>) => ({ type: "settings", patch: { staffRoleIds } })
    assert.equal(await needsAdmin("moderation", settings({ cases: ["60"] })), true)
    assert.equal(await needsAdmin("moderation", settings({ cases: [] })), false)
    assert.equal(await needsAdmin("moderation", { type: "settings", patch: { manualModerationEnabled: true } }), false)
    const category = { type: "category-create", name: "help", visibility: "private" }
    assert.equal(await needsAdmin("tickets", { ...category, supportRoleIds: ["60"] }), true)
    assert.equal(await needsAdmin("tickets", { ...category, supportRoleIds: [] }), false)
})

test("Voice generator-add honors panel false, suggestions clear channel works at DEFCON 1 for admins only, and schedules expose recent deliveries", async () => {
    const f = await fixture()
    // Voice generator-add with panel: false persists panel: false
    await f.apply(
        "voice",
        {
            type: "generator-add",
            channelName: "Lobby",
            categoryId: null,
            template: "{owner}'s room",
            userLimit: null,
            region: null,
            panel: false,
        },
        { context: { originServerId: "10", channelId: "77" } },
    )
    const voice = await f.snapshot("voice")
    if (voice.family !== "voice") throw new Error("Wrong family")
    assert.equal(voice.data.generators[0]?.panel, false)

    // Suggestions clear channel to null requires Owner/Admin, needs no channel context, never direct-commits, and works at DEFCON 1
    await f.apply(
        "suggestions",
        { type: "configure", expectedRevision: 1, channelId: "50", ownerId: "99" },
        { context: context("50"), references: f.references(["50"]) },
    )
    await f.apply("suggestions", { type: "settings", expectedRevision: 2, enabled: true })
    await f.apply(
        "moderation",
        { type: "settings", patch: { defcon: 1 } },
        { actor: { ...manager, isAdministrator: true } },
    )
    const clearTarget = await f.t.run((ctx) =>
        configurationNativeTarget(ctx, "10", "suggestions", {
            type: "configure",
            expectedRevision: 3,
            channelId: null,
        }),
    )
    assert.equal(clearTarget.requiresOwnerAdmin, true)
    assert.equal(clearTarget.channelId, undefined)
    assert.equal(clearTarget.ownerId, undefined)
    const clearJob = await f.queue("suggestions", { type: "configure", expectedRevision: 3, channelId: null })
    assert.equal(clearJob.queued, true)
    assert(clearJob.jobId)
    // Non-admin manager is refused
    const nonAdmin = await botCall(f.t, "/dashboard-configuration/execute", {
        serverId: "10",
        originServerId: "10",
        jobId: clearJob.jobId,
        actorId: "20",
        managerAuthorized: true,
        observedAt: now,
        actor: manager,
    })
    assert.equal(nonAdmin.status, 403)
    // Admin succeeds at DEFCON 1 even without target channel context
    await f.execute(clearJob.jobId, { actor: { ...manager, isAdministrator: true } })
    const afterClear = await f.snapshot("suggestions")
    if (afterClear.family !== "suggestions") throw new Error("Wrong family")
    assert.equal(afterClear.data.settings.channelId, undefined)
    assert.equal(afterClear.data.settings.enabled, false)

    // Schedule snapshot exposes recent deliveries for selective occurrenceNos forget
    await f.apply(
        "moderation",
        { type: "settings", patch: { defcon: 3 } },
        { actor: { ...manager, isAdministrator: true } },
    )
    await f.apply("publishing", {
        type: "draft-create",
        kind: "draft",
        name: "news",
        content: { content: "Weekly post" },
    })
    const futureMinute = "2026-02-01T10:00",
        resolved = resolveCivilInstant(futureMinute, "UTC", "reject")
    await f.apply(
        "schedules",
        {
            type: "create",
            name: "weekly",
            source: { kind: "draft", name: "news", revision: 1 },
            channelId: "50",
            calendar: { localMinute: futureMinute, zone: "UTC", fold: "reject", recurrence: { type: "none" } },
        },
        {
            context: context("50"),
            references: f.references(["50"]),
            calendar: {
                localMinute: futureMinute,
                zone: "UTC",
                fold: "reject",
                recurrence: { type: "none" },
                dates: [{ localMinute: futureMinute, dueAt: resolved.instantAt, offsetMinutes: 0 }],
            },
        },
    )
    const schedBefore = await f.snapshot("schedules")
    if (schedBefore.family !== "schedules") throw new Error("Wrong family")
    assert.equal(schedBefore.data.schedules[0]?.deliveries?.length, 1)
    const occNo = schedBefore.data.schedules[0]!.deliveries![0]!.occurrenceNo
    assert.equal(schedBefore.data.schedules[0]!.deliveries![0]!.state, "queued")
    await f.apply("schedules", { type: "cancel", scheduleNo: 1, expectedRevision: 1 })
    const schedCancelled = await f.snapshot("schedules")
    if (schedCancelled.family !== "schedules") throw new Error("Wrong family")
    assert.equal(schedCancelled.data.schedules[0]!.deliveries![0]!.state, "cancelled")
    await f.apply(
        "schedules",
        { type: "forget", scheduleNo: 1, expectedRevision: 2, confirm: "forget", occurrenceNos: [occNo] },
        { actor: { ...manager, isAdministrator: true } },
    )
    const schedAfter = await f.snapshot("schedules")
    if (schedAfter.family !== "schedules") throw new Error("Wrong family")
    assert.equal(schedAfter.data.schedules.length, 1)
    assert.deepEqual(schedAfter.data.schedules[0]!.deliveries, [])
})

test("Track C Commit 2: leveling XP/resets, giveaways pagination, temproles grants, ticket panels, suggestions, events move and publishing posts", async () => {
    const f = await fixture()
    const admin = { ...manager, isAdministrator: true, nativePermissionAuthorized: true }

    // 1. Leveling adjust, reset-member, reset-server: never direct-commits, requires Owner/Admin, explicit audit for adjust, resets work at DEFCON 1
    await f.apply("leveling", { type: "settings", expectedRevision: 1, patch: { enabled: true } })
    const adjustQueued = await f.queue("leveling", {
        type: "adjust",
        userId: "55",
        xp: 500,
        reason: "Event bonus",
    })
    assert.equal(adjustQueued.queued, true)
    assert(adjustQueued.jobId)
    const adjustNonAdmin = await botCall(f.t, "/dashboard-configuration/execute", {
        serverId: "10",
        originServerId: "10",
        jobId: adjustQueued.jobId,
        actorId: "20",
        managerAuthorized: true,
        observedAt: now,
        actor: manager,
    })
    assert.equal(adjustNonAdmin.status, 403)
    await f.execute(adjustQueued.jobId, { actor: admin })
    const levelingAudit = await f.t.run((ctx) =>
        ctx.db
            .query("auditLogEntries")
            .withIndex("by_server_feature_created", (q) => q.eq("serverId", "10").eq("feature", "leveling"))
            .order("desc")
            .take(5),
    )
    assert.ok(levelingAudit.some((entry) => entry.setting.startsWith("adjust")))
    const profileAfterAdjust = await f.t.run((ctx) =>
        ctx.db
            .query("levelingProfiles")
            .filter((q) => q.and(q.eq(q.field("serverId"), "10"), q.eq(q.field("userId"), "55")))
            .unique(),
    )
    assert.equal(profileAfterAdjust?.xp, 500)

    // DEFCON 1 allows reset-member and reset-server but blocks adjust
    await f.apply("moderation", { type: "settings", patch: { defcon: 1 } }, { actor: admin })
    const resetMemberQueued = await f.queue("leveling", {
        type: "reset-member",
        userId: "55",
        confirm: "reset-member",
        reason: "Score cleanup",
    })
    assert.equal(resetMemberQueued.queued, true)
    await f.execute(resetMemberQueued.jobId!, { actor: admin })
    const resetServerQueued = await f.queue("leveling", {
        type: "reset-server",
        confirm: "reset-server",
        reason: "New season",
    })
    assert.equal(resetServerQueued.queued, true)
    await f.execute(resetServerQueued.jobId!, { actor: admin })
    const afterServerReset = await f.snapshot("leveling")
    if (afterServerReset.family !== "leveling") throw new Error("Wrong family")
    assert.equal(afterServerReset.data.settings.scoreEpoch, 2)
    await f.apply("moderation", { type: "settings", patch: { defcon: 3 } }, { actor: admin })

    // 2. Giveaways >25 pagination preserves true running count on every page
    await f.t.run(async (ctx) => {
        await ctx.db.insert("giveawaySettings", {
            serverId: "10",
            enabled: true,
            requiredRoleId: null,
            nextGiveawayNo: 29,
        })
        for (let n = 1; n <= 28; n++) {
            await ctx.db.insert("giveaways", {
                serverId: "10",
                giveawayNo: n,
                hostId: "20",
                channelId: "50",
                prize: `Prize ${n}`,
                winnerCount: 1,
                endsAt: now + n * 60000,
                createdAt: now + n,
                state: n <= 20 ? "running" : "ended",
                phase: n <= 20 ? "wait" : "done",
                due: false,
                nextCheckAt: now + n * 60000,
                draws: 0,
                drawCount: 0,
                expiresAt: now + 86400000,
            })
        }
    })
    const gPage1 = await f.snapshot("giveaways")
    if (gPage1.family !== "giveaways") throw new Error("Wrong family")
    assert.equal(gPage1.data.giveaways.length, 25)
    assert.equal(gPage1.data.running, 20)
    assert.ok(gPage1.nextCursors?.giveaways)
    const gPage2 = await f.snapshot("giveaways", { giveaways: gPage1.nextCursors!.giveaways! })
    if (gPage2.family !== "giveaways") throw new Error("Wrong family")
    assert.equal(gPage2.data.giveaways.length, 3)
    assert.equal(gPage2.data.running, 20)
    assert.equal(gPage2.nextCursors?.giveaways, undefined)

    // 3. Temporary role member grants (add/set/remove): requiresManageRoles, never direct-commits, returns temporaryGrant, remove works at DEFCON 1
    const tempTarget = await f.t.run((ctx) =>
        configurationNativeTarget(ctx, "10", "temproles", {
            type: "add",
            userId: "55",
            roleId: "40",
            durationSeconds: 3600,
        }),
    )
    assert.equal(tempTarget.requiresManageRoles, true)
    assert.equal(tempTarget.userId, "55")
    const tempMember = {
        originServerId: "10",
        userId: "55",
        joinedAt: "2026-01-01T00:00:00.000Z",
        roleIds: [],
        isBot: false,
        timeoutUntil: null,
        botId: "60",
        botAuthorized: true,
        roles: [
            {
                originServerId: "10",
                roleId: "40",
                permissions: "0",
                botCanManage: true,
                actorCanManage: true,
            },
        ],
    }
    const tempAddJob = await f.queue("temproles", {
        type: "add",
        userId: "55",
        roleId: "40",
        durationSeconds: 3600,
    })
    assert.equal(tempAddJob.queued, true)
    const tempAddExec = await f.execute(tempAddJob.jobId!, {
        actor: admin,
        references: f.references([], ["40"]),
        temporaryMember: tempMember,
    })
    assert.equal(tempAddExec.temporaryGrant?.userId, "55")
    assert.equal(tempAddExec.temporaryGrant?.roleId, "40")
    const tempSetJob = await f.queue("temproles", {
        type: "set",
        userId: "55",
        roleId: "40",
        durationSeconds: 7200,
    })
    assert.equal(tempSetJob.queued, true)
    const tempSetExec = await f.execute(tempSetJob.jobId!, {
        actor: admin,
        references: f.references([], ["40"]),
        temporaryMember: tempMember,
    })
    assert.ok(tempSetExec.temporaryGrant!.endsAt > tempAddExec.temporaryGrant!.endsAt)
    await f.apply("moderation", { type: "settings", patch: { defcon: 1 } }, { actor: admin })
    const tempRemoveJob = await f.queue("temproles", { type: "remove", userId: "55", roleId: "40" })
    assert.equal(tempRemoveJob.queued, true)
    const tempRemoveExec = await f.execute(tempRemoveJob.jobId!, { actor: admin })
    assert.equal(tempRemoveExec.temporaryGrant?.roleId, "40")
    await f.apply("moderation", { type: "settings", patch: { defcon: 3 } }, { actor: admin })

    // 4. Ticket reaction panels: claim returns categoryDescription, panel-post saves & replaces, snapshot includes panels, panel-remove works at DEFCON 1
    const ticketContext = {
        observedAt: now,
        actor: { ...admin, ...member("20"), privateChannelVerified: false, canSend: true },
        botId: "999",
        botAuthorized: true,
    }
    await f.apply(
        "tickets",
        {
            type: "category-create",
            name: "billing",
            visibility: "private",
            description: "Billing help",
            parentId: null,
            supportRoleIds: [],
        },
        {
            context: ticketContext,
            roles: [],
        },
    )
    const panelPostJob = await f.queue("tickets", {
        type: "panel-post",
        categoryName: "billing",
        channelId: "50",
    })
    assert.equal(panelPostJob.queued, true)
    const claimedPanel = await (
        await botCall(f.t, "/dashboard-configuration/claim", { serverId: "10", jobId: panelPostJob.jobId })
    ).json()
    assert.equal(claimedPanel.categoryDescription, "Billing help")
    const postedPanel = await f.execute(panelPostJob.jobId!, {
        actor: admin,
        claimToken: claimedPanel.claimToken,
        context: ticketContext,
        references: f.references(["50"]),
        ticketPanelPost: { channelId: "50", messageId: "7001" },
    })
    assert.equal(postedPanel.ticketPanel?.messageId, "7001")
    const ticketSnap = await f.snapshot("tickets")
    if (ticketSnap.family !== "tickets") throw new Error("Wrong family")
    assert.equal(ticketSnap.data.panels?.[0]?.messageId, "7001")
    // Reposting returns replacedTicketPanel
    const panelRepostJob = await f.queue("tickets", {
        type: "panel-post",
        categoryName: "billing",
        channelId: "50",
    })
    const claimedRepost = await (
        await botCall(f.t, "/dashboard-configuration/claim", { serverId: "10", jobId: panelRepostJob.jobId })
    ).json()
    const repostedPanel = await f.execute(panelRepostJob.jobId!, {
        actor: admin,
        claimToken: claimedRepost.claimToken,
        context: ticketContext,
        references: f.references(["50"]),
        ticketPanelPost: { channelId: "50", messageId: "7002" },
    })
    assert.equal(repostedPanel.ticketPanel?.messageId, "7002")
    assert.equal(repostedPanel.replacedTicketPanel?.messageId, "7001")
    await f.apply("moderation", { type: "settings", patch: { defcon: 1 } }, { actor: admin })
    const removePanelJob = await f.queue("tickets", { type: "panel-remove", categoryName: "billing" })
    const removedPanel = await f.execute(removePanelJob.jobId!, { actor: admin, context: ticketContext })
    assert.equal(removedPanel.ticketPanel?.messageId, "7002")
    await f.apply("moderation", { type: "settings", patch: { defcon: 3 } }, { actor: admin })

    // 5. Suggestions staff status & forget + paginated snapshot
    await f.apply(
        "suggestions",
        { type: "configure", expectedRevision: 1, channelId: "50", ownerId: "99" },
        { context: context("50"), references: f.references(["50"]) },
    )
    await f.apply("suggestions", { type: "settings", expectedRevision: 2, enabled: true })
    await f.t.run(async (ctx) => {
        const settingsRow = await ctx.db
            .query("suggestionSettings")
            .withIndex("by_server", (q) => q.eq("serverId", "10"))
            .unique()
        if (settingsRow) await ctx.db.patch(settingsRow._id, { suggestions: 1, nextSuggestionNo: 2 })
        await ctx.db.insert("suggestions", {
            serverId: "10",
            suggestionNo: 1,
            revision: 1,
            authorId: "55",
            channelId: "50",
            text: "Add dark theme",
            state: "under-review",
            up: 2,
            down: 0,
            voters: 2,
            desiredRevision: 1,
            publishedRevision: 1,
            cardGeneration: 1,
            cardState: "current",
            dirty: false,
            dueAt: now,
            nextCheckAt: now,
            sourceId: "8100",
            sourceCreatedAt: now,
            sourceKey: "member:55:8100",
            acceptedCreatedAt: now,
            acceptedMessageId: "8100",
            createdAt: now,
            updatedAt: now,
            forgetting: false,
        })
    })
    const sugSnap1 = await f.snapshot("suggestions")
    if (sugSnap1.family !== "suggestions") throw new Error("Wrong family")
    assert.equal(sugSnap1.data.suggestions?.length, 1)
    const statusJob = await f.queue("suggestions", {
        type: "status",
        suggestionNo: 1,
        expectedRevision: 1,
        state: "completed",
        reason: "Shipped in v2",
    })
    await f.execute(statusJob.jobId!, { actor: admin })
    const sugSnap2 = await f.snapshot("suggestions")
    if (sugSnap2.family !== "suggestions") throw new Error("Wrong family")
    assert.equal(sugSnap2.data.suggestions?.[0]?.state, "completed")
    assert.equal(sugSnap2.data.suggestions?.[0]?.cardState, "queued")
    await f.t.run(async (ctx) => {
        const row = await ctx.db
            .query("suggestions")
            .withIndex("by_number", (q) => q.eq("serverId", "10").eq("suggestionNo", 1))
            .unique()
        if (row)
            await ctx.db.patch(row._id, { cardState: "current", dirty: false, publishedRevision: row.desiredRevision })
        const settingsRow = await ctx.db
            .query("suggestionSettings")
            .withIndex("by_server", (q) => q.eq("serverId", "10"))
            .unique()
        if (settingsRow) await ctx.db.patch(settingsRow._id, { dirty: 0 })
    })
    const forgetSugJob = await f.queue("suggestions", {
        type: "forget",
        suggestionNo: 1,
        expectedRevision: 2,
        confirm: true,
    })
    await f.execute(forgetSugJob.jobId!, { actor: admin })
    const sugSnap3 = await f.snapshot("suggestions")
    if (sugSnap3.family !== "suggestions") throw new Error("Wrong family")
    assert.equal(sugSnap3.data.suggestions?.length, 0)

    // 6. Events single-date move + upcoming occurrences on snapshot
    await f.apply("events", { type: "settings", expectedRevision: 1, enabled: true })
    await f.apply(
        "events",
        {
            type: "create",
            name: "raid",
            title: "Raid Night",
            description: "Bring flasks",
            channelId: "50",
            ownerId: "99",
        },
        { context: context("50"), references: f.references(["50"]) },
    )
    const origMinute = "2026-02-01T18:00",
        origResolved = resolveCivilInstant(origMinute, "UTC", "reject")
    await f.apply(
        "events",
        {
            type: "calendar",
            eventNo: 1,
            expectedRevision: 1,
            calendar: {
                localMinute: origMinute,
                zone: "UTC",
                durationMinutes: 60,
                fold: "reject",
                recurrence: { type: "none" },
            },
        },
        {
            context: context("50"),
            references: f.references(["50"]),
            calendar: {
                localMinute: origMinute,
                zone: "UTC",
                durationMinutes: 60,
                fold: "reject",
                recurrence: { type: "none" },
                dates: [
                    {
                        localMinute: origMinute,
                        startsAt: origResolved.instantAt,
                        endsAt: origResolved.instantAt + 3600000,
                        offsetMinutes: 0,
                    },
                ],
            },
        },
    )
    const evSnap = await f.snapshot("events")
    if (evSnap.family !== "events") throw new Error("Wrong family")
    assert.equal(evSnap.data.events[0]?.occurrences?.length, 1)
    assert.equal(evSnap.data.events[0]!.occurrences![0]!.occurrenceNo, 1)
    const movedMinute = "2026-02-02T19:00",
        movedResolved = resolveCivilInstant(movedMinute, "UTC", "reject")
    const moveJob = await f.queue("events", {
        type: "move",
        eventNo: 1,
        expectedRevision: 2,
        occurrenceNo: 1,
        localMinute: movedMinute,
        fold: "reject",
    })
    assert.equal(moveJob.queued, true)
    await f.execute(moveJob.jobId!, {
        actor: admin,
        context: context("50"),
        references: f.references(["50"]),
        eventDate: {
            localMinute: movedMinute,
            startsAt: movedResolved.instantAt,
            endsAt: movedResolved.instantAt + 3600000,
            offsetMinutes: 0,
        },
    })
    const evAfterMove = await f.snapshot("events")
    if (evAfterMove.family !== "events") throw new Error("Wrong family")
    assert.equal(evAfterMove.data.events[0]!.occurrences![0]!.localMinute, movedMinute)

    // 7. Published posts edit (with dashboardConfigurationPublishingFence), resolve, forget + pagination
    await f.apply("publishing", { type: "settings", patch: { enabled: true } })
    await f.apply("publishing", {
        type: "draft-create",
        kind: "draft",
        name: "update",
        content: { content: "Updated message body" },
    })
    await f.t.run(async (ctx) => {
        const sentAttemptId = await ctx.db.insert("publishingAttempts", {
            serverId: "10",
            postNo: 1,
            generation: 1,
            sourceId: "9001",
            actorId: "20",
            botId: "999",
            action: "send",
            channelId: "50",
            messageId: "8001",
            content: { content: "Initial body" },
            canonicalContent: { content: "Initial body" },
            dispatchExpiresAt: now + 60000,
            nativeDeadlineMs: 5000,
            outcome: "sent",
            unresolved: false,
            createdAt: now,
            finishedAt: now,
            expiresAt: now + 86400000,
        })
        await ctx.db.insert("publishingPosts", {
            serverId: "10",
            postNo: 1,
            generation: 1,
            channelId: "50",
            botId: "999",
            messageId: "8001",
            outcome: "sent",
            createdAt: now,
            updatedAt: now,
            confirmedContent: { content: "Initial body" },
            confirmedCanonicalContent: { content: "Initial body" },
            attemptId: sentAttemptId,
        })
        const uncertainAttemptId = await ctx.db.insert("publishingAttempts", {
            serverId: "10",
            postNo: 2,
            generation: 1,
            sourceId: "9002",
            actorId: "20",
            botId: "999",
            action: "send",
            channelId: "50",
            content: { content: "Uncertain body" },
            canonicalContent: { content: "Uncertain body" },
            dispatchExpiresAt: now - 1000,
            nativeDeadlineMs: 5000,
            outcome: "uncertain",
            unresolved: true,
            createdAt: now,
            expiresAt: now + 86400000,
        })
        await ctx.db.insert("publishingPosts", {
            serverId: "10",
            postNo: 2,
            generation: 1,
            channelId: "50",
            botId: "999",
            outcome: "uncertain",
            createdAt: now,
            updatedAt: now,
            attemptId: uncertainAttemptId,
        })
    })
    const pubSnap = await f.snapshot("publishing")
    if (pubSnap.family !== "publishing") throw new Error("Wrong family")
    assert.equal(pubSnap.data.posts?.length, 2)
    const editJob = await f.queue("publishing", {
        type: "edit",
        kind: "draft",
        name: "update",
        expectedRevision: 1,
        postNo: 1,
        expectedGeneration: 1,
    })
    assert.equal(editJob.queued, true)
    const editExec = await f.execute(editJob.jobId!, {
        actor: admin,
        context: { ...context("50"), actor: admin, member: member("20") },
        references: f.references(["50"]),
    })
    assert.equal(editExec.publishingGrant?.action, "edit")
    assert.equal(editExec.publishingGrant?.source?.type, "dashboard-configuration")
    // Verify dashboardConfigurationPublishingFence accepts family: "publishing" on /publishing/dispatch
    const dispatchRes = await botCall(f.t, "/publishing/dispatch", {
        serverId: "10",
        postNo: editExec.publishingGrant!.postNo,
        attemptId: editExec.publishingGrant!.attemptId,
        generation: editExec.publishingGrant!.generation,
        sourceId: editExec.publishingGrant!.sourceId,
        claimToken: "a".repeat(32),
        dashboardContext: {
            originServerId: "10",
            jobId: editJob.jobId!,
            actorId: "20",
            managerAuthorized: true,
            observedAt: now,
            botId: "999",
            channelId: "50",
        },
    })
    assert.equal(dispatchRes.status, 200)
    assert.equal((await dispatchRes.json()).claimed, true)
    // Resolve uncertain post #2 as failed, then forget it
    const resolveJob = await f.queue("publishing", {
        type: "resolve",
        postNo: 2,
        expectedGeneration: 1,
        outcome: "failed",
    })
    await f.execute(resolveJob.jobId!, { actor: admin })
    const forgetPostJob = await f.queue("publishing", {
        type: "forget",
        postNo: 2,
        expectedGeneration: 1,
    })
    await f.execute(forgetPostJob.jobId!, { actor: admin })
    const pubAfter = await f.snapshot("publishing")
    if (pubAfter.family !== "publishing") throw new Error("Wrong family")
    assert.deepEqual(
        pubAfter.data.posts?.map((row) => row.postNo),
        [1],
    )
})

test("Exhaustive scoped configuration locking caps active queued jobs at 20 per family across configuration, metadata and roles", async () => {
    const f = await fixture()
    // Queue 20 distinct-scope active jobs in tickets (Tier 3 -> always queued)
    for (let i = 1; i <= 20; i++) {
        const res = await f.queue("tickets", {
            type: "category-create",
            name: `cat-${i}`,
            visibility: "private",
            description: `Category ${i}`,
            parentId: null,
            supportRoleIds: [],
        })
        assert.equal(res.queued, true)
    }
    // Overlapping scope among the 20 active jobs rejects with 409
    await assert.rejects(
        () =>
            f.queue("tickets", {
                type: "category-create",
                name: "cat-20",
                visibility: "private",
                description: "Duplicate scope",
                parentId: null,
                supportRoleIds: [],
            }),
        /still pending/,
    )
    // 21st distinct-scope active job rejects with 429
    await assert.rejects(
        () =>
            f.queue("tickets", {
                type: "category-create",
                name: "cat-21",
                visibility: "private",
                description: "Over cap",
                parentId: null,
                supportRoleIds: [],
            }),
        /Too many pending configuration changes/,
    )

    // Metadata family enforces the same 20-job cap
    await f.t.run(async (ctx) => {
        const session = await ctx.db.query("dashboardSessions").first()
        for (let i = 1; i <= 20; i++) {
            await ctx.db.insert("dashboardMetadataJobs", {
                serverId: "10",
                actorId: "20",
                sessionId: session!._id,
                requestId: `00000000-0000-4000-8000-1000000000${String(i).padStart(2, "0")}`,
                expectedConfigRevision: 0,
                operation: {
                    type: "event-route",
                    eventType: "member-add",
                    expectedRevision: 0,
                    enabled: true,
                    channelId: "50",
                },
                scopeKeys: [`event-route:synthetic-${i}`],
                state: "queued",
                createdAt: now,
                expiresAt: now + 60000,
                cleanupAt: now + 86400000,
            })
        }
    })
    await assert.rejects(
        () =>
            f.t.action(api.dashboardMetadata.queue, {
                ...f.args,
                requestId: "00000000-0000-4000-8000-100000000099",
                expectedConfigRevision: 0,
                operation: {
                    type: "route",
                    category: "membership",
                    expectedRevision: 1,
                    enabled: true,
                    channelId: "50",
                },
            }),
        /Too many pending configuration changes/,
    )

    // Roles family enforces the same 20-job cap across queued + configured
    await f.t.run(async (ctx) => {
        const session = await ctx.db.query("dashboardSessions").first()
        for (let i = 1; i <= 20; i++) {
            await ctx.db.insert("dashboardRoleJobs", {
                serverId: "10",
                actorId: "20",
                sessionId: session!._id,
                section: "reaction",
                expectedRevision: 0,
                operation: { type: "panel-create", name: `p${i}`, kind: "reaction", mappings: [] },
                scopeKeys: [`panel:p${i}`],
                state: i <= 10 ? "queued" : "configured",
                createdAt: now,
                expiresAt: now + 60000,
                cleanupAt: now + 86400000,
            })
        }
    })
    await assert.rejects(
        () =>
            f.t.action(api.dashboardRoles.queue, {
                ...f.args,
                section: "reaction",
                requestId: "00000000-0000-4000-8000-200000000099",
                expectedRevision: 0,
                operation: { type: "panel-create", name: "p21", kind: "reaction", exclusive: false, mappings: [] },
            }),
        /Too many pending configuration changes/,
    )
})

test("Ticket panel-post fails fast in claim when its category no longer exists and evaluateMetadataMerge picks max fieldMeta rev", async () => {
    const f = await fixture()
    // Create a ticket category via dashboard, queue panel-post, then delete the category before claim
    const ticketContext = {
        observedAt: now,
        actor: { ...manager, ...member("20"), privateChannelVerified: false, canSend: true },
        botId: "999",
        botAuthorized: true,
    }
    await f.apply(
        "tickets",
        {
            type: "category-create",
            name: "billing",
            visibility: "private",
            description: "Billing help",
            parentId: null,
            supportRoleIds: [],
        },
        { context: ticketContext, roles: [] },
    )
    const panelJob = await f.queue("tickets", {
        type: "panel-post",
        categoryName: "billing",
        channelId: "50",
    })
    assert.equal(panelJob.queued, true)
    await f.t.run(async (ctx) => {
        const cat = await ctx.db
            .query("ticketCategories")
            .withIndex("by_name", (q) => q.eq("serverId", "10").eq("config.name", "billing"))
            .unique()
        if (cat) await ctx.db.delete(cat._id)
    })
    const claimRes = await botCall(f.t, "/dashboard-configuration/claim", {
        serverId: "10",
        jobId: panelJob.jobId,
    })
    assert.equal(claimRes.status, 200)
    const claimed = await claimRes.json()
    assert.equal(claimed.claimToken, undefined)
    assert.equal(claimed.job.state, "failed")
    assert.equal(claimed.job.error, "Ticket category no longer exists")

    // evaluateMetadataMerge for routes-batch selects highest rev among fieldMeta entries (not just channelId ?? enabled)
    const { evaluateMetadataMerge } = await import("../convex/configurationMerge.ts")
    await f.t.run(async (ctx) => {
        await ctx.db.insert("configurationScopeRevisions", {
            serverId: "10",
            family: "metadata",
            scopeKey: "route:membership",
            revision: 5,
            fields: {
                channelId: { rev: 2, actorId: "10", actorName: "Earlier", source: "dashboard", at: now - 5000 },
                enabled: { rev: 5, actorId: "99", actorName: "Latest", source: "chat", at: now },
            },
        })
    })
    const mergeResult = await f.t.run((ctx) =>
        evaluateMetadataMerge(
            ctx,
            "10",
            {
                type: "routes-batch",
                expectedRevision: 3,
                routes: [{ category: "membership", enabled: true, channelId: "50" }],
            },
            { "route:membership": { enabled: false, channelId: null } },
            { "route:membership": 3 },
            3,
        ),
    )
    assert.equal(mergeResult.mergeable, false)
    assert.equal(mergeResult.conflicts[0]?.aba, true)
    assert.equal(mergeResult.conflicts[0]?.meta?.rev, 5)
    assert.equal(mergeResult.conflicts[0]?.meta?.actorName, "Latest")
})

test("Claimed and expired jobs do not crowd out ready changes, and dispatch wakes again when the lease ends", async () => {
    const f = await fixture()
    const claim = async (jobId: string) => botCall(f.t, "/dashboard-configuration/claim", { serverId: "10", jobId })
    const ready = async () => (await botCall(f.t, "/dashboard-configuration/ready", { serverId: "10" })).json()
    const work = async () => (await botCall(f.t, "/service/work", { cursor: null, requestedAt: time })).json()
    const first = await f.queue("memberlist", { type: "reset" })
    const response = await claim(first.jobId!)
    const token = (await response.json()).claimToken
    assert.ok(token)
    const delay = Number(response.headers.get("X-Due-In"))
    assert.ok(delay > 0)
    const sleeping = await work()
    assert.deepEqual(sleeping.kinds.dashboard, [])
    assert.equal(sleeping.nextDueIn, delay)
    await f.t.run(async (ctx) => {
        const [row] = await ctx.db.query("dashboardConfigurationJobs").collect()
        const { _id, _creationTime, ...fields } = row!
        for (let i = 0; i < 5; i++)
            await ctx.db.insert("dashboardConfigurationJobs", {
                ...fields,
                requestId: String(i),
                expiresAt: time,
                createdAt: time - 1000,
            })
    })
    const second = await f.queue("rolepicker", { type: "module", enabled: true })
    assert.equal(second.queued, true)
    assert.deepEqual(
        (await ready()).jobs.map((job: { id: string }) => job.id),
        [second.jobId],
    )
    await f.execute(second.jobId!)
    time += delay - 1
    assert.deepEqual((await ready()).jobs, [])
    assert.equal((await work()).nextDueIn, 1)
    time++
    assert.deepEqual((await work()).dashboard, { "10": ["configuration"] })
    assert.equal((await ready()).jobs[0].id, first.jobId)
    const replacement = (await (await claim(first.jobId!)).json()).claimToken
    assert.ok(replacement && replacement !== token)
})

const ticketCategory = (name: string) => ({
    type: "category-create" as const,
    name,
    visibility: "private" as const,
    description: "",
    parentId: null,
    supportRoleIds: [],
})
test("A failed change is made up for by a later one for the same setting, and the list a page reads holds no content", async () => {
    const f = await fixture()
    const fail = async (jobId: string) => {
        const response = await botCall(f.t, "/dashboard-configuration/fail", { serverId: "10", jobId })
        assert.equal(response.status, 200)
    }
    for (const name of ["billing", "reports"]) await fail((await f.queue("tickets", ticketCategory(name))).jobId!)
    const listed = async () =>
        (await f.snapshot("tickets")).jobs.map(({ state, subject, retried }) => ({ state, subject, retried }))
    const failed = (name: string, retried?: true) => ({
        state: "failed",
        subject: { type: "category-create", item: name },
        retried,
    })
    assert.deepEqual(await listed(), [failed("reports"), failed("billing")])
    time += 1000
    await f.apply("tickets", ticketCategory("billing"), {
        roles: [],
        context: {
            observedAt: time,
            actor: { ...manager, ...member("20"), privateChannelVerified: false, canSend: true },
            botId: "999",
            botAuthorized: true,
        },
    })
    // The other category still has not been created
    assert.deepEqual((await listed()).slice(1), [failed("reports"), failed("billing", true)])
    assert.ok((await f.snapshot("tickets")).jobs.every((job) => !("operation" in job)))
})

test("Many changes in a day never stop the next one, and only finished requests make room", async () => {
    const f = await fixture()
    await f.t.run(async (ctx) => {
        for (let index = 1; index <= 220; index++)
            await ctx.db.insert("dashboardConfigurationJobs", {
                serverId: "10",
                family: "tickets",
                actorId: "20",
                requestId: `00000000-0000-4000-8000-2${String(index).padStart(11, "0")}`,
                expectedConfigRevision: 0,
                operation: ticketCategory(`old-${index}`),
                scopeKeys: [`category:old-${index}`],
                state: index === 1 ? "queued" : "applied",
                createdAt: now - 1000000 + index,
                expiresAt: now + 60000,
                cleanupAt: now + 86400000,
                requestNo: index,
            })
    })
    const first = await f.queue("tickets", ticketCategory("next"))
    assert.equal(first.queued, true)
    const kept = await f.t.run((ctx) => ctx.db.query("dashboardConfigurationJobs").withIndex("by_family").collect())
    assert.equal(kept[0]!.state, "queued")
    assert.equal(kept[1]!.requestNo, 3)
    assert.equal(kept.at(-1)!.requestNo, 221)
})

test("Pages that follow a change by its operation get one for every request of their section", async () => {
    const f = await fixture()
    await f.queue("antinuke", { type: "trust-set", userIds: [] })
    assert.deepEqual((await f.snapshot("antinuke")).jobs[0]!.operation, { type: "trust-set", userIds: [] })
})

test("Who gets staff rights back is not in what every manager reads", async () => {
    const f = await fixture()
    await f.queue("rights", { type: "clear", userId: "7654321" })
    const { jobs } = await f.snapshot("rights")
    assert.deepEqual(jobs[0]!.subject, { type: "clear" })
    assert.ok(!JSON.stringify(jobs).includes("7654321"))
})
