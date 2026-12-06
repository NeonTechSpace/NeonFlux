import assert from "node:assert/strict"
import { api } from "../convex/_generated/api.js"
import type { PresetName, PresetPlan } from "@neonflux/contracts/presets"
import { readSetupSections } from "../convex/setupCheck.ts"
import { convexBackend } from "./convex-backend.ts"
import { botCall } from "./bot-service.ts"
import { scopedTest } from "./test-env.ts"

const now = Date.parse("2026-01-01T00:00:00Z"),
    secret = "synthetic-preset-test-secret-not-a-credential-00"
const test = scopedTest({
    env: {
        NEONFLUX_SERVER_ID: "10",
        FLUXER_CLIENT_ID: "30",
        NEONFLUX_BOT_API_SECRET: secret,
        NEONFLUX_SERVER_MODE: undefined,
    },
    setup: (t) => {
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
            throw new Error("Unexpected synthetic provider request")
        })
    },
})
const modules = Object.fromEntries(
    [
        "presets",
        "moderation",
        "leveling",
        "tickets",
        "events",
        "profiles",
        "giveaways",
        "reminders",
        "publishing",
        "analytics",
        "lockdown",
        "helpDesk",
        "dashboard",
        "dashboardConfiguration",
        "metadataLogs",
        "botService",
        "_generated/api",
        "_generated/server",
    ].map((name) => [
        `../convex/${name}.${name.startsWith("_generated") ? "js" : "ts"}`,
        () => import(`../convex/${name}.${name.startsWith("_generated") ? "js" : "ts"}`),
    ]),
)
const actor = {
    originServerId: "10",
    userId: "20",
    roleIds: [],
    isOwner: false,
    isAdministrator: true,
    nativePermissionAuthorized: true,
}

function fixture() {
    const t = convexBackend(modules)
    let sequence = 1000
    const call = async (path: string, body: unknown, expected = 200): Promise<any> => {
        const response = await botCall(t, path, body),
            result = await response.json()
        assert.equal(response.status, expected, JSON.stringify(result))
        return result
    }
    const plans = async (): Promise<PresetPlan[]> => (await call("/preset/plans", { serverId: "10" })).presets
    const plan = async (name: PresetName) => (await plans()).find((row) => row.name === name)!
    const apply = (name: string, token: string, expected = 200, who = actor) =>
        call(
            "/preset/apply",
            { serverId: "10", messageId: String(++sequence), createdAt: now, actor: who, name, token },
            expected,
        )
    const rules = () =>
        t.run(async (ctx) =>
            (await ctx.db.query("automodRules").collect())
                .map((row) => row.rule)
                .sort((a, b) => a.name.localeCompare(b.name)),
        )
    const audit = () =>
        t.run(async (ctx) => (await ctx.db.query("auditLogEntries").collect()).map((row) => [row.feature, row.setting]))
    const setupStates = () => t.run((ctx) => readSetupSections(ctx, "10"))
    return { t, call, plans, plan, apply, rules, audit, setupStates }
}

test("Every preset previews exactly the settings it would change from normalized defaults", async () => {
    const f = fixture()
    const allPlans = await f.plans()
    assert.deepEqual(
        allPlans.map((row) => [row.name, row.kind]),
        [
            ["gaming", "community"],
            ["support", "community"],
            ["creator", "community"],
            ["relaxed", "security"],
            ["balanced", "security"],
            ["strict", "security"],
        ],
    )
    // Every description fits cleanly under 160 chars, every (family, setting) pair is unique, and no value renders as [object Object] or null
    for (const preset of allPlans) {
        assert.ok(preset.description.length <= 160, `${preset.name} description too long: ${preset.description.length}`)
        const keys = new Set<string>()
        for (const item of preset.changes) {
            const pair = `${item.family}:${item.setting}`
            assert.equal(keys.has(pair), false, `Duplicate (${pair}) in ${preset.name}`)
            keys.add(pair)
            assert.notEqual(item.from, item.to, `No-op change for ${pair} in ${preset.name}`)
            assert.equal(item.from.includes("[object"), false)
            assert.equal(item.to.includes("[object"), false)
            assert.notEqual(item.from, "null")
            assert.notEqual(item.to, "null")
            assert.ok(item.setting.length < 200 && item.from.length < 200 && item.to.length < 200)
        }
    }
    const formatChanges = (preset: PresetPlan) =>
        preset.changes.map((change) => `${change.family} | ${change.setting}: ${change.from} → ${change.to}`)
    assert.deepEqual(formatChanges(await f.plan("gaming")), [
        "leveling | leveling: off → on",
        "leveling | XP per message: 15 → 20",
        "leveling | level-up messages: off → in channel",
        "events | events: off → on",
        "events | event discussion threads: off → on",
        "profile | profiles: off → on",
        "profile | profile cooldown seconds: none → 30",
        "giveaways | giveaways: off → on",
        "reminders | reminders: off → on",
        "reminders | reminders per member: 25 → 15",
        "publishing | publishing: off → on",
        "analytics | analytics: off → on",
    ])
    // Leveling is already off on a new server, so support skips leveling
    assert.deepEqual(formatChanges(await f.plan("support")), [
        "tickets | tickets: off → on",
        "tickets | ticket history days: 30 → 90",
        "tickets | ticket category support: none → private, 2 intake questions",
        "helpdesk | help desk reply reminder hours: 24 → 12",
        "reminders | reminders: off → on",
        "reminders | reminders per member: 25 → 10",
        "publishing | publishing: off → on",
        "analytics | analytics: off → on",
    ])
    assert.deepEqual(formatChanges(await f.plan("creator")), [
        "leveling | leveling: off → on",
        "leveling | XP per message: 15 → 10",
        "leveling | XP cooldown seconds: 60 → 120",
        "leveling | level-up messages: off → in channel (reward levels only)",
        "events | events: off → on",
        "events | event discussion threads: off → on",
        "profile | profiles: off → on",
        "profile | profile cooldown seconds: none → 60",
        "giveaways | giveaways: off → on",
        "reminders | reminders: off → on",
        "reminders | reminders per member: 25 → 10",
        "publishing | publishing: off → on",
        "analytics | analytics: off → on",
    ])
    assert.deepEqual(formatChanges(await f.plan("relaxed")), [
        "moderation | manual moderation: off → on",
        "moderation | appeals: off → on",
        "moderation | automod: off → on",
        "moderation | automod mode: test mode → enforcing",
        "moderation | security: off → on",
        "moderation | security mode: test mode → enforcing",
        "moderation | alt-account screening: off → on",
        "moderation | alt-account minimum age hours: 24 → 12",
        "moderation | rule preset-spam: none → spam, delete at 8 in 10 seconds",
        "moderation | rule preset-lookalikes: none → deceptive-links, delete",
        "moderation | rule preset-attachments: none → attachments, delete",
        "lockdown | lockdown pauses invites: off → on",
    ])
    assert.deepEqual(formatChanges(await f.plan("balanced")), [
        "moderation | manual moderation: off → on",
        "moderation | appeals: off → on",
        "moderation | automatic warning timeout: off → on",
        "moderation | automod: off → on",
        "moderation | automod mode: test mode → enforcing",
        "moderation | security: off → on",
        "moderation | security mode: test mode → enforcing",
        "moderation | join-burst detection: off → on",
        "moderation | join-burst window seconds: 10 → 30",
        "moderation | pause invites on join bursts: off → on",
        "moderation | alt-account screening: off → on",
        "moderation | new-member probation: off → on",
        "moderation | new-member probation minutes: 30 → 15",
        "moderation | probation blocks attachments: on → off",
        "moderation | probation blocks forwards: on → off",
        "moderation | rule preset-spam: none → spam, delete at 6 in 10 seconds",
        "moderation | rule preset-repeat: none → repeat, delete at 4 in 30 seconds",
        "moderation | rule preset-mentions-single: none → mentions, delete at 6 per message",
        "moderation | rule preset-mentions: none → mention-rate, delete at 12 in 30 seconds",
        "moderation | rule preset-lookalikes: none → deceptive-links, delete",
        "moderation | rule preset-attachments: none → attachments, delete",
        "moderation | rule preset-channel-burst: none → channel-burst, timeout of 10 minutes at 4 channels in 15 seconds",
        "moderation | rule preset-raid-wave: none → raid-wave, delete at 4 accounts in 20 seconds",
        "lockdown | lockdown pauses invites: off → on",
        "lockdown | lockdown pauses member DMs: off → on",
    ])
    assert.deepEqual(formatChanges(await f.plan("strict")), [
        "moderation | manual moderation: off → on",
        "moderation | appeals: off → on",
        "moderation | automatic warning timeout: off → on",
        "moderation | warning limit count: 3 → 2",
        "moderation | warning timeout seconds: 3600 → 21600",
        "moderation | automod: off → on",
        "moderation | automod mode: test mode → enforcing",
        "moderation | automod checks webhook and bot messages: off → on",
        "moderation | security: off → on",
        "moderation | security mode: test mode → enforcing",
        "moderation | join-burst detection: off → on",
        "moderation | join-burst threshold: 10 → 5",
        "moderation | join-burst window seconds: 10 → 30",
        "moderation | DEFCON 2 on join bursts: off → on",
        "moderation | pause invites on join bursts: off → on",
        "moderation | alt-account screening: off → on",
        "moderation | alt-account action: log → quarantine",
        "moderation | alt-account minimum age hours: 24 → 72",
        "moderation | alt-account require avatar: off → on",
        "moderation | new-member probation: off → on",
        "moderation | probation action: delete → timeout",
        "moderation | rule preset-spam: none → spam, timeout of 10 minutes at 5 in 10 seconds",
        "moderation | rule preset-repeat: none → repeat, delete at 3 in 30 seconds",
        "moderation | rule preset-mentions-single: none → mentions, timeout of 10 minutes at 5 per message",
        "moderation | rule preset-mentions: none → mention-rate, timeout of 10 minutes at 8 in 30 seconds",
        "moderation | rule preset-links: none → link-rate, delete at 5 in 30 seconds",
        "moderation | rule preset-lookalikes: none → deceptive-links, timeout of 15 minutes",
        "moderation | rule preset-attachments: none → attachments, delete",
        "moderation | rule preset-channel-burst: none → channel-burst, timeout of 30 minutes at 3 channels in 15 seconds",
        "moderation | rule preset-raid-wave: none → raid-wave, timeout of 15 minutes at 3 accounts in 20 seconds",
        "lockdown | lockdown pauses invites: off → on",
        "lockdown | lockdown pauses member DMs: off → on",
        "lockdown | lockdown ends live stages: off → on",
    ])
    // Previewing changes nothing
    assert.equal((await f.rules()).length, 0)
    assert.deepEqual(await f.audit(), [])
})

test("Applying any preset on a fresh server leaves zero features in setup state and is idempotent", async () => {
    const names: PresetName[] = ["gaming", "support", "creator", "relaxed", "balanced", "strict"]
    for (const name of names) {
        const f = fixture()
        const preview = await f.plan(name)
        assert.ok(preview.changes.length > 0, `${name} should have changes on a fresh server`)
        const applied = await f.apply(name, preview.token)
        assert.deepEqual(applied.plan, preview)
        const sections = await f.setupStates()
        const needingSetup = sections.filter((section) => section.state === "setup").map((section) => section.id)
        assert.deepEqual(needingSetup, [], `${name} left features needing setup: ${needingSetup.join(", ")}`)
        // Re-previewing after apply shows zero changes
        assert.deepEqual((await f.plan(name)).changes, [], `${name} was not idempotent`)
    }
})

test("Community kits and security baselines have zero overlapping families and compose cleanly", async () => {
    const f = fixture()
    const plans = await f.plans()
    const communityFamilies = new Set(
        plans.filter((p) => p.kind === "community").flatMap((p) => p.changes.map((c) => c.family)),
    )
    const securityFamilies = new Set(
        plans.filter((p) => p.kind === "security").flatMap((p) => p.changes.map((c) => c.family)),
    )
    for (const family of communityFamilies)
        assert.equal(securityFamilies.has(family), false, `Overlapping preset family: ${family}`)

    // Pair support + balanced on one server
    const support = await f.plan("support")
    await f.apply("support", support.token)
    const balanced = await f.plan("balanced")
    assert.equal(balanced.changes.length, 25)
    await f.apply("balanced", balanced.token)
    assert.deepEqual((await f.plan("support")).changes, [])
    assert.deepEqual((await f.plan("balanced")).changes, [])
    const sections = await f.setupStates()
    assert.deepEqual(
        sections.filter((s) => s.state === "setup"),
        [],
    )
    assert.equal(sections.find((s) => s.id === "tickets")?.state, "on")
    assert.equal(sections.find((s) => s.id === "moderation")?.state, "on")
    assert.equal(sections.find((s) => s.id === "helpdesk")?.state, "off")
})

test("Applying needs the owner or an Administrator and confirmed preview, handles sequential events revisions and leveling diffs", async () => {
    const f = fixture(),
        gaming = await f.plan("gaming")
    await f.apply("gaming", gaming.token, 403, { ...actor, isAdministrator: false })
    await f.apply("gaming", "00000000", 409)
    // The contract allows only the six preset names, so an unknown name is malformed
    await f.apply("unknown", gaming.token, 400)
    assert.deepEqual((await f.apply("gaming", gaming.token)).plan, gaming)
    const leveling = await f.t.run((ctx) => ctx.db.query("levelingSettings").first()),
        events = await f.t.run((ctx) => ctx.db.query("eventSettings").first()),
        profile = await f.t.run((ctx) => ctx.db.query("profileSettings").first()),
        giveaways = await f.t.run((ctx) => ctx.db.query("giveawaySettings").first()),
        reminders = await f.t.run((ctx) => ctx.db.query("reminderSettings").first()),
        publishing = await f.t.run((ctx) => ctx.db.query("publishingSettings").first()),
        analytics = await f.t.run((ctx) => ctx.db.query("analyticsSettings").first())
    assert.deepEqual(
        [
            leveling?.config.enabled,
            leveling?.config.xpPerMessage,
            leveling?.config.cooldownSeconds,
            leveling?.config.levelUp,
            events?.enabled,
            events?.threads,
            events?.revision,
            profile?.enabled,
            profile?.cooldownSeconds,
            giveaways?.enabled,
            reminders?.enabled,
            reminders?.memberLimit,
            publishing?.enabled,
            analytics?.enabled,
        ],
        [true, 20, 60, { channelId: null, rewardsOnly: false }, true, true, 3, true, 30, true, true, 15, true, true],
    )
    assert.deepEqual(await f.audit(), [
        ["leveling", "preset gaming"],
        ["events", "preset gaming"],
        ["profile", "preset gaming"],
        ["giveaways", "preset gaming"],
        ["reminders", "preset gaming"],
        ["publishing", "preset gaming"],
        ["analytics", "switch"],
    ])
    // A second application changes nothing, and creator diffs only the differing leveling/profile/reminder settings
    assert.deepEqual((await f.plan("gaming")).changes, [])
    const creator = await f.plan("creator")
    assert.deepEqual(
        creator.changes.map((change) => `${change.setting}: ${change.from} → ${change.to}`),
        [
            "XP per message: 20 → 10",
            "XP cooldown seconds: 60 → 120",
            "level-up messages: in channel → in channel (reward levels only)",
            "profile cooldown seconds: 30 → 60",
            "reminders per member: 15 → 10",
        ],
    )
    // Changing leveling to replace + dedicated channel shows clean human-readable from values and invalidates stale token
    await f.call("/levels/manage", {
        serverId: "10",
        messageId: "1500",
        createdAt: now,
        actor,
        operation: {
            type: "settings",
            expectedRevision: leveling!.config.revision,
            patch: { xpPerMessage: 30, rewardMode: "replace", levelUp: { channelId: "555", rewardsOnly: false } },
        },
    })
    await f.apply("creator", creator.token, 409)
    const gamingAgain = await f.plan("gaming")
    assert.deepEqual(
        gamingAgain.changes.map((change) => `${change.setting}: ${change.from} → ${change.to}`),
        [
            "XP per message: 30 → 20",
            "level reward mode: replace → stack",
            "level-up messages: dedicated channel → in channel",
        ],
    )
})

test("Support starter category is non-destructive and audited even when ticket settings already match", async () => {
    const f = fixture()
    // Pre-configure ticket settings without creating the support category
    await f.t.run(async (ctx) => {
        await ctx.db.insert("ticketSettings", {
            serverId: "10",
            config: { enabled: true, retentionDays: 90 },
            nextCategoryRevision: 4,
            nextIntakeNo: 1,
            nextTicketNo: 1,
            nextEntryNo: 1,
            nextAttemptNo: 1,
            nextTranscriptNo: 1,
            activeTickets: 0,
        })
    })
    const preview = await f.plan("support")
    const ticketChanges = preview.changes.filter((c) => c.family === "tickets")
    assert.deepEqual(ticketChanges, [
        {
            family: "tickets",
            setting: "ticket category support",
            from: "none",
            to: "private, 2 intake questions",
        },
    ])
    await f.apply("support", preview.token)
    const category = await f.t.run((ctx) =>
        ctx.db
            .query("ticketCategories")
            .withIndex("by_name", (q) => q.eq("serverId", "10").eq("config.name", "support"))
            .unique(),
    )
    assert.ok(category)
    assert.equal(category.config.visibility, "private")
    assert.equal(category.config.description, "Private help requests handled by server staff")
    assert.deepEqual(category.config.questions, [
        "What do you need help with?",
        "What details or steps should staff know?",
    ])
    // Ticket category creation produced an audit entry via auditFocus
    assert.ok((await f.audit()).some(([feature, setting]) => feature === "tickets" && setting === "preset support"))

    // Customizing the existing "support" category stays untouched on a second preview/apply
    const f2 = fixture()
    await f2.t.run(async (ctx) => {
        await ctx.db.insert("ticketCategories", {
            serverId: "10",
            config: {
                name: "support",
                revision: 1,
                enabled: true,
                visibility: "public",
                description: "Existing custom support category",
                parentId: null,
                supportRoleIds: [],
                questions: ["Custom question?"],
                cannedReplies: [],
            },
        })
    })
    const preview2 = await f2.plan("support")
    assert.equal(
        preview2.changes.some((c) => c.setting === "ticket category support"),
        false,
    )
    await f2.apply("support", preview2.token)
    const preserved = await f2.t.run((ctx) =>
        ctx.db
            .query("ticketCategories")
            .withIndex("by_name", (q) => q.eq("serverId", "10").eq("config.name", "support"))
            .unique(),
    )
    assert.equal(preserved?.config.visibility, "public")
    assert.equal(preserved?.config.description, "Existing custom support category")
    assert.deepEqual(preserved?.config.questions, ["Custom question?"])
})

test("Security levels add or update only their own rules with per-rule durations and never delete or replace others", async () => {
    const f = fixture()
    // The manager's own rules, one of them under a preset rule name with another type
    const own = {
        enabled: true,
        priority: 5,
        action: "log",
        threshold: 3,
        windowSeconds: 10,
        durationSeconds: 60,
        patterns: ["bad"],
        domainMode: "block",
        channelIds: [],
        exemptChannelIds: [],
        exemptRoleIds: ["70"],
    }
    await f.call("/moderation/manage", {
        serverId: "10",
        messageId: "1600",
        createdAt: now,
        actor,
        operation: { type: "rule-create", rule: { ...own, name: "mine", type: "words" } },
    })
    await f.call("/moderation/manage", {
        serverId: "10",
        messageId: "1601",
        createdAt: now,
        actor,
        operation: { type: "rule-create", rule: { ...own, name: "preset-links", type: "words" } },
    })
    await f.apply("balanced", (await f.plan("balanced")).token)
    const strict = await f.plan("strict")
    assert.equal(
        strict.changes.some((change) => change.setting === "rule preset-links"),
        false,
    )
    assert.deepEqual(
        strict.changes
            .filter((change) => change.setting.startsWith("rule "))
            .map((change) => `${change.setting}: ${change.from} → ${change.to}`),
        [
            "rule preset-spam: spam, delete at 6 in 10 seconds → spam, timeout of 10 minutes at 5 in 10 seconds",
            "rule preset-repeat: repeat, delete at 4 in 30 seconds → repeat, delete at 3 in 30 seconds",
            "rule preset-mentions-single: mentions, delete at 6 per message → mentions, timeout of 10 minutes at 5 per message",
            "rule preset-mentions: mention-rate, delete at 12 in 30 seconds → mention-rate, timeout of 10 minutes at 8 in 30 seconds",
            "rule preset-lookalikes: deceptive-links, delete → deceptive-links, timeout of 15 minutes",
            "rule preset-channel-burst: channel-burst, timeout of 10 minutes at 4 channels in 15 seconds → channel-burst, timeout of 30 minutes at 3 channels in 15 seconds",
            "rule preset-raid-wave: raid-wave, delete at 4 accounts in 20 seconds → raid-wave, timeout of 15 minutes at 3 accounts in 20 seconds",
        ],
    )
    await f.apply("strict", strict.token)
    const rules = await f.rules()
    assert.deepEqual(
        rules.map((rule) => [rule.name, rule.type, rule.action, rule.durationSeconds]),
        [
            ["mine", "words", "log", 60],
            ["preset-attachments", "attachments", "delete", 600],
            ["preset-channel-burst", "channel-burst", "timeout", 1800],
            ["preset-links", "words", "log", 60],
            ["preset-lookalikes", "deceptive-links", "timeout", 900],
            ["preset-mentions", "mention-rate", "timeout", 600],
            ["preset-mentions-single", "mentions", "timeout", 600],
            ["preset-raid-wave", "raid-wave", "timeout", 900],
            ["preset-repeat", "repeat", "delete", 600],
            ["preset-spam", "spam", "timeout", 600],
        ],
    )
    // A lower level keeps the rules a higher one added while stepping down moderation and lockdown settings
    await f.apply("relaxed", (await f.plan("relaxed")).token)
    assert.equal((await f.rules()).length, 10)
    const settings = await f.t.run((ctx) => ctx.db.query("moderationSettings").first())
    const lockdown = await f.t.run((ctx) => ctx.db.query("lockdownSettings").first())
    assert.deepEqual(
        [
            settings?.config.joinEnabled,
            settings?.config.joinPauseInvites,
            settings?.config.securityEnabled,
            settings?.config.automodBotMessagesEnabled,
            settings?.config.warningPenaltyEnabled,
            settings?.config.altAction,
            settings?.config.altMinAccountAgeHours,
            settings?.config.altRequireAvatar,
            settings?.config.probationEnabled,
            lockdown?.pauseInvites,
            lockdown?.pauseMemberDms,
            lockdown?.endLiveStages,
        ],
        [false, false, true, false, false, "log", 12, false, false, true, false, false],
    )
})

test("The dashboard applies a confirmed preset as one request and records each family on its own", async () => {
    const f = fixture()
    const session = await f.t.action(api.dashboard.admit, { accessToken: "synthetic-preset-provider-token" }),
        args = { sessionToken: session.sessionToken, serverId: "10" }
    const snapshot = async () => {
        const view = await f.t.query(api.dashboardConfiguration.snapshot, { ...args, family: "presets" })
        if (view.family !== "presets") throw new Error("Wrong family")
        return view
    }
    const before = await snapshot(),
        support = before.data.presets.find((row) => row.name === "support")!
    const job = await f.t.action(api.dashboardConfiguration.queue, {
        ...args,
        family: "presets",
        operation: { type: "apply", name: "support", token: support.token },
        expectedConfigRevision: before.configRevision,
        requestId: "00000000-0000-4000-8000-000000000001",
    })
    const executed = await f.call("/dashboard-configuration/execute", {
        serverId: "10",
        originServerId: "10",
        jobId: job.jobId,
        actorId: "20",
        managerAuthorized: true,
        observedAt: now,
        actor,
    })
    assert.equal(executed.job.state, "applied")
    assert.deepEqual(
        await f.t.run(async (ctx) =>
            (await ctx.db.query("auditLogEntries").collect()).map((row) => [row.feature, row.setting, row.source]),
        ),
        [
            ["tickets", "preset support", "preset"],
            ["helpdesk", "preset support", "preset"],
            ["reminders", "preset support", "preset"],
            ["publishing", "preset support", "preset"],
            ["analytics", "switch", "preset"],
        ],
    )
    const after = await snapshot()
    assert.equal(after.configRevision, before.configRevision + 1)
    assert.deepEqual(after.data.presets.find((row) => row.name === "support")!.changes, [])
    // An Administrator is required, like in chat
    const again = await f.t.action(api.dashboardConfiguration.queue, {
        ...args,
        family: "presets",
        operation: { type: "apply", name: "gaming", token: after.data.presets[0]!.token },
        expectedConfigRevision: after.configRevision,
        requestId: "00000000-0000-4000-8000-000000000002",
    })
    await f.call(
        "/dashboard-configuration/execute",
        {
            serverId: "10",
            originServerId: "10",
            jobId: again.jobId,
            actorId: "20",
            managerAuthorized: true,
            observedAt: now,
            actor: { ...actor, isAdministrator: false },
        },
        403,
    )
})

test("Applying a multi-family preset emits exactly one coalesced Bot Config summary card when settings are routed", async () => {
    const f = fixture()
    const { metadataState } = await import("../convex/metadataLogsStore.ts")
    await f.t.run(async (ctx) => {
        const state = await metadataState(ctx, "10")
        await ctx.db.patch(state._id, {
            enabled: true,
            routes: state.routes.map((route) =>
                route.category === "settings" ? { ...route, enabled: true, channelId: "60", ownerId: "20" } : route,
            ),
        })
    })
    const preview = await f.plan("gaming")
    assert.ok(preview.changes.length > 1)
    await f.apply("gaming", preview.token)
    const auditEntries = await f.t.run((ctx) => ctx.db.query("auditLogEntries").collect())
    assert.equal(auditEntries.length, 7)
    assert.ok(auditEntries.every((row) => row.source === "preset"))
    const fluxerCards = await f.t.run((ctx) => ctx.db.query("metadataLogRecords").collect())
    assert.equal(fluxerCards.length, 1)
    assert.equal(fluxerCards[0]!.event.source.kind, "preset")
    assert.equal(fluxerCards[0]!.event.details?.source, "preset")
    // Enabling analytics through a preset marks serverRuntimeReloads so the bot reloads analytics
    const reloadRow = await f.t.run((ctx) =>
        ctx.db
            .query("serverRuntimeReloads")
            .withIndex("by_server", (q) => q.eq("serverId", "10"))
            .unique(),
    )
    assert.equal(reloadRow?.due, true)
    assert.equal(reloadRow?.families.includes("analytics"), true)
})

test("Preset refusals tag REFUSED with actionable messages for stale previews, custom event command collisions and 100-rule capacity", async () => {
    // 1. Stale preview token returns 409 REFUSED with an actionable message
    const staleFixture = fixture()
    const stale = await staleFixture.apply("gaming", "00000000", 409)
    assert.equal(stale.code, "REFUSED")
    assert.equal(stale.error, "Settings changed since this preview. Review the updated changes and confirm again")

    // 2. Existing custom command named "event" returns 409 REFUSED when applying a preset that enables events
    const collisionFixture = fixture()
    await collisionFixture.t.run(async (ctx) => {
        await ctx.db.insert("responseDefinitions", {
            serverId: "10",
            kind: "custom",
            name: "event",
            reply: { type: "text", text: "Existing custom command" },
            channelIds: [],
            roleIds: [],
            cooldownSeconds: 0,
            priority: 0,
            enabled: true,
            createdAt: now,
            updatedAt: now,
        })
    })
    const gaming = await collisionFixture.plan("gaming")
    const collision = await collisionFixture.apply("gaming", gaming.token, 409)
    assert.equal(collision.code, "REFUSED")
    assert.equal(
        collision.error,
        "A custom command named event already exists. Rename or remove it before enabling events",
    )

    // 3. 100 existing automod rules return 429 REFUSED when applying a security preset that adds rules
    const capacityFixture = fixture()
    await capacityFixture.t.run(async (ctx) => {
        for (let i = 0; i < 100; i++) {
            const ruleName = `existing-${i}`
            await ctx.db.insert("automodRules", {
                serverId: "10",
                name: ruleName,
                rule: {
                    name: ruleName,
                    type: "spam",
                    enabled: true,
                    priority: 1,
                    action: "delete",
                    threshold: 5,
                    windowSeconds: 10,
                    durationSeconds: 60,
                    patterns: [],
                    domainMode: "block",
                    channelIds: [],
                    exemptChannelIds: [],
                    exemptRoleIds: [],
                },
            })
        }
    })
    const relaxed = await capacityFixture.plan("relaxed")
    const full = await capacityFixture.apply("relaxed", relaxed.token, 429)
    assert.equal(full.code, "REFUSED")
    assert.equal(full.error, "This server is at its 100 automod rule limit. Remove rules before adding more")
})
