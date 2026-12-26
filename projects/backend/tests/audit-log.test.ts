import assert from "node:assert/strict"
import { readdirSync } from "node:fs"
import { afterEach, beforeEach, mock, test } from "node:test"
import { api, internal } from "../convex/_generated/api.js"
import type { DashboardAuditPage } from "../dashboard-contracts.js"
import { AUDIT_RETENTION_MS, auditChanges, describeChange, operationLabel, recordAudit } from "../convex/auditLog.ts"
import { RETENTION_PASSES } from "../convex/retention.ts"
import { backupWriteConfig } from "../convex/backupWrites.ts"
import { convexBackend } from "./convex-backend.ts"
import { fluxerDiscovery, fluxerGuild, fluxerOAuthMe } from "./test-env.ts"

const keys = ["NEONFLUX_SERVER_MODE", "NEONFLUX_SERVER_ID", "NEONFLUX_BOT_API_SECRET", "FLUXER_CLIENT_ID"] as const
const original = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
const start = Date.parse("2026-01-01T00:00:00Z")
let now = start
beforeEach(() => {
    for (const key of keys) delete process.env[key]
    process.env.NEONFLUX_SERVER_ID = "10"
    process.env.FLUXER_CLIENT_ID = "30"
    process.env.NEONFLUX_BOT_API_SECRET = "synthetic-audit-log-secret-00000000000000000000"
    now = start
    mock.method(Date, "now", () => now)
    mock.timers.enable({ apis: ["setTimeout"] })
    mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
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
})
afterEach(() => {
    mock.restoreAll()
    mock.timers.reset()
    for (const key of keys) {
        if (original[key] === undefined) delete process.env[key]
        else process.env[key] = original[key]
    }
})

const modules = Object.fromEntries([
    ...readdirSync(new URL("../convex/", import.meta.url))
        .filter((name) => name.endsWith(".ts"))
        .map((name) => [`../convex/${name}`, () => import(`../convex/${name}`)]),
    ["../convex/_generated/api.js", () => import("../convex/_generated/api.js")],
    ["../convex/_generated/server.js", () => import("../convex/_generated/server.js")],
])
const manager = {
    originServerId: "10",
    userId: "20",
    roleIds: [],
    isOwner: false,
    isAdministrator: false,
    nativePermissionAuthorized: true,
}
async function fixture() {
    const t = convexBackend(modules),
        session = await t.action(api.dashboard.admit, { accessToken: "synthetic-audit-provider-token" })
    const args = { sessionToken: session.sessionToken, serverId: "10" }
    const page = (extra: { feature?: string; cursor?: string | null } = {}): Promise<DashboardAuditPage> =>
        t.query(api.auditLog.page, { ...args, cursor: null, ...extra })
    const detail = (entryId: string, serverId = "10") => t.query(api.auditLog.entry, { ...args, serverId, entryId })
    return { t, args, page, detail }
}
// Credential fields of stored rows. None may ever appear in a stored detail
const CREDENTIALS = ["accessToken", "tokenHash", "secret", "callbackToken", "claimToken", "leaseToken"]
const credentialFree = async (t: Awaited<ReturnType<typeof fixture>>["t"]) => {
    const stored = JSON.stringify(await t.run((ctx) => ctx.db.query("auditLogChanges").collect()))
    for (const name of CREDENTIALS) assert.ok(!stored.includes(`"${name}"`) && !stored.includes(`.${name}`), name)
}

test("Website and command setting changes record who changed what, newest first, with every value in Details", async () => {
    const { t, args, page, detail } = await fixture()
    const job = await t.action(api.dashboardConfiguration.queue, {
        ...args,
        family: "leveling",
        operation: { type: "settings", expectedRevision: 1, patch: { xpPerMessage: 25 } },
        expectedConfigRevision: 0,
        requestId: "00000000-0000-4000-8000-000000000001",
    })
    assert.equal(job.applied, true)
    const create = {
        serverId: "10",
        messageId: "1000",
        createdAt: now,
        actorId: "99",
        adminAuthorized: true,
        kind: "custom",
        operation: { type: "create", name: "rules", reply: { type: "text", text: "Synthetic authored reply" } },
    }
    await t.mutation(internal.responses.manage, { request: create })
    // A redelivered command changes nothing and records nothing
    assert.deepEqual(await t.mutation(internal.responses.manage, { request: create }), { duplicate: true })
    await t.mutation(internal.generalSettings.manage, {
        request: { serverId: "10", actorId: "99", managerAuthorized: true, expectedRevision: 0, prefix: "?" },
    })
    assert.deepEqual(
        await t.action(api.dashboard.save, { ...args, section: "general", expectedRevision: 1, prefix: "$" }),
        { saved: true, revision: 2 },
    )
    await t.mutation(internal.analytics.manage, {
        request: { serverId: "10", actorId: "99", managerAuthorized: true, enabled: true },
    })

    const entries = (await page()).entries.map(({ source, actorId, actorName, feature, setting, summary, kind }) => ({
        source,
        actorId,
        actorName,
        feature,
        setting,
        summary,
        kind,
    }))
    assert.deepEqual(entries, [
        {
            source: "chat",
            actorId: "99",
            actorName: undefined,
            feature: "analytics",
            setting: "switch",
            summary: "enabled: off → on",
            kind: "setting",
        },
        {
            source: "dashboard",
            actorId: "20",
            actorName: "Manager",
            feature: "prefix",
            setting: "prefix",
            summary: "prefix: ? → $",
            kind: "setting",
        },
        {
            source: "chat",
            actorId: "99",
            actorName: undefined,
            feature: "prefix",
            setting: "prefix",
            summary: "prefix: ! → ?",
            kind: "setting",
        },
        {
            source: "chat",
            actorId: "99",
            actorName: undefined,
            feature: "responses",
            setting: "create rules",
            summary: "definitions: added custom:rules",
            kind: "setting",
        },
        {
            source: "dashboard",
            actorId: "20",
            actorName: "Manager",
            feature: "leveling",
            setting: "settings",
            summary: "xpPerMessage: 15 → 25",
            kind: "setting",
        },
    ])
    assert.deepEqual(
        (await page({ feature: "prefix" })).entries.map((entry) => entry.source),
        ["dashboard", "chat"],
    )
    // The page stays short and holds no values. Details show every changed value, authored text included
    const listed = (await page()).entries
    assert.ok(!JSON.stringify(listed).includes("Synthetic authored reply"))
    assert.deepEqual(
        listed.map((entry) => entry.detail),
        [true, true, true, true, true],
    )
    const [analytics, website, , created, leveling] = await Promise.all(listed.map((entry) => detail(entry.id)))
    assert.deepEqual(analytics, { changes: [{ path: "enabled", before: false, after: true }], more: 0 })
    assert.deepEqual(website, { changes: [{ path: "prefix", before: "?", after: "$" }], more: 0 })
    assert.deepEqual(leveling!.changes, [{ path: "xpPerMessage", before: 15, after: 25 }])
    assert.ok(
        created!.changes.some(
            (change) =>
                change.path === "definitions[custom:rules].reply.text" &&
                !("before" in change) &&
                change.after === "Synthetic authored reply",
        ),
    )
    assert.ok(!created!.changes.some((change) => /revision|updatedAt|_id|_creationTime/.test(change.path)))
    await credentialFree(t)
})

test("Change summaries name the warning limit's switch and values", () => {
    assert.equal(
        describeChange(
            { settings: { warningPenaltyEnabled: false, warningPenaltyCount: 3 } },
            { settings: { warningPenaltyEnabled: true, warningPenaltyCount: 5 } },
        ),
        "warningPenaltyEnabled: off → on; warningPenaltyCount: 3 → 5",
    )
})
test("Change summaries cover every custom command, which the website reads in one page", async () => {
    const { t, page } = await fixture()
    let messageId = 1000
    const manage = (operation: Record<string, unknown>) =>
        t.mutation(internal.responses.manage, {
            request: {
                serverId: "10",
                messageId: String(messageId++),
                createdAt: now,
                actorId: "99",
                adminAuthorized: true,
                kind: "custom",
                operation,
            },
        })
    const reply = { type: "text", text: "Synthetic reply" }
    for (let index = 1; index <= 21; index++)
        await manage({ type: "create", name: `b${String(index).padStart(2, "0")}`, reply })
    await manage({ type: "create", name: "a01", reply })
    await manage({ type: "disable", name: "b21" })
    assert.deepEqual(
        (await page()).entries.slice(0, 2).map((entry) => entry.summary),
        ["definitions: changed custom:b21", "definitions: added custom:a01"],
    )
})

test("Change summaries cover paged lists longer than one dashboard page", async () => {
    const { t, page } = await fixture()
    let messageId = 1000
    const manage = (operation: Record<string, unknown>) =>
        t.mutation(internal.moderation.manage, {
            request: {
                serverId: "10",
                messageId: String(messageId++),
                createdAt: now,
                actor: { ...manager, userId: "99", isOwner: true },
                operation,
            },
        })
    const rule = (name: string) => ({
        name,
        type: "words",
        enabled: true,
        priority: 0,
        action: "warn",
        threshold: 1,
        windowSeconds: 10,
        durationSeconds: 900,
        patterns: ["blocked"],
        domainMode: "block",
        channelIds: [],
        exemptChannelIds: [],
        exemptRoleIds: [],
    })
    for (let index = 1; index <= 21; index++)
        await manage({ type: "rule-create", rule: rule(`b${String(index).padStart(2, "0")}`) })
    await manage({ type: "rule-create", rule: rule("aaa") })
    await manage({ type: "rule-update", name: "b21", patch: { threshold: 2 } })
    assert.deepEqual(
        (await page()).entries.slice(0, 2).map((entry) => entry.summary),
        ["rules: changed b21", "rules: added aaa"],
    )
})

test("A change to a watchlist entry past the first 1,000 has Details with its reasons, from an update and a removal", async () => {
    const { t, page, detail } = await fixture()
    let messageId = 2000
    const manage = (operation: Record<string, unknown>) =>
        t.mutation(internal.moderation.manage, {
            request: {
                serverId: "10",
                messageId: String(messageId++),
                createdAt: now,
                actor: { ...manager, userId: "99", isOwner: true },
                operation,
            },
        })
    // 1,001 entries, so the last one sorts after the first 1,000 the audit view reads of a list
    const userIds = Array.from({ length: 1001 }, (_, index) => String(5000000 + index))
    await t.run(async (ctx) => {
        for (const userId of userIds)
            await ctx.db.insert("securityWatchlist", {
                serverId: "10",
                userId,
                reason: "Seeded reason",
                createdAt: now,
            })
    })
    const last = userIds.at(-1)!
    await manage({ type: "watchlist-add", userId: last, reason: "New reason" })
    await manage({ type: "watchlist-remove", userId: last })
    const [removed, updated] = (await page()).entries
    assert.deepEqual(
        [updated?.setting, updated?.detail, removed?.setting, removed?.detail],
        [`watchlist-add ${last}`, true, `watchlist-remove ${last}`, true],
    )
    assert.deepEqual(await detail(updated!.id), {
        changes: [
            {
                path: `watchlist[${last}].reason`,
                before: "[Redacted: staff watchlist]",
                after: "[Redacted: staff watchlist]",
            },
        ],
        more: 0,
    })
    assert.deepEqual(await detail(removed!.id), {
        changes: [
            { path: `watchlist[${last}].reason`, before: "[Redacted: staff watchlist]" },
            { path: `watchlist[${last}].userId`, before: last },
        ],
        more: 0,
    })
    assert.deepEqual(
        [updated?.summary, removed?.summary],
        ["watchlist: updated 1 entry (reason redacted)", "watchlist: removed 1 entry (reason redacted)"],
    )
})

test("Creating and changing a draft past the first 1,000 has Details, as other long lists read by key do", async () => {
    const { t, page, detail } = await fixture()
    let messageId = 3000
    const manage = (operation: Record<string, unknown>) =>
        t.mutation(internal.publishing.manage, {
            request: {
                serverId: "10",
                messageId: String(messageId++),
                createdAt: now,
                actor: { ...manager, userId: "99", isOwner: true },
                operation,
            },
        })
    await t.run(async (ctx) => {
        for (let index = 0; index < 1000; index++)
            await ctx.db.insert("publishingDrafts", {
                serverId: "10",
                kind: "draft",
                name: `d${String(index).padStart(4, "0")}`,
                revision: 1,
                content: { content: "Seeded" },
                canonicalContent: { content: "Seeded" },
                createdAt: now,
                updatedAt: now,
            })
    })
    await manage({ type: "draft-create", kind: "draft", name: " D9999 ", content: { content: "First" } })
    await manage({
        type: "draft-update",
        kind: "draft",
        name: "d9999",
        expectedRevision: 1,
        edit: { type: "content", content: "Second" },
    })
    const [changed, created] = (await page()).entries
    assert.ok(
        (await detail(created!.id))!.changes.some(
            (change) => change.path.endsWith(".content") && change.after === "First",
        ),
    )
    assert.deepEqual(
        (await detail(changed!.id))!.changes.filter((change) => change.path.endsWith(".content")),
        [
            { path: "drafts[draft:d9999].canonicalContent.content", before: "First", after: "Second" },
            { path: "drafts[draft:d9999].content.content", before: "First", after: "Second" },
        ],
    )
})

test("Cloning a draft into a template of the same name, and back, records only the new copy in Details", async () => {
    const { t, page, detail } = await fixture()
    let messageId = 4000
    const manage = (operation: Record<string, unknown>) =>
        t.mutation(internal.publishing.manage, {
            request: {
                serverId: "10",
                messageId: String(messageId++),
                createdAt: now,
                actor: { ...manager, userId: "99", isOwner: true },
                operation,
            },
        })
    await manage({ type: "draft-create", kind: "draft", name: "example", content: { content: "Hello" } })
    await manage({
        type: "draft-clone",
        kind: "draft",
        name: "example",
        expectedRevision: 1,
        toKind: "template",
        toName: "example",
    })
    await manage({ type: "draft-create", kind: "template", name: "card", content: { content: "Card" } })
    await manage({
        type: "draft-clone",
        kind: "template",
        name: "card",
        expectedRevision: 1,
        toKind: "draft",
        toName: "card",
    })
    const [back, , cloned] = (await page()).entries
    for (const [entry, to] of [
        [cloned, "template:example"],
        [back, "draft:card"],
    ] as const) {
        const changes = (await detail(entry!.id))!.changes
        assert.ok(changes.length)
        assert.deepEqual(
            changes.filter((change) => "before" in change || !change.path.startsWith(`drafts[${to}].`)),
            [],
        )
        assert.ok(changes.some((change) => change.path === `drafts[${to}].name`))
    }
    assert.deepEqual([cloned?.summary, back?.summary], ["drafts: added template:example", "drafts: added draft:card"])
})

test("The reply style changes from chat and the website at the prefix's revision, recording only the setting that changed", async () => {
    const { t, args, page } = await fixture()
    await t.mutation(internal.generalSettings.manage, {
        request: { serverId: "10", actorId: "99", managerAuthorized: true, expectedRevision: 0, replyStyle: "text" },
    })
    await assert.rejects(
        t.mutation(internal.generalSettings.manage, {
            request: {
                serverId: "10",
                actorId: "99",
                managerAuthorized: true,
                expectedRevision: 1,
                replyStyle: "plain",
            },
        }),
    )
    await assert.rejects(
        t.mutation(internal.generalSettings.manage, {
            request: {
                serverId: "10",
                actorId: "99",
                managerAuthorized: true,
                expectedRevision: 1,
                prefix: "?",
                replyStyle: "embed",
            },
        }),
    )
    // The website form sends the prefix with the style. Only the changed setting is recorded
    assert.deepEqual(
        await t.action(api.dashboard.save, {
            ...args,
            section: "general",
            expectedRevision: 0,
            prefix: "!",
            replyStyle: "embed",
        }),
        { saved: false, conflict: true, revision: 1 },
    )
    assert.deepEqual(
        await t.action(api.dashboard.save, {
            ...args,
            section: "general",
            expectedRevision: 1,
            prefix: "!",
            replyStyle: "embed",
        }),
        { saved: true, revision: 2 },
    )
    const general = await t.query(api.dashboardViews.general, args)
    assert.deepEqual(
        {
            serverId: general.serverId,
            prefix: general.prefix,
            replyStyle: general.replyStyle,
            revision: general.revision,
        },
        {
            serverId: "10",
            prefix: "!",
            replyStyle: "embed",
            revision: 2,
        },
    )
    assert.equal(general.fieldMeta?.replyStyle?.rev, 2)
    assert.equal(general.fieldMeta?.replyStyle?.source, "dashboard")
    assert.equal(general.fieldMeta?.replyStyle?.actorId, "20")
    assert.equal(general.fieldMeta?.replyStyle?.actorName, "Manager")
    const entries = (await page()).entries.map(({ source, feature, setting, summary }) => ({
        source,
        feature,
        setting,
        summary,
    }))
    assert.deepEqual(entries, [
        { source: "dashboard", feature: "replies", setting: "replyStyle", summary: "style: text → embed" },
        { source: "chat", feature: "replies", setting: "replyStyle", summary: "style: embed → text" },
    ])
    assert.deepEqual((await page({ feature: "replies" })).entries.length, 2)
})

test("Logging, role settings and a backup restore record through their shared write paths", async () => {
    const { t, page, detail } = await fixture()
    const owner = {
        originServerId: "10",
        userId: "99",
        roleIds: [],
        isOwner: true,
        isAdministrator: false,
        nativePermissionAuthorized: true,
    }
    const member = (userId: string, isBot = false) => ({
        originServerId: "10",
        userId,
        joinedAt: "2020-01-01T00:00:00Z",
        roleIds: [],
        isBot,
        timeoutUntil: null,
        canView: true,
        canReadHistory: true,
    })
    const context = {
        originServerId: "10",
        observedAt: now,
        actor: owner,
        member: member("99"),
        botMember: member("999", true),
        channelId: "50",
        channelType: 0,
        botId: "999",
        botAuthorized: true,
        actorAuthorized: true,
        actorKind: "human",
        botKind: "bot",
    }
    await t.mutation(internal.metadataLogs.manage, {
        request: {
            serverId: "10",
            messageId: "100",
            createdAt: now,
            context,
            operation: { type: "module", expectedRevision: 1, enabled: true },
        },
    })
    await t.mutation(internal.roles.manage, {
        request: {
            serverId: "10",
            messageId: "101",
            createdAt: now,
            actor: owner,
            operation: { type: "settings", patch: { verificationEnabled: true } },
        },
    })
    await t.run((ctx) =>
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
    assert.deepEqual(
        (await page()).entries.map(({ feature, setting, summary, actorId }) => ({
            feature,
            setting,
            summary,
            actorId,
        })),
        [
            {
                feature: "responses",
                setting: "restore response",
                summary: "Restored custom_restored from a backup",
                actorId: "99",
            },
            { feature: "roles", setting: "settings", summary: "verificationEnabled: off → on", actorId: "99" },
            { feature: "logs", setting: "module", summary: "enabled: off → on", actorId: "99" },
        ],
    )
    const [, roles] = (await page()).entries
    assert.deepEqual((await detail(roles!.id))!.changes, [{ path: "verificationEnabled", before: false, after: true }])
    // Role panels are read as stored documents, whose system fields and server are no change
    await t.mutation(internal.roles.manage, {
        request: {
            serverId: "10",
            messageId: "102",
            createdAt: now,
            actor: owner,
            operation: { type: "panel-create", name: "colors", kind: "reaction" },
        },
    })
    const [panel] = (await page()).entries
    const created = (await detail(panel!.id))!.changes
    assert.ok(created.some((change) => change.path === "panels[reaction:colors].name" && change.after === "colors"))
    assert.deepEqual(
        created.filter((change) => /_id|_creationTime|serverId|revision/.test(change.path)),
        [],
    )
    await credentialFree(t)
})

test("A confirmed restore item keeps the restore check's before and after values as its Details", async () => {
    const { t, page, detail } = await fixture()
    await t.run((ctx) =>
        backupWriteConfig(
            {
                ctx,
                serverId: "10",
                ownerId: "99",
                key: "backup:synthetic:2",
                roles: [],
                now,
                changes: [
                    { path: "reply.text", before: "Old reply", after: "Restored" },
                    { path: "enabled", after: true },
                ],
            },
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
    const [entry] = (await page()).entries
    assert.deepEqual(await detail(entry!.id), {
        changes: [
            { path: "reply.text", before: "Old reply", after: "Restored" },
            { path: "enabled", after: true },
        ],
        more: 0,
    })
})

test("Details keep the first 8,000 code units of a long value and count what does not fit in 512 KiB", async () => {
    const { t, page, detail } = await fixture()
    const definitions = (text: string) =>
        Array.from({ length: 1000 }, (_, index) => ({ name: `d${index}`, reply: { type: "text", text } }))
    await t.run(async (ctx) => {
        await recordAudit(
            ctx,
            "10",
            { userId: "20", source: "command" },
            {
                kind: "setting",
                feature: "responses",
                setting: "long",
                summary: "description changed",
                changes: auditChanges({ description: "short" }, { description: "x".repeat(9000) }),
            },
        )
        await recordAudit(
            ctx,
            "10",
            { userId: "20", source: "command" },
            {
                kind: "setting",
                feature: "responses",
                setting: "bulk",
                summary: "definitions changed",
                changes: auditChanges(
                    { definitions: definitions("a".repeat(7000)) },
                    { definitions: definitions("b".repeat(7000)) },
                ),
            },
        )
    })
    const [bulk, long] = (await page()).entries
    assert.deepEqual(await detail(long!.id), {
        changes: [{ path: "description", before: "short", after: "x".repeat(8000), cut: 9000 }],
        more: 0,
    })
    const stored = (await detail(bulk!.id))!
    assert.ok(stored.changes.length > 0 && stored.more > 0)
    assert.equal(stored.changes.length + stored.more, 1000)
    assert.equal(stored.changes[0]!.path, "definitions[d0].reply.text")
    assert.ok(new TextEncoder().encode(JSON.stringify(stored.changes)).length <= 512 * 1024)
})

test("Details keep at most 8,192 small rows, Convex's limit for one array, and count the rest", async () => {
    const { t, page, detail } = await fixture()
    const ids = Array.from({ length: 9000 }, (_, index) => String(100000 + index))
    await t.run((ctx) =>
        recordAudit(
            ctx,
            "10",
            { userId: "20", source: "command" },
            {
                kind: "setting",
                feature: "cleanup",
                setting: "exclusions",
                summary: "exclusions changed",
                changes: auditChanges({ excludedAuthorIds: [] }, { excludedAuthorIds: ids }),
            },
        ),
    )
    const [entry] = (await page()).entries
    const stored = (await detail(entry!.id))!
    assert.equal(stored.changes.length, 8192)
    assert.equal(stored.more, 9001 - 8192)
})

test("Details answer only managers of the entry's own server, and private data entries have none", async () => {
    const { t, args, detail } = await fixture()
    const ids = await t.run(async (ctx) => {
        for (const [serverId, kind] of [
            ["11", "setting"],
            ["10", "private-data-viewed"],
            ["10", "setting"],
        ] as const)
            await recordAudit(
                ctx,
                serverId,
                { userId: "20", source: "website" },
                {
                    kind,
                    feature: "moderation",
                    setting: kind,
                    summary: "Synthetic",
                    changes: [{ path: "reason", before: "Synthetic private reason", after: "Synthetic" }],
                },
            )
        return (await ctx.db.query("auditLogEntries").collect()).map((row) => ({
            id: row._id as string,
            serverId: row.serverId,
            kind: row.kind,
            detail: row.detail,
        }))
    })
    const [foreign, viewed, own] = ids
    assert.deepEqual([viewed!.detail, own!.detail], [undefined, true])
    assert.equal((await t.run((ctx) => ctx.db.query("auditLogChanges").collect())).length, 2)
    assert.equal(await detail(viewed!.id), null)
    assert.equal(await detail(foreign!.id), null)
    assert.equal(await detail("not-an-id"), null)
    await assert.rejects(detail(foreign!.id, "11"))
    assert.equal((await detail(own!.id))!.changes.length, 1)
    await t.mutation(api.dashboard.logout, { sessionToken: args.sessionToken })
    await assert.rejects(detail(own!.id))
})

test("Pages hold 25 entries and continue with a cursor, and only server managers read them", async () => {
    const { t, args, page } = await fixture()
    await t.run(async (ctx) => {
        for (let index = 0; index < 30; index++)
            await recordAudit(
                ctx,
                "10",
                { userId: "20", source: "command" },
                { kind: "setting", feature: "voice", setting: `change ${index}`, summary: "Saved" },
            )
    })
    await t.run((ctx) =>
        recordAudit(
            ctx,
            "10",
            { userId: "20", name: "Manager", source: "website" },
            { kind: "private-data-viewed", feature: "moderation", setting: "case 4", summary: "Viewed a private case" },
        ),
    )
    const first = await page()
    assert.equal(first.entries.length, 25)
    assert.deepEqual([first.entries[0]!.kind, first.entries[1]!.setting], ["private-data-viewed", "change 29"])
    assert.ok(first.nextCursor)
    const second = await page({ cursor: first.nextCursor })
    assert.deepEqual([second.entries.length, second.entries.at(-1)!.setting, second.nextCursor], [6, "change 0", null])
    await assert.rejects(t.query(api.auditLog.page, { ...args, serverId: "11", cursor: null }))
})

test("The retention chain removes entries and their details after 180 days", async () => {
    const { t } = await fixture()
    assert.ok(RETENTION_PASSES.some(([name]) => name === "auditLog"))
    await t.run((ctx) =>
        recordAudit(
            ctx,
            "10",
            { userId: "20", source: "command" },
            {
                kind: "setting",
                feature: "voice",
                setting: "old",
                summary: "Saved",
                changes: [{ path: "enabled", before: false, after: true }],
            },
        ),
    )
    now += AUDIT_RETENTION_MS - 1
    await t.run((ctx) =>
        recordAudit(
            ctx,
            "10",
            { userId: "20", source: "command" },
            { kind: "setting", feature: "voice", setting: "new", summary: "Saved" },
        ),
    )
    await t.mutation(internal.retention.run, {})
    assert.equal((await t.run((ctx) => ctx.db.query("auditLogEntries").collect())).length, 2)
    now += 1
    await t.mutation(internal.retention.run, {})
    assert.deepEqual(
        (await t.run((ctx) => ctx.db.query("auditLogEntries").collect())).map((row) => row.setting),
        ["new"],
    )
    assert.deepEqual(await t.run((ctx) => ctx.db.query("auditLogChanges").collect()), [])
})

test("Change summaries show short values of any setting and name long ones and list items", () => {
    assert.equal(
        describeChange(
            { settings: { enabled: false, cooldown: 60, revision: 3 } },
            { settings: { enabled: true, cooldown: 60, revision: 4 } },
        ),
        "enabled: off → on",
    )
    assert.equal(
        describeChange(
            { settings: { description: "Old synthetic words" } },
            { settings: { description: "New synthetic words" } },
        ),
        "description: Old synthetic words → New synthetic words",
    )
    assert.equal(
        describeChange({ settings: { greeting: "Hi there" } }, { settings: { greeting: "x".repeat(41) } }),
        "greeting changed",
    )
    assert.equal(describeChange({ settings: { note: "Old" } }, { settings: { note: "New" } }), "note: Old → New")
    assert.equal(
        describeChange(
            { rules: [{ name: "spam", threshold: 3 }, { name: "links" }] },
            { rules: [{ name: "spam", threshold: 5 }, { name: "caps" }] },
        ),
        "rules: added caps; rules: removed links; rules: changed spam",
    )
    assert.equal(describeChange({ words: ["a"] }, { words: ["a", "b"] }), "words: 1 → 2 items")
    assert.equal(describeChange({ settings: { enabled: true } }, { settings: { enabled: true } }), "Saved")
    assert.equal(
        describeChange({ settings: null, nickname: null }, { settings: { enabled: true }, nickname: "Bot" }),
        "enabled: none → on; nickname: none → Bot",
    )
    assert.equal(
        operationLabel({ kind: "custom", operation: { type: "definition-create", definition: { name: "hello" } } }),
        "definition-create hello",
    )
    assert.equal(operationLabel({ type: "settings", patch: { enabled: false } }), "settings")
})

test("Saving identical settings records no redundant audit entry while explicit actions still record", async () => {
    const { t, args, page } = await fixture()
    // Unchanged general settings from chat and website bump no revision and write no audit or metadata log entry
    assert.deepEqual(
        await t.mutation(internal.generalSettings.manage, {
            request: { serverId: "10", actorId: "99", managerAuthorized: true, expectedRevision: 0, prefix: "!" },
        }),
        { saved: true, revision: 0 },
    )
    assert.deepEqual(
        await t.action(api.dashboard.save, {
            ...args,
            section: "general",
            expectedRevision: 0,
            prefix: "!",
            replyStyle: "embed",
        }),
        { saved: true, revision: 0 },
    )
    assert.equal((await page()).entries.length, 0)
    assert.equal((await t.run((ctx) => ctx.db.query("metadataLogRecords").collect())).length, 0)

    // Unchanged configuration saves skip redundant audit rows
    const job = await t.action(api.dashboardConfiguration.queue, {
        ...args,
        family: "leveling",
        operation: { type: "settings", expectedRevision: 1, patch: { xpPerMessage: 15 } },
        expectedConfigRevision: 0,
        requestId: "00000000-0000-4000-8000-000000000099",
    })
    assert.equal(job.applied, true)
    assert.equal((await page()).entries.length, 0)

    // Unchanged role settings also record no audit entry
    await t.mutation(internal.roles.manage, {
        request: {
            serverId: "10",
            messageId: "910",
            createdAt: now,
            actor: { ...manager, userId: "99", isOwner: true },
            operation: { type: "settings", patch: { verificationEnabled: false } },
        },
    })
    assert.equal((await page()).entries.length, 0)

    // Explicit action events (nickname reset even when already null, memberlist reorder, private view, export) still record
    await t.mutation(internal.generalSettings.nickname, {
        request: { serverId: "10", actorId: "99", managerAuthorized: true, createdAt: now, nickname: null },
    })
    await t.mutation(internal.memberList.manage, {
        request: {
            serverId: "10",
            messageId: "911",
            createdAt: now,
            actor: { ...manager, userId: "99" },
            managerAuthorized: true,
            operation: { type: "set", roleIds: ["40"] },
        },
    })
    await t.run((ctx) =>
        recordAudit(
            ctx,
            "10",
            { userId: "20", name: "Manager", source: "website" },
            { kind: "server-exported", feature: "export", setting: "export", summary: "Exported server data" },
        ),
    )
    assert.deepEqual(
        (await page()).entries.map(({ kind, feature, setting }) => [kind, feature, setting]),
        [
            ["server-exported", "export", "export"],
            ["setting", "memberlist", "set"],
            ["setting", "nickname", "reset"],
        ],
    )
})

test("Central redactor hard-redacts Tier A secrets and condenses Tier B Fluxer Bot Config embeds", async () => {
    const { redactAuditEntry, projectAuditForFluxer } = await import("../convex/auditRedactor.ts")
    const secretEntry = redactAuditEntry({
        kind: "setting",
        feature: "mcp",
        setting: "token https://user:superpass@example.invalid/hook?token=secret123",
        summary:
            "Issued nf_mcp_syntheticSecretTokenValue1234567890 for https://discord.com/api/webhooks/123456789/abc_SECRET-xyz",
        changes: [
            { path: "token", after: "nf_mcp_syntheticSecretTokenValue1234567890" },
            { path: "webhookUrl", after: "https://api.fluxer.app/api/webhooks/99/token_secret_99" },
            { path: "callback", after: "https://alice:hunter2@hooks.example.invalid/push?secret=topsecret&ok=1" },
            { path: "rules[spam].patterns[0]", after: "synthetic-slur-word" },
            { path: "rules[spam].patterns[1]", after: "another-blocked-word" },
            { path: "rules[spam].patterns[2]", before: "old-word" },
            { path: "answers[password].content", before: "Ask staff", after: "Use the reset page" },
            { path: "answers[password].token", after: "synthetic-value" },
        ],
    })
    // A name in square brackets is an entry's own, while a field of that name is still hidden
    assert.deepEqual(
        secretEntry.changes?.filter((c) => c.path.startsWith("answers")).map((c) => c.after),
        ["Use the reset page", "[Redacted]"],
    )
    assert.ok(!JSON.stringify(secretEntry).includes("nf_mcp_"))
    assert.ok(!JSON.stringify(secretEntry).includes("token_secret_99"))
    assert.ok(!JSON.stringify(secretEntry).includes("hunter2"))
    assert.ok(!JSON.stringify(secretEntry).includes("topsecret"))
    assert.ok(!JSON.stringify(secretEntry).includes("synthetic-slur-word"))
    assert.ok(!JSON.stringify(secretEntry).includes("old-word"))
    const patternChange = secretEntry.changes?.find((c) => c.path === "rules[spam].patterns")
    assert.ok(patternChange)
    assert.equal(patternChange.before, undefined)
    assert.equal(patternChange.after, "Updated (+2 / -1)")
    // Direct array diffs keep exact before/after pattern counts
    const directArrayEntry = redactAuditEntry({
        kind: "setting",
        feature: "moderation",
        setting: "rule-update spam",
        summary: "rules: changed spam",
        changes: [{ path: "rules[spam].patterns", before: ["word-a"], after: ["word-a", "word-b"] }],
    })
    assert.deepEqual(directArrayEntry.changes, [
        { path: "rules[spam].patterns", before: "1 pattern", after: "2 patterns (+1 / -0)" },
    ])

    // Tier B masks watchlist userIds, condenses alerts allowlists, caps prose & escapes backticks, and caps changes at 8
    const watchlistProjected = projectAuditForFluxer(
        redactAuditEntry({
            kind: "setting",
            feature: "moderation",
            setting: "watchlist-add 777777",
            summary: "watchlist: added 777777",
            changes: [
                { path: "watchlist[777777].userId", after: "777777" },
                { path: "watchlist[777777].reason", after: "Synthetic confidential staff note" },
            ],
        }),
    )
    assert.ok(!JSON.stringify(watchlistProjected).includes("777777"))
    assert.ok(!JSON.stringify(watchlistProjected).includes("confidential"))

    const alertsProjected = projectAuditForFluxer({
        kind: "setting",
        feature: "alerts",
        setting: "expect",
        summary: "expectedBotIds updated",
        changes: [
            { path: "expectedBotIds", before: ["1", "2"], after: ["1", "2", "3", "4"] },
            { path: "welcome.text", after: `${"hello `world` ".repeat(15)}` },
        ],
    })
    const botList = alertsProjected.changes.find((c) => c.field === "expectedBotIds")
    assert.deepEqual(botList, { field: "expectedBotIds", before: "2", after: "4" })
    const prose = alertsProjected.changes.find((c) => c.field === "welcome.text")
    assert.ok(prose?.after && prose.after.length <= 105 && !prose.after.includes("`"))

    const cappedProjected = projectAuditForFluxer({
        kind: "setting",
        feature: "leveling",
        setting: "settings",
        summary: "Updated 12 fields",
        changes: Array.from({ length: 12 }, (_, i) => ({ path: `field${i}`, before: i, after: i + 1 })),
    })
    assert.equal(cappedProjected.changes.length, 8)
    assert.equal(cappedProjected.moreChanges, 4)
})

test("Single emission hook mirrors setting changes once, skips private kinds, and coalesces presets and backups", async () => {
    const { t, args, page } = await fixture()
    const { metadataState } = await import("../convex/metadataLogsStore.ts")
    // Route Bot Config (settings) so recordAudit mirrors into metadataLogRecords
    await t.run(async (ctx) => {
        const state = await metadataState(ctx, "10")
        await ctx.db.patch(state._id, {
            enabled: true,
            routes: state.routes.map((r) =>
                r.category === "settings" ? { ...r, enabled: true, channelId: "60", ownerId: "99" } : r,
            ),
        })
    })
    // 1. Direct dashboard save emits exactly 1 audit entry and 1 rich Bot Config record
    const saved = await t.action(api.dashboardConfiguration.queue, {
        ...args,
        family: "leveling",
        operation: { type: "settings", expectedRevision: 1, patch: { xpPerMessage: 25 } },
        expectedConfigRevision: 0,
        requestId: "00000000-0000-4000-8000-000000000101",
    })
    assert.equal(saved.applied, true)
    const afterOne = await t.run((ctx) => ctx.db.query("metadataLogRecords").collect())
    assert.equal(afterOne.length, 1)
    assert.equal(afterOne[0]!.event.source.kind, "audit-entry")
    assert.equal(afterOne[0]!.event.details?.feature, "leveling")
    assert.equal(afterOne[0]!.event.details?.source, "dashboard")
    assert.match(afterOne[0]!.presentation!.embed.title, /Bot Config/)
    assert.match(afterOne[0]!.presentation!.embed.description, /xpPerMessage/)

    // 2. Non-setting audit kinds NEVER mirror to Fluxer
    await t.run(async (ctx) => {
        await recordAudit(
            ctx,
            "10",
            { userId: "20", name: "Manager", source: "dashboard" },
            { kind: "private-data-viewed", feature: "private-data", setting: "Case 1", summary: "Member 77" },
        )
        await recordAudit(
            ctx,
            "10",
            { userId: "77", name: "Member", source: "chat" },
            { kind: "member-data-deleted", feature: "member-data", setting: "delete own data", summary: "Deleted 1" },
        )
        await recordAudit(
            ctx,
            "10",
            { userId: "99", name: "Owner", source: "dashboard" },
            { kind: "server-exported", feature: "export", setting: "Server export", summary: "Started export" },
        )
    })
    assert.equal((await t.run((ctx) => ctx.db.query("metadataLogRecords").collect())).length, 1)

    // 3. Owner case erasure records an audit entry with zero private text and mirrors once
    await t.run(async (ctx) => {
        await ctx.db.insert("moderationCases", {
            serverId: "10",
            caseNo: 1,
            sourceId: "manual:1",
            action: "warn",
            origin: "manual",
            targetId: "77",
            actorId: "99",
            reason: "Synthetic private reason must never leak",
            outcome: "succeeded",
            logOutcome: "none",
            notificationOutcome: "none",
            erased: false,
            voided: false,
            blocksPublic: false,
            correctionCount: 0,
            createdAt: now,
            expiresAt: Number.MAX_SAFE_INTEGER,
        })
    })
    await t.mutation(internal.moderation.manage, {
        request: {
            serverId: "10",
            messageId: "5001",
            createdAt: now,
            actor: {
                originServerId: "10",
                userId: "99",
                roleIds: [],
                isOwner: true,
                isAdministrator: false,
                nativePermissionAuthorized: true,
            },
            operation: { type: "erase", caseNo: 1 },
        },
    })
    const eraseEntry = (await page()).entries.find((e) => e.setting === "erase")
    assert.ok(eraseEntry)
    assert.equal(eraseEntry.summary, "Erased text of case #1")
    assert.ok(!JSON.stringify(eraseEntry).includes("Synthetic private reason"))
    const allLogs = await t.run((ctx) => ctx.db.query("metadataLogRecords").collect())
    assert.equal(allLogs.length, 2)
    assert.ok(!JSON.stringify(allLogs).includes("Synthetic private reason"))
})

test("The changes page goes on past more than a page of entries saved at one moment, with and without a filter", async () => {
    const { t, args } = await fixture()
    const at = start + 10_000
    await t.run(async (ctx) => {
        for (let i = 0; i < 140; i++)
            await ctx.db.insert("auditLogEntries", {
                serverId: "10",
                kind: "setting",
                source: "backup",
                actorId: "20",
                feature: "publishing",
                setting: `template draft ${i}`,
                summary: `Entry ${i}`,
                // 100 entries of one copy, and 40 older ones
                createdAt: i < 40 ? at - 40_000 + i * 1000 : at,
                expiresAt: at + AUDIT_RETENTION_MS,
            })
    })
    for (const filter of [{}, { feature: "publishing" }]) {
        const seen: string[] = []
        let cursor: string | null = null
        do {
            const page: { entries: { summary: string }[]; nextCursor: string | null } = await t.query(
                api.auditLog.timeline,
                { ...args, ...filter, cursor },
            )
            seen.push(...page.entries.map((entry) => entry.summary))
            cursor = page.nextCursor
        } while (cursor && seen.length < 400)
        assert.deepEqual(
            seen,
            Array.from({ length: 140 }, (_, i) => `Entry ${139 - i}`),
        )
    }
})

test("Unified timeline K-way merges audit entries and masked moderation cases newest-first with composite cursor, filters, and zero private text on wire", async () => {
    const { t, args } = await fixture()
    const base = start + 10_000
    await t.run(async (ctx) => {
        // Insert 15 setting/governance audit entries and 15 moderation cases with interleaved & tied timestamps
        for (let i = 1; i <= 15; i++) {
            const ts = base + i * 1000
            await ctx.db.insert("auditLogEntries", {
                serverId: "10",
                kind: i % 5 === 0 ? "private-data-viewed" : "setting",
                source: i % 3 === 0 ? "mcp" : i % 2 === 0 ? "chat" : "dashboard",
                actorId: "20",
                ...(i % 2 !== 0 ? { actorName: "Manager" } : {}),
                feature: i % 5 === 0 ? "private-data" : i % 4 === 0 ? "prefix" : "leveling",
                setting: i % 5 === 0 ? "Cases list" : "settings",
                summary: i % 5 === 0 ? "Newest cases" : `xpPerMessage: ${i} → ${i + 1}`,
                createdAt: ts,
                expiresAt: ts + AUDIT_RETENTION_MS,
            })
            await ctx.db.insert("moderationCases", {
                serverId: "10",
                caseNo: i,
                sourceId: `manual:${i}`,
                action: i % 2 === 0 ? "ban" : "warn",
                origin: i % 3 === 0 ? "automod" : "manual",
                targetId: `secret-target-${i}`,
                actorId: "99",
                reason: `Secret private reason #${i}`,
                ...(i % 3 === 0 ? { ruleName: `Secret automod rule #${i}` } : {}),
                outcome: "succeeded",
                logOutcome: "sent",
                notificationOutcome: "none",
                erased: i === 15,
                voided: i === 14,
                blocksPublic: false,
                correctionCount: 0,
                // Even i ties the audit entry's exact timestamp; odd i sits 500ms ahead
                createdAt: i % 2 === 0 ? ts : ts + 500,
                expiresAt: Number.MAX_SAFE_INTEGER,
            })
        }
    })

    // Walk full merged timeline across 2 pages (25 + 5 = 30 entries) with zero duplicates or skips
    const page1 = await t.query(api.auditLog.timeline, { ...args, cursor: null })
    assert.equal(page1.entries.length, 25)
    assert.ok(page1.nextCursor)
    const page2 = await t.query(api.auditLog.timeline, { ...args, cursor: page1.nextCursor })
    assert.equal(page2.entries.length, 5)
    assert.equal(page2.nextCursor, null)

    const all = [...page1.entries, ...page2.entries]
    assert.equal(all.length, 30)
    assert.equal(new Set(all.map((e) => e.id)).size, 30)
    for (let i = 1; i < all.length; i++) {
        assert.ok(all[i - 1]!.createdAt >= all[i]!.createdAt, "Timeline must stay newest-first")
    }

    // Strict zero-private-data wire check across all pages
    const serialized = JSON.stringify(all)
    assert.ok(!serialized.includes("secret-target-"))
    assert.ok(!serialized.includes("Secret private reason"))
    assert.ok(!serialized.includes("Secret automod rule"))

    const caseEntries = all.filter((e) => e.kind === "moderation-case")
    assert.equal(caseEntries.length, 15)
    for (const c of caseEntries) {
        assert.equal(c.masked, true)
        assert.equal("targetId" in c, false)
        assert.equal("reason" in c, false)
        assert.equal("ruleName" in c, false)
        assert.equal("incident" in c, false)
    }
    const erasedCase = caseEntries.find((c) => c.caseNo === 15)!
    const normalCase = caseEntries.find((c) => c.caseNo === 14)!
    assert.match(erasedCase.summary, /Erased by owner/)
    assert.match(normalCase.summary, /Private details hidden/)

    // Stream, source, and feature filters
    const modOnly = await t.query(api.auditLog.timeline, { ...args, cursor: null, stream: "moderation" })
    assert.equal(modOnly.entries.length, 15)
    assert.ok(modOnly.entries.every((e) => e.kind === "moderation-case"))

    const govOnly = await t.query(api.auditLog.timeline, { ...args, cursor: null, stream: "governance" })
    assert.equal(govOnly.entries.length, 3)
    assert.ok(govOnly.entries.every((e) => e.stream === "governance" && e.kind === "private-data-viewed"))

    const mcpOnly = await t.query(api.auditLog.timeline, { ...args, cursor: null, stream: "config", source: "mcp" })
    assert.ok(mcpOnly.entries.length > 0)
    assert.ok(mcpOnly.entries.every((e) => e.kind !== "moderation-case" && e.source === "mcp"))

    const prefixOnly = await t.query(api.auditLog.timeline, { ...args, cursor: null, feature: "prefix" })
    assert.ok(prefixOnly.entries.length > 0)
    assert.ok(prefixOnly.entries.every((e) => e.kind !== "moderation-case" && e.feature === "prefix"))
})

test("Legacy unredacted auditLogChanges and legacy private-data-viewed member IDs are redacted on read", async () => {
    const { t, args } = await fixture()
    const { legacyEntryId } = await t.run(async (ctx) => {
        const entryId = await ctx.db.insert("auditLogEntries", {
            serverId: "10",
            kind: "setting",
            source: "dashboard",
            actorId: "20",
            actorName: "Manager",
            feature: "moderation",
            setting: "rule-update spam",
            summary: "Updated rule",
            detail: true,
            createdAt: start + 100,
            expiresAt: start + AUDIT_RETENTION_MS,
        })
        await ctx.db.insert("auditLogChanges", {
            serverId: "10",
            entryId,
            changes: [
                {
                    path: "rules[spam].patterns",
                    before: ["legacy-secret-1"],
                    after: ["legacy-secret-1", "legacy-secret-2"],
                },
                { path: "rules[links].patterns[0]", after: "legacy-indexed-secret" },
                { path: "watchlist[55].reason", after: "Confidential legacy staff note" },
                { path: "webhookUrl", after: "https://api.fluxer.app/api/webhooks/123/secret_tok" },
            ],
            expiresAt: start + AUDIT_RETENTION_MS,
        })
        await ctx.db.insert("auditLogEntries", {
            serverId: "10",
            kind: "private-data-viewed",
            source: "dashboard",
            actorId: "20",
            actorName: "Manager",
            feature: "private-data",
            setting: "Case 7",
            summary: "Member 70",
            createdAt: start + 200,
            expiresAt: start + AUDIT_RETENTION_MS,
        })
        await ctx.db.insert("auditLogEntries", {
            serverId: "10",
            kind: "private-data-viewed",
            source: "dashboard",
            actorId: "20",
            actorName: "Manager",
            feature: "private-data",
            setting: "Member history",
            summary: "Member 70",
            createdAt: start + 300,
            expiresAt: start + AUDIT_RETENTION_MS,
        })
        return { legacyEntryId: entryId }
    })

    const detail = await t.query(api.auditLog.entry, { ...args, entryId: legacyEntryId })
    assert.ok(detail)
    const serializedDetail = JSON.stringify(detail)
    assert.ok(!serializedDetail.includes("legacy-secret-"))
    assert.ok(!serializedDetail.includes("legacy-indexed-secret"))
    assert.ok(!serializedDetail.includes("Confidential legacy staff note"))
    assert.ok(!serializedDetail.includes("secret_tok"))
    assert.deepEqual(
        detail.changes.find((c) => c.path === "rules[spam].patterns"),
        { path: "rules[spam].patterns", before: "1 pattern", after: "2 patterns (+1 / -0)" },
    )
    assert.deepEqual(
        detail.changes.find((c) => c.path === "rules[links].patterns"),
        { path: "rules[links].patterns", after: "Updated (+1 / -0)" },
    )
    assert.deepEqual(
        detail.changes.find((c) => c.path === "watchlist[55].reason"),
        { path: "watchlist[55].reason", after: "[Redacted: staff watchlist]" },
    )

    const timeline = await t.query(api.auditLog.timeline, { ...args, cursor: null })
    const serializedTimeline = JSON.stringify(timeline)
    assert.ok(!serializedTimeline.includes("Member 70"))
    assert.ok(!serializedTimeline.includes("70"))
    assert.deepEqual(
        timeline.entries
            .filter((e) => e.kind === "private-data-viewed")
            .map((e) => [e.kind === "moderation-case" ? "" : e.setting, e.summary]),
        [
            ["Member history", "Viewed member history"],
            ["Case 7", "Viewed case details"],
        ],
    )
})

test("The timeline starts at a chosen time and goes on from there with its own cursor", async () => {
    const { t, args } = await fixture()
    await t.run(async (ctx) => {
        for (let index = 1; index <= 60; index++) {
            const createdAt = start + index * 1000
            await ctx.db.insert("auditLogEntries", {
                serverId: args.serverId,
                kind: "setting",
                source: "chat",
                actorId: "20",
                feature: "prefix",
                setting: `entry-${index}`,
                summary: "Saved",
                createdAt,
                expiresAt: createdAt + AUDIT_RETENTION_MS,
            })
        }
    })
    const until = start + 41 * 1000,
        first = await t.query(api.auditLog.timeline, { ...args, until, cursor: null }),
        second = await t.query(api.auditLog.timeline, { ...args, until, cursor: first.nextCursor })
    assert.deepEqual(
        [...first.entries, ...second.entries].map((entry) => "setting" in entry && entry.setting),
        Array.from({ length: 40 }, (_, index) => `entry-${40 - index}`),
    )
    assert.equal(second.nextCursor, null)
})

test("Filtered timeline pagination scans multiple chunks and advances nextCursor past 64+ and 256+ non-matching rows", async () => {
    const { t, args } = await fixture()
    const base = start + 50_000
    await t.run(async (ctx) => {
        // 1 oldest governance row buried behind 270 newer setting rows (spanning > 4 x 64-row scan chunks)
        await ctx.db.insert("auditLogEntries", {
            serverId: "10",
            kind: "private-data-viewed",
            source: "dashboard",
            actorId: "20",
            feature: "private-data",
            setting: "Cases list",
            summary: "Newest cases",
            createdAt: base,
            expiresAt: base + AUDIT_RETENTION_MS,
        })
        // 1 second governance row buried behind 70 newer setting rows (found on chunk 2 of page 1)
        await ctx.db.insert("auditLogEntries", {
            serverId: "10",
            kind: "server-exported",
            source: "dashboard",
            actorId: "99",
            feature: "export",
            setting: "Server export",
            summary: "Exported server",
            createdAt: base + 200_000,
            expiresAt: base + 200_000 + AUDIT_RETENTION_MS,
        })
        for (let i = 1; i <= 270; i++) {
            const ts = base + i * 1000
            if (ts === base + 200_000) continue
            await ctx.db.insert("auditLogEntries", {
                serverId: "10",
                kind: "setting",
                source: "dashboard",
                actorId: "20",
                feature: "leveling",
                setting: "settings",
                summary: `change ${i}`,
                createdAt: ts,
                expiresAt: ts + AUDIT_RETENTION_MS,
            })
        }
        // Also 1 manual (chat) moderation case buried behind 70 automod (system) cases
        await ctx.db.insert("moderationCases", {
            serverId: "10",
            caseNo: 1,
            sourceId: "manual:1",
            action: "warn",
            origin: "manual",
            targetId: "55",
            actorId: "99",
            reason: "Old manual warn",
            outcome: "succeeded",
            logOutcome: "none",
            notificationOutcome: "none",
            erased: false,
            voided: false,
            blocksPublic: false,
            correctionCount: 0,
            createdAt: base,
            expiresAt: Number.MAX_SAFE_INTEGER,
        })
        for (let i = 2; i <= 71; i++) {
            await ctx.db.insert("moderationCases", {
                serverId: "10",
                caseNo: i,
                sourceId: `automod:${i}`,
                action: "warn",
                origin: "automod",
                targetId: "55",
                actorId: "99",
                reason: "Automod warn",
                outcome: "succeeded",
                logOutcome: "none",
                notificationOutcome: "none",
                erased: false,
                voided: false,
                blocksPublic: false,
                correctionCount: 0,
                createdAt: base + i * 1000,
                expiresAt: Number.MAX_SAFE_INTEGER,
            })
        }
    })

    // Walk filtered governance stream until exhausted; must reach BOTH the row at -70 and the oldest row at -270
    const foundGov: string[] = []
    let cursor: string | null = null
    for (let guard = 0; guard < 5; guard++) {
        const res: { entries: Array<{ kind: string }>; nextCursor: string | null } = await t.query(
            api.auditLog.timeline,
            { ...args, stream: "governance" as const, cursor },
        )
        foundGov.push(...res.entries.map((e) => e.kind))
        cursor = res.nextCursor
        if (cursor === null) break
    }
    assert.deepEqual(foundGov, ["server-exported", "private-data-viewed"])

    // Filtered moderation cases (source: "chat") reaches case #1 behind 70 automod cases
    const modChat = await t.query(api.auditLog.timeline, {
        ...args,
        stream: "moderation",
        source: "chat",
        cursor: null,
    })
    assert.equal(modChat.entries.length, 1)
    assert.equal(modChat.entries[0]!.kind, "moderation-case")
    assert.equal(modChat.entries[0]!.caseNo, 1)
})

test("Source-filtered merged timeline holds older entries behind an unscanned stream watermark so global order stays newest-first across pages", async () => {
    const { t, args } = await fixture()
    const base = start + 1_000_000
    await t.run(async (ctx) => {
        // 260 non-matching dashboard audit entries at base+1000..base+741 (more than 4 x 64 scan chunks)
        for (let i = 0; i < 260; i++) {
            const ts = base + 1000 - i
            await ctx.db.insert("auditLogEntries", {
                serverId: "10",
                kind: "setting",
                source: "dashboard",
                actorId: "20",
                feature: "leveling",
                setting: "settings",
                summary: `dash ${i}`,
                createdAt: ts,
                expiresAt: ts + AUDIT_RETENTION_MS,
            })
        }
        // 1 matching "chat" audit entry at base+700 (buried past chunk 4!)
        await ctx.db.insert("auditLogEntries", {
            serverId: "10",
            kind: "setting",
            source: "chat",
            actorId: "99",
            feature: "leveling",
            setting: "settings",
            summary: "chat audit at 700",
            createdAt: base + 700,
            expiresAt: base + 700 + AUDIT_RETENTION_MS,
        })
        // 1 newer manual ("chat") case at base+900 (strictly newer than chunk 4 watermark base+745)
        // and 3 older manual ("chat") cases at base+500..base+498 (older than base+700)
        const caseTimestamps = [
            [10, base + 900],
            [9, base + 500],
            [8, base + 499],
            [7, base + 498],
        ] as const
        for (const [caseNo, ts] of caseTimestamps) {
            await ctx.db.insert("moderationCases", {
                serverId: "10",
                caseNo,
                sourceId: `manual:${caseNo}`,
                action: "warn",
                origin: "manual",
                targetId: "55",
                actorId: "99",
                reason: `Chat case ${caseNo}`,
                outcome: "succeeded",
                logOutcome: "none",
                notificationOutcome: "none",
                erased: false,
                voided: false,
                blocksPublic: false,
                correctionCount: 0,
                createdAt: ts,
                expiresAt: Number.MAX_SAFE_INTEGER,
            })
        }
    })

    const collected: Array<{ kind: string; createdAt: number }> = []
    let cursor: string | null = null
    for (let page = 0; page < 5; page++) {
        const res: { entries: Array<{ kind: string; createdAt: number }>; nextCursor: string | null } = await t.query(
            api.auditLog.timeline,
            { ...args, stream: "all", source: "chat", cursor },
        )
        collected.push(...res.entries.map((e) => ({ kind: e.kind, createdAt: e.createdAt })))
        cursor = res.nextCursor
        if (cursor === null) break
    }
    assert.equal(cursor, null)
    assert.deepEqual(collected, [
        { kind: "moderation-case", createdAt: base + 900 },
        { kind: "setting", createdAt: base + 700 },
        { kind: "moderation-case", createdAt: base + 500 },
        { kind: "moderation-case", createdAt: base + 499 },
        { kind: "moderation-case", createdAt: base + 498 },
    ])
})
