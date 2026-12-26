import assert from "node:assert/strict"
import { ConvexError } from "convex/values"
import { Schema } from "effect"
import { BackupConfigObject, backupConfigIdentity, type BackupConfigFamily } from "@neonflux/contracts/backup"
import {
    SETTINGS_TEMPLATE_FORMAT,
    SETTINGS_TEMPLATE_VERSION,
    SettingsTemplateFile,
    TEMPLATE_OWNER_PLACEHOLDER,
    matchTemplateCatalog,
    type TemplateMapping,
} from "@neonflux/contracts/templates"
import { api } from "../convex/_generated/api.js"
import { backupWriteConfig } from "../convex/backupWrites.ts"
import { templateRoleSnapshots } from "../convex/templatesDomain.ts"
import { convexBackend, type Backend } from "./convex-backend.ts"
import { insertDocument } from "./schema-documents.ts"
import { fluxerDiscovery, fluxerGuild, fluxerOAuthMe, scopedTest } from "./test-env.ts"

const modules = {
    "../convex/dashboard.ts": () => import("../convex/dashboard.ts"),
    "../convex/dashboardCatalog.ts": () => import("../convex/dashboardCatalog.ts"),
    "../convex/templates.ts": () => import("../convex/templates.ts"),
    "../convex/installations.ts": () => import("../convex/installations.ts"),
    "../convex/auditLog.ts": () => import("../convex/auditLog.ts"),
    "../convex/configurationReload.ts": () => import("../convex/configurationReload.ts"),
    "../convex/botService.ts": () => import("../convex/botService.ts"),
    "../convex/moderationRetention.ts": () => import("../convex/moderationRetention.ts"),
    "../convex/metadataLogsWork.ts": () => import("../convex/metadataLogsWork.ts"),
    "../convex/levelingWork.ts": () => import("../convex/levelingWork.ts"),
    "../convex/schedulesDelivery.ts": () => import("../convex/schedulesDelivery.ts"),
    "../convex/milestonesDelivery.ts": () => import("../convex/milestonesDelivery.ts"),
    "../convex/_generated/api.js": () => import("../convex/_generated/api.js"),
    "../convex/_generated/server.js": () => import("../convex/_generated/server.js"),
}

const CLIENT_ID = "30"
const OWNER_ID = "100000000000000001"
const MANAGER_ID = "100000000000000002"
const SRC_USER_1 = "100000000000000011"
const SRC_USER_2 = "100000000000000012"
const SRC_MSG_1 = "100000000000000099"

const SRC_SERVER = "200000000000000001"
const DST_SERVER = "300000000000000001"

// Source guild roles
const SRC_ROLE_STAFF = "210000000000000001"
const SRC_ROLE_MEMBER = "210000000000000002"
const SRC_ROLE_COLOR = "210000000000000003"
const SRC_ROLE_PRIV = "210000000000000004"
const SRC_ROLE_UNUSED = "210000000000000099"

// Source guild channels
const SRC_CAT_COMMUNITY = "220000000000000001"
const SRC_CAT_TICKETS = "220000000000000002"
const SRC_CHAN_GENERAL = "220000000000000010"
const SRC_CHAN_LOGS = "220000000000000011"
const SRC_CHAN_VOICE = "220000000000000012"
const SRC_CHAN_FORUM = "220000000000000013"
const SRC_CHAN_UNUSED = "220000000000000099"
const SRC_CHAN_DELETED = "220000000000000088"

// Target guild roles
const DST_ROLE_STAFF = "310000000000000001"
const DST_ROLE_MEMBER = "310000000000000002"
const DST_ROLE_COLOR = "310000000000000003"
const DST_ROLE_PRIV = "310000000000000004"
const DST_ROLE_ADMIN = "310000000000000005"
const DST_ROLE_MANAGE_ROLES = "310000000000000006"
const DST_ROLE_MANAGED = "310000000000000007"

// Target guild channels
const DST_CAT_COMMUNITY = "320000000000000001"
const DST_CAT_TICKETS = "320000000000000002"
const DST_CHAN_GENERAL = "320000000000000010"
const DST_CHAN_LOGS = "320000000000000011"
const DST_CHAN_VOICE = "320000000000000012"
const DST_CHAN_FORUM = "320000000000000013"

// Basic safe member permissions (ViewChannel | SendMessages | ReadMessageHistory)
const SAFE_PERMS = String((1n << 10n) | (1n << 11n) | (1n << 16n))
const ADMIN_PERMS = String(1n << 3n)
const MANAGE_ROLES_PERMS = String(1n << 28n)

interface SyntheticGuild {
    id: string
    name: string
    owner_id: string
    channels: Array<{ id: string; guild_id: string; name: string; type: number; parent_id?: string | null }>
    roles: Array<{
        id: string
        name: string
        position: number
        permissions?: string | number
        managed?: boolean
        hoist?: boolean
        hoist_position?: number | null
    }>
}

function defaultSourceGuild(): SyntheticGuild {
    return {
        id: SRC_SERVER,
        name: "Source Community",
        owner_id: OWNER_ID,
        channels: [
            { id: SRC_CAT_COMMUNITY, guild_id: SRC_SERVER, name: "Community", type: 4 },
            { id: SRC_CAT_TICKETS, guild_id: SRC_SERVER, name: "Tickets", type: 4 },
            { id: SRC_CHAN_GENERAL, guild_id: SRC_SERVER, name: "general", type: 0, parent_id: SRC_CAT_COMMUNITY },
            { id: SRC_CHAN_LOGS, guild_id: SRC_SERVER, name: "mod-logs", type: 0, parent_id: SRC_CAT_COMMUNITY },
            { id: SRC_CHAN_VOICE, guild_id: SRC_SERVER, name: "Create Room", type: 2, parent_id: SRC_CAT_COMMUNITY },
            { id: SRC_CHAN_FORUM, guild_id: SRC_SERVER, name: "help-forum", type: 15, parent_id: SRC_CAT_COMMUNITY },
            { id: SRC_CHAN_UNUSED, guild_id: SRC_SERVER, name: "unused-channel", type: 0 },
        ],
        roles: [
            { id: SRC_SERVER, name: "@everyone", position: 0, permissions: SAFE_PERMS, managed: false },
            { id: SRC_ROLE_STAFF, name: "Moderator", position: 4, permissions: SAFE_PERMS, managed: false },
            { id: SRC_ROLE_MEMBER, name: "Member", position: 3, permissions: SAFE_PERMS, managed: false },
            { id: SRC_ROLE_COLOR, name: "Crimson", position: 2, permissions: SAFE_PERMS, managed: false },
            { id: SRC_ROLE_PRIV, name: "Auditor", position: 1, permissions: SAFE_PERMS, managed: false },
            { id: SRC_ROLE_UNUSED, name: "Unused Role", position: 1, permissions: SAFE_PERMS, managed: false },
        ],
    }
}

function defaultTargetGuild(): SyntheticGuild {
    return {
        id: DST_SERVER,
        name: "Target Community",
        owner_id: OWNER_ID,
        channels: [
            { id: DST_CAT_COMMUNITY, guild_id: DST_SERVER, name: "Community", type: 4 },
            { id: DST_CAT_TICKETS, guild_id: DST_SERVER, name: "Tickets", type: 4 },
            { id: DST_CHAN_GENERAL, guild_id: DST_SERVER, name: "general", type: 0, parent_id: DST_CAT_COMMUNITY },
            { id: DST_CHAN_LOGS, guild_id: DST_SERVER, name: "mod-logs", type: 0, parent_id: DST_CAT_COMMUNITY },
            { id: DST_CHAN_VOICE, guild_id: DST_SERVER, name: "Create Room", type: 2, parent_id: DST_CAT_COMMUNITY },
            { id: DST_CHAN_FORUM, guild_id: DST_SERVER, name: "help-forum", type: 15, parent_id: DST_CAT_COMMUNITY },
        ],
        roles: [
            { id: DST_SERVER, name: "@everyone", position: 0, permissions: SAFE_PERMS, managed: false },
            { id: DST_ROLE_STAFF, name: "Moderator", position: 6, permissions: SAFE_PERMS, managed: false },
            { id: DST_ROLE_MEMBER, name: "Member", position: 5, permissions: SAFE_PERMS, managed: false },
            { id: DST_ROLE_COLOR, name: "Crimson", position: 4, permissions: SAFE_PERMS, managed: false },
            { id: DST_ROLE_PRIV, name: "Auditor", position: 3, permissions: SAFE_PERMS, managed: false },
            { id: DST_ROLE_ADMIN, name: "Server Admin", position: 7, permissions: ADMIN_PERMS, managed: false },
            {
                id: DST_ROLE_MANAGE_ROLES,
                name: "Role Admin",
                position: 6,
                permissions: MANAGE_ROLES_PERMS,
                managed: false,
            },
            { id: DST_ROLE_MANAGED, name: "Bot Integration", position: 2, permissions: SAFE_PERMS, managed: true },
        ],
    }
}

let guilds: Record<string, SyntheticGuild> = {}
const tokenUsers: Record<string, { id: string; username: string; permissions: string }> = {
    "synthetic-owner-token": { id: OWNER_ID, username: "ServerOwner", permissions: "8" },
    "synthetic-manager-token": { id: MANAGER_ID, username: "ServerManager", permissions: "32" },
}

const providerFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    if (url === "https://fluxer.com/.well-known/fluxer") return Response.json(fluxerDiscovery())
    const auth = new Headers(init?.headers).get("Authorization") ?? ""
    const token = auth.replace(/^Bearer\s+/, "")
    const user = tokenUsers[token]
    if (!user) return new Response("Unauthorized", { status: 401 })
    if (url.endsWith("/v1/oauth2/@me"))
        return Response.json(fluxerOAuthMe({ clientId: CLIENT_ID, user: { id: user.id, username: user.username } }))
    if (url.endsWith("/v1/users/@me/guilds?limit=100"))
        return Response.json(
            Object.values(guilds).map((guild) =>
                fluxerGuild({
                    id: guild.id,
                    name: guild.name,
                    icon: null,
                    owner_id: guild.owner_id,
                    permissions: user.permissions,
                }),
            ),
        )
    const match = url.match(/\/v1\/guilds\/(\d+)$/)
    if (match && guilds[match[1]!]) return Response.json(guilds[match[1]!])
    return new Response("Not found", { status: 404 })
}

const test = scopedTest({
    clearEnv: [
        "NEONFLUX_SERVER_ID",
        "NEONFLUX_SERVER_MODE",
        "NEONFLUX_BOT_API_SECRET",
        "FLUXER_CLIENT_ID",
        "NEONFLUX_SESSION_ENCRYPTION_KEY",
    ],
    env: {
        NEONFLUX_SERVER_MODE: "multi",
        FLUXER_CLIENT_ID: CLIENT_ID,
        NEONFLUX_BOT_API_SECRET: "synthetic-templates-test-secret-00000000",
    },
    setup: (t) => {
        guilds = {
            [SRC_SERVER]: defaultSourceGuild(),
            [DST_SERVER]: defaultTargetGuild(),
        }
        t.mock.timers.enable({ apis: ["setTimeout"] })
        t.mock.method(globalThis, "fetch", providerFetch)
    },
})

function makeItem<K extends BackupConfigFamily>(
    family: K,
    value: Extract<BackupConfigObject, { family: K }>["value"],
): Extract<BackupConfigObject, { family: K }> {
    const draft = { family, sourceId: "", value } as Extract<BackupConfigObject, { family: K }>
    const item = { ...draft, sourceId: backupConfigIdentity(draft) } as Extract<BackupConfigObject, { family: K }>
    return Schema.decodeUnknownSync(BackupConfigObject)(item) as Extract<BackupConfigObject, { family: K }>
}

async function setupServers(t: Backend) {
    await t.run(async (ctx) => {
        const now = Date.now()
        await ctx.db.insert("serverInstallations", { serverId: SRC_SERVER, status: "active", joinedAt: now })
        await ctx.db.insert("serverInstallations", { serverId: DST_SERVER, status: "active", joinedAt: now })
    })
}

async function seedConfigItems(t: Backend, serverId: string, guild: SyntheticGuild, items: BackupConfigObject[]) {
    const roleSnapshots = templateRoleSnapshots(
        serverId,
        guild.roles.map((r) => ({
            id: r.id,
            name: r.name,
            position: r.position,
            permissions: String(r.permissions ?? "0"),
            managed: r.managed === true,
        })),
    )
    const now = Date.now()
    await t.run(async (ctx) => {
        for (const [index, item] of items.entries()) {
            await backupWriteConfig(
                {
                    ctx,
                    serverId,
                    ownerId: OWNER_ID,
                    key: `seed:${serverId}:${index}`,
                    roles: roleSnapshots,
                    now,
                },
                item,
            )
        }
    })
}

function assertConvexError(error: unknown, expectedStatus: number, messageFragment?: string): true {
    assert.ok(error instanceof ConvexError, `Expected ConvexError, got: ${String(error)}`)
    const data = error.data as { status?: number; error?: string }
    assert.equal(data.status, expectedStatus, `Expected status ${expectedStatus}, got ${JSON.stringify(data)}`)
    if (messageFragment)
        assert.ok(
            typeof data.error === "string" && data.error.includes(messageFragment),
            `Expected error "${data.error}" to contain "${messageFragment}"`,
        )
    return true
}

test("exportTemplate strips personal user IDs and exports only referenced roles and channels", async () => {
    const t = convexBackend(modules)
    await setupServers(t)

    await seedConfigItems(t, SRC_SERVER, guilds[SRC_SERVER]!, [
        makeItem("roles", {
            panelsEnabled: true,
            verificationEnabled: false,
            autoroleEnabled: true,
            humansOnly: true,
            autoroleIds: [SRC_ROLE_MEMBER],
            reservations: [{ userId: SRC_USER_1, roleIds: [SRC_ROLE_COLOR] }],
        }),
        makeItem("cleanupPolicy", {
            channelId: SRC_CHAN_GENERAL,
            enabled: true,
            ageMs: 86400000,
            ownerId: SRC_USER_1,
            excludedAuthorIds: [SRC_USER_2],
            excludedMessageIds: [SRC_MSG_1],
        }),
        makeItem("metadata", {
            enabled: true,
            routes: [
                { category: "settings", enabled: true, channelId: SRC_CHAN_LOGS, ownerId: SRC_USER_1 },
                { category: "moderation", enabled: false },
                { category: "security", enabled: false },
                { category: "operations", enabled: false },
                { category: "messages", enabled: false },
                { category: "membership", enabled: false },
                { category: "resources", enabled: false },
                { category: "voice", enabled: false },
            ],
            eventRoutes: [{ eventType: "mod-case", enabled: true, channelId: SRC_CHAN_LOGS, ownerId: SRC_USER_2 }],
            allChannels: false,
            webhookPosts: false,
            messageChannelIds: [SRC_CHAN_GENERAL],
            excludedChannelIds: [],
        }),
        makeItem("access", {
            feature: "rolepicker",
            allowRoleIds: [SRC_ROLE_MEMBER],
            blockRoleIds: [],
            allowUserIds: [SRC_USER_1],
            blockUserIds: [SRC_USER_2],
        }),
        makeItem("alerts", {
            invites: true,
            bots: true,
            webhooks: false,
            privileges: true,
            impersonation: false,
            kickBots: false,
            deleteWebhooks: false,
            removePermissions: false,
            expectedBotIds: [SRC_USER_1],
            expectedWebhookIds: [SRC_USER_2],
        }),
        makeItem("antinuke", {
            enabled: true,
            mode: "dry-run",
            limits: {
                bans: { count: 10, seconds: 30 },
                kicks: { count: 10, seconds: 30 },
                channels: { count: 5, seconds: 30 },
                roles: { count: 5, seconds: 30 },
            },
            response: "strip",
            lockdown: false,
            trustedIds: [SRC_USER_1],
        }),
        // Reference a deleted channel to confirm export falls back cleanly without crashing
        makeItem("sticky", {
            channelId: SRC_CHAN_DELETED,
            content: "Pin notice",
            intervalSeconds: 60,
        }),
    ])

    const ownerSession = await t.action(api.dashboard.admit, { accessToken: "synthetic-owner-token" })
    const exported = await t.action(api.templates.exportTemplate, {
        sessionToken: ownerSession.sessionToken,
        serverId: SRC_SERVER,
    })

    // Valid template contract
    Schema.decodeUnknownSync(SettingsTemplateFile)(exported)
    assert.equal(exported.format, SETTINGS_TEMPLATE_FORMAT)
    assert.equal(exported.version, SETTINGS_TEMPLATE_VERSION)
    assert.equal(exported.sourceServerId, SRC_SERVER)
    assert.equal(exported.sourceServerName, "Source Community")

    // Zero personal IDs or message IDs anywhere in exported items
    const itemsJson = JSON.stringify(exported.items)
    assert.ok(!itemsJson.includes(SRC_USER_1), "Exported items leaked SRC_USER_1")
    assert.ok(!itemsJson.includes(SRC_USER_2), "Exported items leaked SRC_USER_2")
    assert.ok(!itemsJson.includes(SRC_MSG_1), "Exported items leaked SRC_MSG_1")

    // Stripped notices recorded
    assert.ok(exported.stripped.includes("roles.reservations"))
    assert.ok(exported.stripped.includes(`cleanupPolicy(${SRC_CHAN_GENERAL}).ownerId`))
    assert.ok(exported.stripped.includes(`cleanupPolicy(${SRC_CHAN_GENERAL}).excludedAuthorIds`))
    assert.ok(exported.stripped.includes(`cleanupPolicy(${SRC_CHAN_GENERAL}).excludedMessageIds`))
    assert.ok(exported.stripped.includes("metadata.routeOwners"))
    assert.ok(exported.stripped.includes("access(rolepicker).allowUserIds"))
    assert.ok(exported.stripped.includes("access(rolepicker).blockUserIds"))
    assert.ok(exported.stripped.includes("alerts.expectedBotIds"))
    assert.ok(exported.stripped.includes("alerts.expectedWebhookIds"))
    assert.ok(exported.stripped.includes("antinuke.trustedIds"))

    // Placeholder ownerId used in portable file
    const cleanupItem = exported.items.find((i) => i.family === "cleanupPolicy")
    assert.ok(cleanupItem && cleanupItem.family === "cleanupPolicy")
    assert.equal(cleanupItem.value.ownerId, TEMPLATE_OWNER_PLACEHOLDER)

    // Only referenced roles and channels exported (not SRC_ROLE_UNUSED, SRC_ROLE_COLOR from stripped reservations, or SRC_CHAN_UNUSED)
    const exportedRoleIds = exported.roles.map((r) => r.id)
    assert.deepEqual(exportedRoleIds, [SRC_ROLE_MEMBER])
    assert.ok(!exportedRoleIds.includes(SRC_ROLE_UNUSED))
    assert.ok(!exportedRoleIds.includes(SRC_ROLE_COLOR))

    const exportedChannelIds = exported.channels.map((c) => c.id)
    assert.ok(exportedChannelIds.includes(SRC_CHAN_GENERAL))
    assert.ok(exportedChannelIds.includes(SRC_CHAN_LOGS))
    assert.ok(exportedChannelIds.includes(SRC_CHAN_DELETED))
    assert.ok(!exportedChannelIds.includes(SRC_CHAN_UNUSED))

    // Parent category name resolved for live channels, fallback name for deleted channels
    const generalRef = exported.channels.find((c) => c.id === SRC_CHAN_GENERAL)
    assert.equal(generalRef?.parentId, SRC_CAT_COMMUNITY)
    assert.equal(generalRef?.parentName, "Community")
    const deletedRef = exported.channels.find((c) => c.id === SRC_CHAN_DELETED)
    assert.equal(deletedRef?.name, `Unknown channel ${SRC_CHAN_DELETED}`)

    // Export audit entry recorded
    const audits = await t.run((ctx) =>
        ctx.db
            .query("auditLogEntries")
            .withIndex("by_server", (q) => q.eq("serverId", SRC_SERVER))
            .collect(),
    )
    const exportAudit = audits.find((entry) => entry.setting === "settings template export")
    assert.ok(exportAudit)
    assert.equal(exportAudit.kind, "server-exported")
    assert.equal(exportAudit.feature, "export")
    assert.equal(exportAudit.summary, `Exported settings template (${exported.items.length} items)`)
})

test("cross-server preview computes dispositions, field diffs, warnings and owner canApply accurately", async () => {
    const t = convexBackend(modules)
    await setupServers(t)

    // Pre-seed target server with analytics (matches template -> unchanged) and general (differs -> update)
    await seedConfigItems(t, DST_SERVER, guilds[DST_SERVER]!, [
        makeItem("analytics", { enabled: false }),
        makeItem("general", { prefix: "$", replyStyle: "embed" }),
    ])

    const template: SettingsTemplateFile = {
        format: SETTINGS_TEMPLATE_FORMAT,
        version: SETTINGS_TEMPLATE_VERSION,
        exportedAt: Date.now(),
        sourceServerId: SRC_SERVER,
        sourceServerName: "Source Community",
        roles: [
            { id: SRC_ROLE_STAFF, name: "Moderator", isEveryone: false },
            { id: SRC_ROLE_PRIV, name: "Auditor", isEveryone: false },
        ],
        channels: [
            { id: SRC_CHAN_LOGS, name: "mod-logs", type: 0, parentId: SRC_CAT_COMMUNITY, parentName: "Community" },
            { id: SRC_CHAN_GENERAL, name: "general", type: 0, parentId: SRC_CAT_COMMUNITY, parentName: "Community" },
        ],
        items: [
            makeItem("analytics", { enabled: false }), // unchanged
            makeItem("general", { prefix: "?", replyStyle: "text" }), // update
            makeItem("moderation", {
                manualModerationEnabled: true,
                logChannelId: SRC_CHAN_LOGS,
                automodEnabled: false,
                automodMode: "dry-run",
                automodBotMessagesEnabled: false,
                securityEnabled: false,
                securityMode: "dry-run",
                joinEnabled: false,
                joinThreshold: 10,
                joinWindowSeconds: 30,
                joinDefcon2: false,
                honeypotEnabled: false,
                honeypotChannelIds: [],
                watchlistEnabled: false,
                appealsEnabled: false,
                staffRoleIds: {
                    moderation: [SRC_ROLE_STAFF],
                    cases: [],
                    automod: [],
                    security: [],
                    appeals: [],
                },
                privateDataRoleId: SRC_ROLE_PRIV,
            }), // create + staff & privateDataRole warnings
            makeItem("antinuke", {
                enabled: true,
                mode: "enforce",
                limits: {
                    bans: { count: 10, seconds: 30 },
                    kicks: { count: 10, seconds: 30 },
                    channels: { count: 5, seconds: 30 },
                    roles: { count: 5, seconds: 30 },
                },
                response: "strip",
                lockdown: false,
                trustedIds: [],
            }), // create + enforce warning
            makeItem("alerts", {
                invites: true,
                bots: true,
                webhooks: false,
                privileges: false,
                impersonation: false,
                kickBots: true,
                deleteWebhooks: false,
                removePermissions: false,
                expectedBotIds: [],
                expectedWebhookIds: [],
            }), // create + automated action warning
            makeItem("sticky", {
                channelId: SRC_CHAN_GENERAL,
                content: "Welcome",
                intervalSeconds: 60,
            }), // blocked (SRC_CHAN_GENERAL intentionally omitted from mapping)
            makeItem("responses", { customEnabled: true, autoEnabled: false }), // skipped via families filter
        ],
        stripped: [],
    }

    const mapping: TemplateMapping = {
        roles: {
            [SRC_ROLE_STAFF]: DST_ROLE_STAFF,
            [SRC_ROLE_PRIV]: DST_ROLE_PRIV,
        },
        channels: {
            [SRC_CHAN_LOGS]: DST_CHAN_LOGS,
        },
        families: ["analytics", "general", "moderation", "antinuke", "alerts", "sticky"],
    }

    const ownerSession = await t.action(api.dashboard.admit, { accessToken: "synthetic-owner-token" })
    const ownerPreview = await t.action(api.templates.preview, {
        sessionToken: ownerSession.sessionToken,
        serverId: DST_SERVER,
        template,
        mapping,
    })

    assert.equal(ownerPreview.canApply, true)
    assert.equal(ownerPreview.sourceServerId, SRC_SERVER)
    assert.equal(ownerPreview.targetServerId, DST_SERVER)
    assert.ok(ownerPreview.previewToken.length === 64)
    assert.deepEqual(ownerPreview.summary, {
        create: 3,
        update: 1,
        unchanged: 1,
        blocked: 1,
        skipped: 1,
    })

    const byFamily = (family: BackupConfigFamily) => ownerPreview.items.find((item) => item.family === family)!
    assert.equal(byFamily("analytics").disposition, "unchanged")
    assert.equal(byFamily("general").disposition, "update")
    assert.ok(byFamily("general").changes?.some((c) => c.path === "prefix" && c.before === "$" && c.after === "?"))
    assert.ok(
        byFamily("general").changes?.some((c) => c.path === "replyStyle" && c.before === "embed" && c.after === "text"),
    )
    assert.equal(byFamily("moderation").disposition, "create")
    assert.ok(byFamily("moderation").warning?.includes("private cases"))
    assert.ok(byFamily("moderation").warning?.includes("staff roles"))
    assert.equal(byFamily("antinuke").disposition, "create")
    assert.ok(byFamily("antinuke").warning?.includes("enforce"))
    assert.equal(byFamily("alerts").disposition, "create")
    assert.ok(byFamily("alerts").warning?.includes("Kick unknown bots"))
    assert.equal(byFamily("sticky").disposition, "blocked")
    assert.ok(byFamily("sticky").reason?.includes("#general"))
    assert.equal(byFamily("responses").disposition, "skipped")
    assert.equal(byFamily("responses").reason, "Skipped because this section was not selected")
    assert.ok(ownerPreview.warnings.length >= 3)

    // Non-owner manager sees identical plan with canApply === false
    const managerSession = await t.action(api.dashboard.admit, { accessToken: "synthetic-manager-token" })
    const managerPreview = await t.action(api.templates.preview, {
        sessionToken: managerSession.sessionToken,
        serverId: DST_SERVER,
        template,
        mapping,
    })
    assert.equal(managerPreview.canApply, false)
    assert.deepEqual(managerPreview.summary, ownerPreview.summary)
})

test("non-owner manager calling apply is rejected with 403", async () => {
    const t = convexBackend(modules)
    await setupServers(t)

    const template: SettingsTemplateFile = {
        format: SETTINGS_TEMPLATE_FORMAT,
        version: SETTINGS_TEMPLATE_VERSION,
        exportedAt: Date.now(),
        sourceServerId: SRC_SERVER,
        roles: [],
        channels: [],
        items: [makeItem("general", { prefix: "?", replyStyle: "text" })],
        stripped: [],
    }
    const mapping: TemplateMapping = { roles: {}, channels: {} }

    const managerSession = await t.action(api.dashboard.admit, { accessToken: "synthetic-manager-token" })
    const preview = await t.action(api.templates.preview, {
        sessionToken: managerSession.sessionToken,
        serverId: DST_SERVER,
        template,
        mapping,
    })
    assert.equal(preview.canApply, false)

    await assert.rejects(
        t.action(api.templates.apply, {
            sessionToken: managerSession.sessionToken,
            serverId: DST_SERVER,
            template,
            mapping,
            previewToken: preview.previewToken,
        }),
        (error: unknown) => assertConvexError(error, 403, "Only the server owner can apply a settings template"),
    )

    // Nothing written to target server
    const generalRows = await t.run((ctx) =>
        ctx.db
            .query("generalSettings")
            .withIndex("by_server", (q) => q.eq("serverId", DST_SERVER))
            .collect(),
    )
    assert.equal(generalRows.length, 0)
})

test("unsafe, managed or staff roles mapped onto autorole or role panel are blocked in both preview and apply", async () => {
    const t = convexBackend(modules)
    await setupServers(t)

    const template: SettingsTemplateFile = {
        format: SETTINGS_TEMPLATE_FORMAT,
        version: SETTINGS_TEMPLATE_VERSION,
        exportedAt: Date.now(),
        sourceServerId: SRC_SERVER,
        roles: [
            { id: SRC_ROLE_STAFF, name: "Moderator", isEveryone: false },
            { id: SRC_ROLE_MEMBER, name: "Member", isEveryone: false },
            { id: SRC_ROLE_COLOR, name: "Crimson", isEveryone: false },
            { id: SRC_ROLE_PRIV, name: "Auditor", isEveryone: false },
        ],
        channels: [],
        items: [
            makeItem("moderation", {
                manualModerationEnabled: true,
                logChannelId: null,
                automodEnabled: false,
                automodMode: "dry-run",
                automodBotMessagesEnabled: false,
                securityEnabled: false,
                securityMode: "dry-run",
                joinEnabled: false,
                joinThreshold: 10,
                joinWindowSeconds: 30,
                joinDefcon2: false,
                honeypotEnabled: false,
                honeypotChannelIds: [],
                watchlistEnabled: false,
                appealsEnabled: false,
                staffRoleIds: {
                    moderation: [SRC_ROLE_STAFF],
                    cases: [],
                    automod: [],
                    security: [],
                    appeals: [],
                },
            }),
            // Autorole tries to assign an Administrator role + a staff role written earlier in this template
            makeItem("roles", {
                panelsEnabled: true,
                verificationEnabled: false,
                autoroleEnabled: true,
                humansOnly: true,
                autoroleIds: [SRC_ROLE_MEMBER],
            }),
            // Role panel tries to assign a ManageRoles role
            makeItem("panel", {
                name: "colors",
                kind: "reaction",
                enabled: true,
                exclusive: false,
                mappings: [
                    {
                        emoji: "🔴",
                        roleId: SRC_ROLE_COLOR,
                        prerequisiteRoleIds: [],
                        exclusionRoleIds: [],
                    },
                ],
            }),
            // Role picker tries to assign a role that moderation just made a staff role
            makeItem("rolepicker", {
                enabled: true,
                menus: [{ name: "staffmenu", mode: "single", roleIds: [SRC_ROLE_STAFF] }],
            }),
            // Onboarding tries to assign a managed integration role
            makeItem("onboarding", {
                enabled: true,
                delivery: "welcome",
                steps: [{ type: "rules" }],
                completionRoleId: SRC_ROLE_PRIV,
            }),
        ],
        stripped: [],
    }

    const unsafeMapping: TemplateMapping = {
        roles: {
            [SRC_ROLE_STAFF]: DST_ROLE_STAFF,
            [SRC_ROLE_MEMBER]: DST_ROLE_ADMIN, // Administrator bit
            [SRC_ROLE_COLOR]: DST_ROLE_MANAGE_ROLES, // ManageRoles bit
            [SRC_ROLE_PRIV]: DST_ROLE_MANAGED, // Managed integration role
        },
        channels: {},
    }

    const ownerSession = await t.action(api.dashboard.admit, { accessToken: "synthetic-owner-token" })
    const preview = await t.action(api.templates.preview, {
        sessionToken: ownerSession.sessionToken,
        serverId: DST_SERVER,
        template,
        mapping: unsafeMapping,
    })

    const itemOf = (family: BackupConfigFamily) => preview.items.find((i) => i.family === family)!
    assert.equal(itemOf("moderation").disposition, "create")
    assert.equal(itemOf("roles").disposition, "blocked")
    assert.equal(itemOf("panel").disposition, "blocked")
    assert.equal(itemOf("rolepicker").disposition, "blocked")
    assert.equal(itemOf("onboarding").disposition, "blocked")
    assert.equal(preview.summary.blocked, 4)

    // Applying still blocks all 4 unsafe role items and writes none of them
    const applied = await t.action(api.templates.apply, {
        sessionToken: ownerSession.sessionToken,
        serverId: DST_SERVER,
        template,
        mapping: unsafeMapping,
        previewToken: preview.previewToken,
    })
    assert.equal(applied.blocked, 4)
    assert.equal(applied.created, 1)
    assert.equal(applied.items.find((i) => i.family === "roles")?.status, "blocked")
    assert.equal(applied.items.find((i) => i.family === "panel")?.status, "blocked")
    assert.equal(applied.items.find((i) => i.family === "rolepicker")?.status, "blocked")
    assert.equal(applied.items.find((i) => i.family === "onboarding")?.status, "blocked")

    const [roleSettings, rolePanels, rolePickers, onboardings] = await t.run(async (ctx) =>
        Promise.all([
            ctx.db
                .query("roleSettings")
                .withIndex("by_server", (q) => q.eq("serverId", DST_SERVER))
                .collect(),
            ctx.db
                .query("rolePanels")
                .withIndex("by_server_name", (q) => q.eq("serverId", DST_SERVER))
                .collect(),
            ctx.db
                .query("rolePickerSettings")
                .withIndex("by_server", (q) => q.eq("serverId", DST_SERVER))
                .collect(),
            ctx.db
                .query("onboardingSettings")
                .withIndex("by_server", (q) => q.eq("serverId", DST_SERVER))
                .collect(),
        ]),
    )
    assert.equal(roleSettings.length, 0)
    assert.equal(rolePanels.length, 0)
    assert.equal(rolePickers.length, 0)
    assert.equal(onboardings.length, 0)

    // Live role permission escalation between preview and apply invalidates previewToken with 409
    const safeTemplate: SettingsTemplateFile = {
        format: SETTINGS_TEMPLATE_FORMAT,
        version: SETTINGS_TEMPLATE_VERSION,
        exportedAt: Date.now(),
        sourceServerId: SRC_SERVER,
        roles: [{ id: SRC_ROLE_MEMBER, name: "Member", isEveryone: false }],
        channels: [],
        items: [
            makeItem("roles", {
                panelsEnabled: false,
                verificationEnabled: false,
                autoroleEnabled: true,
                humansOnly: true,
                autoroleIds: [SRC_ROLE_MEMBER],
            }),
        ],
        stripped: [],
    }
    const safeMapping: TemplateMapping = {
        roles: { [SRC_ROLE_MEMBER]: DST_ROLE_MEMBER },
        channels: {},
    }
    const safePreview = await t.action(api.templates.preview, {
        sessionToken: ownerSession.sessionToken,
        serverId: DST_SERVER,
        template: safeTemplate,
        mapping: safeMapping,
    })
    assert.equal(safePreview.summary.create, 1)

    // Escalate DST_ROLE_MEMBER to Administrator in Fluxer before apply runs
    const memberRole = guilds[DST_SERVER]!.roles.find((r) => r.id === DST_ROLE_MEMBER)!
    memberRole.permissions = ADMIN_PERMS

    await assert.rejects(
        t.action(api.templates.apply, {
            sessionToken: ownerSession.sessionToken,
            serverId: DST_SERVER,
            template: safeTemplate,
            mapping: safeMapping,
            previewToken: safePreview.previewToken,
        }),
        (error: unknown) => assertConvexError(error, 409, "Server settings or roles changed since preview"),
    )
})

test("stale previewToken after target server mutation is rejected with 409", async () => {
    const t = convexBackend(modules)
    await setupServers(t)

    const template: SettingsTemplateFile = {
        format: SETTINGS_TEMPLATE_FORMAT,
        version: SETTINGS_TEMPLATE_VERSION,
        exportedAt: Date.now(),
        sourceServerId: SRC_SERVER,
        roles: [],
        channels: [],
        items: [makeItem("general", { prefix: "?", replyStyle: "text" })],
        stripped: [],
    }
    const mapping: TemplateMapping = { roles: {}, channels: {} }

    const ownerSession = await t.action(api.dashboard.admit, { accessToken: "synthetic-owner-token" })
    const preview = await t.action(api.templates.preview, {
        sessionToken: ownerSession.sessionToken,
        serverId: DST_SERVER,
        template,
        mapping,
    })
    assert.equal(preview.summary.create, 1)

    // Mutate target server settings between preview and apply
    await seedConfigItems(t, DST_SERVER, guilds[DST_SERVER]!, [
        makeItem("general", { prefix: "$", replyStyle: "embed" }),
    ])

    await assert.rejects(
        t.action(api.templates.apply, {
            sessionToken: ownerSession.sessionToken,
            serverId: DST_SERVER,
            template,
            mapping,
            previewToken: preview.previewToken,
        }),
        (error: unknown) => assertConvexError(error, 409, "Server settings or roles changed since preview"),
    )

    // Original target mutation stayed intact
    const current = await t.run((ctx) =>
        ctx.db
            .query("generalSettings")
            .withIndex("by_server", (q) => q.eq("serverId", DST_SERVER))
            .unique(),
    )
    assert.equal(current?.prefix, "$")
})

test("end-to-end cross-server export, remap, preview, apply, reloads, audit logs and idempotent second preview", async () => {
    const t = convexBackend(modules)
    await setupServers(t)

    const sampleContent = { content: "Welcome to our server", embeds: [] }
    await seedConfigItems(t, SRC_SERVER, guilds[SRC_SERVER]!, [
        makeItem("general", { prefix: "?", replyStyle: "text", nickname: "NeonHelper" }),
        makeItem("analytics", { enabled: false }),
        makeItem("moderation", {
            manualModerationEnabled: true,
            logChannelId: SRC_CHAN_LOGS,
            automodEnabled: true,
            automodMode: "enforce",
            automodBotMessagesEnabled: false,
            securityEnabled: true,
            securityMode: "dry-run",
            joinEnabled: true,
            joinThreshold: 12,
            joinWindowSeconds: 30,
            joinDefcon2: false,
            honeypotEnabled: false,
            honeypotChannelIds: [],
            watchlistEnabled: true,
            appealsEnabled: true,
            staffRoleIds: {
                moderation: [SRC_ROLE_STAFF],
                cases: [SRC_ROLE_STAFF],
                automod: [SRC_ROLE_STAFF],
                security: [SRC_ROLE_STAFF],
                appeals: [SRC_ROLE_STAFF],
            },
            privateDataRoleId: SRC_ROLE_PRIV,
        }),
        makeItem("automod", {
            name: "blockspam",
            type: "words",
            enabled: true,
            priority: 1,
            action: "delete",
            threshold: 1,
            windowSeconds: 10,
            durationSeconds: 60,
            patterns: ["badword"],
            domainMode: "block",
            channelIds: [SRC_CHAN_GENERAL],
            exemptChannelIds: [SRC_CHAN_LOGS],
            exemptRoleIds: [SRC_ROLE_STAFF],
        }),
        makeItem("responses", { customEnabled: true, autoEnabled: true }),
        makeItem("response", {
            kind: "custom",
            name: "rules",
            enabled: true,
            reply: { type: "text", text: "Be kind to everyone" },
            roleIds: [SRC_ROLE_MEMBER],
            channelIds: [SRC_CHAN_GENERAL],
            cooldownSeconds: 5,
            priority: 0,
        }),
        makeItem("roles", {
            panelsEnabled: true,
            verificationEnabled: false,
            autoroleEnabled: true,
            humansOnly: true,
            autoroleIds: [SRC_ROLE_MEMBER],
            reservations: [{ userId: SRC_USER_1, roleIds: [SRC_ROLE_COLOR] }],
        }),
        makeItem("panel", {
            name: "colors",
            kind: "reaction",
            enabled: true,
            exclusive: false,
            mappings: [
                {
                    emoji: "🔴",
                    roleId: SRC_ROLE_COLOR,
                    prerequisiteRoleIds: [SRC_ROLE_MEMBER],
                    exclusionRoleIds: [],
                },
            ],
        }),
        makeItem("tickets", { enabled: true, retentionDays: 30 }),
        makeItem("ticketCategory", {
            name: "support",
            enabled: true,
            visibility: "private",
            description: "Member support",
            parentId: SRC_CAT_TICKETS,
            supportRoleIds: [SRC_ROLE_STAFF],
            questions: ["How can we help"],
            cannedReplies: [{ name: "greet", templateName: "greet", templateRevision: 1, content: sampleContent }],
        }),
        makeItem("leveling", {
            enabled: true,
            xpPerMessage: 20,
            cooldownSeconds: 60,
            onlyChannelIds: [SRC_CHAN_GENERAL],
            excludedChannelIds: [SRC_CHAN_LOGS],
            excludedRoleIds: [SRC_ROLE_STAFF],
            mappings: [{ level: 5, roleId: SRC_ROLE_COLOR }],
            rewardMode: "stack",
            levelUp: { channelId: SRC_CHAN_GENERAL, rewardsOnly: false },
        }),
        makeItem("suggestions", { enabled: true, channelId: SRC_CHAN_GENERAL }),
        makeItem("metadata", {
            enabled: true,
            routes: [
                { category: "settings", enabled: true, channelId: SRC_CHAN_LOGS, ownerId: SRC_USER_1 },
                { category: "moderation", enabled: true, channelId: SRC_CHAN_LOGS, ownerId: SRC_USER_1 },
                { category: "security", enabled: false },
                { category: "operations", enabled: false },
                { category: "messages", enabled: false },
                { category: "membership", enabled: false },
                { category: "resources", enabled: false },
                { category: "voice", enabled: false },
            ],
            eventRoutes: [],
            allChannels: false,
            webhookPosts: false,
            messageChannelIds: [SRC_CHAN_GENERAL],
            excludedChannelIds: [SRC_CHAN_LOGS],
        }),
        makeItem("voiceGenerator", {
            channelId: SRC_CHAN_VOICE,
            categoryId: SRC_CAT_COMMUNITY,
            template: "{owner} Room",
            userLimit: 6,
            region: null,
            panel: true,
        }),
        makeItem("lfg", {
            enabled: true,
            channelId: SRC_CHAN_GENERAL,
            generatorChannelId: SRC_CHAN_VOICE,
            expiryMinutes: 60,
            maxSize: 5,
            memberGroups: 1,
            serverGroups: 10,
        }),
        makeItem("rolepicker", {
            enabled: true,
            menus: [{ name: "colors", mode: "single", roleIds: [SRC_ROLE_COLOR] }],
        }),
        makeItem("onboarding", {
            enabled: true,
            delivery: "welcome",
            steps: [
                { type: "panel", name: "colors" },
                { type: "menu", name: "colors" },
                { type: "link", channelId: SRC_CHAN_GENERAL, text: "Say hello" },
            ],
            completionRoleId: SRC_ROLE_MEMBER,
        }),
        makeItem("sticky", { channelId: SRC_CHAN_GENERAL, content: "Read rules first", intervalSeconds: 120 }),
        makeItem("commandRule", { command: "rank", channelIds: [SRC_CHAN_GENERAL], roleIds: [SRC_ROLE_MEMBER] }),
        makeItem("helpdesk", {
            forumIds: [SRC_CHAN_FORUM],
            greeting: "Describe your issue",
            solvedTag: "Solved",
            nudgeHours: 24,
            guardChannelId: SRC_CHAN_GENERAL,
            autoArchive: false,
        }),
        makeItem("helpdeskAnswer", { name: "faq", title: "FAQ", content: "See the pinned guide" }),
        makeItem("counters", { enabled: true }),
        makeItem("counter", {
            channelId: SRC_CHAN_VOICE,
            kind: "role",
            roleId: SRC_ROLE_MEMBER,
            template: "Members: {count}",
        }),
        makeItem("boards", { enabled: true }),
        makeItem("board", {
            name: "starboard",
            emoji: "⭐",
            channelId: SRC_CHAN_LOGS,
            threshold: 3,
            selfReactions: false,
            bots: false,
            ignoredChannelIds: [SRC_CHAN_GENERAL],
        }),
        makeItem("lockdown", { exemptChannelIds: [SRC_CHAN_LOGS], endLiveStages: true }),
        makeItem("antinuke", {
            enabled: true,
            mode: "dry-run",
            limits: {
                bans: { count: 10, seconds: 30 },
                kicks: { count: 10, seconds: 30 },
                channels: { count: 5, seconds: 30 },
                roles: { count: 5, seconds: 30 },
            },
            response: "strip",
            lockdown: false,
            trustedIds: [SRC_USER_1],
        }),
    ])

    const ownerSession = await t.action(api.dashboard.admit, { accessToken: "synthetic-owner-token" })

    // 1. Export from server A
    const exported = await t.action(api.templates.exportTemplate, {
        sessionToken: ownerSession.sessionToken,
        serverId: SRC_SERVER,
    })
    assert.equal(exported.items.length, 27)

    // 2. Auto-match source catalog to target server B
    const dstGuild = guilds[DST_SERVER]!
    const matched = matchTemplateCatalog(exported, {
        serverId: DST_SERVER,
        roles: dstGuild.roles.map((r) => ({ id: r.id, name: r.name, isEveryone: r.id === DST_SERVER })),
        channels: dstGuild.channels.map((c) => ({
            id: c.id,
            name: c.name,
            type: c.type,
            ...(c.parent_id ? { parentId: c.parent_id } : {}),
        })),
    })
    const mapping: TemplateMapping = matched.suggestedMapping

    // 3. Preview on server B
    const firstPreview = await t.action(api.templates.preview, {
        sessionToken: ownerSession.sessionToken,
        serverId: DST_SERVER,
        template: exported,
        mapping,
    })
    assert.equal(firstPreview.canApply, true)
    assert.equal(
        firstPreview.summary.blocked,
        0,
        JSON.stringify(firstPreview.items.filter((i) => i.disposition === "blocked")),
    )
    assert.equal(firstPreview.summary.create, 27)
    assert.equal(firstPreview.summary.update, 0)

    // 4. Apply on server B
    const applyResult = await t.action(api.templates.apply, {
        sessionToken: ownerSession.sessionToken,
        serverId: DST_SERVER,
        template: exported,
        mapping,
        previewToken: firstPreview.previewToken,
    })
    assert.equal(applyResult.applied, 27)
    assert.equal(applyResult.created, 27)
    assert.equal(applyResult.updated, 0)
    assert.equal(applyResult.blocked, 0)

    // Verify target settings written with remapped server B IDs and target ownerId
    const targetSnapshot = await t.run(async (ctx) => {
        const general = await ctx.db
            .query("generalSettings")
            .withIndex("by_server", (q) => q.eq("serverId", DST_SERVER))
            .unique()
        const moderation = await ctx.db
            .query("moderationSettings")
            .withIndex("by_server", (q) => q.eq("serverId", DST_SERVER))
            .unique()
        const metadata = await ctx.db
            .query("metadataLogSettings")
            .withIndex("by_server", (q) => q.eq("serverId", DST_SERVER))
            .unique()
        const onboarding = await ctx.db
            .query("onboardingSettings")
            .withIndex("by_server", (q) => q.eq("serverId", DST_SERVER))
            .unique()
        const reloads = await ctx.db
            .query("serverRuntimeReloads")
            .withIndex("by_server", (q) => q.eq("serverId", DST_SERVER))
            .unique()
        const revisions = await ctx.db
            .query("serverConfigurationRevisions")
            .withIndex("by_family", (q) => q.eq("serverId", DST_SERVER))
            .collect()
        const audits = await ctx.db
            .query("auditLogEntries")
            .withIndex("by_server", (q) => q.eq("serverId", DST_SERVER))
            .collect()
        const metadataRecords = (await ctx.db.query("metadataLogRecords").collect()).filter(
            (record) => record.serverId === DST_SERVER,
        )
        return { general, moderation, metadata, onboarding, reloads, revisions, audits, metadataRecords }
    })

    assert.equal(targetSnapshot.general?.prefix, "?")
    assert.equal(targetSnapshot.general?.replyStyle, "text")
    assert.equal(targetSnapshot.general?.nickname, "NeonHelper")
    assert.equal(targetSnapshot.moderation?.config.logChannelId, DST_CHAN_LOGS)
    assert.deepEqual(targetSnapshot.moderation?.config.staffRoleIds.moderation, [DST_ROLE_STAFF])
    assert.equal(targetSnapshot.moderation?.privateDataRoleId, DST_ROLE_PRIV)
    assert.equal(targetSnapshot.metadata?.routes.find((r) => r.category === "settings")?.channelId, DST_CHAN_LOGS)
    assert.equal(targetSnapshot.metadata?.routes.find((r) => r.category === "settings")?.ownerId, OWNER_ID)
    assert.equal(targetSnapshot.onboarding?.completionRoleId, DST_ROLE_MEMBER)

    // Verify configuration revisions bumped
    assert.ok(targetSnapshot.revisions.some((r) => r.family === "moderation" && r.revision >= 1))
    assert.ok(targetSnapshot.revisions.some((r) => r.family === "onboarding" && r.revision >= 1))
    assert.ok(targetSnapshot.revisions.some((r) => r.family === "boards" && r.revision >= 1))

    // Verify serverRuntimeReloads marked due with all touched reloadable families
    assert.equal(targetSnapshot.reloads?.due, true)
    for (const expectedFamily of [
        "general",
        "analytics",
        "moderation",
        "responses",
        "commandrules",
        "leveling",
        "helpdesk",
        "sticky",
        "metadata",
        "counters",
        "boards",
        "suggestions",
        "onboarding",
        "lockdown",
        "antinuke",
    ]) {
        assert.ok(
            targetSnapshot.reloads?.families.includes(expectedFamily),
            `Expected ${expectedFamily} in serverRuntimeReloads`,
        )
        assert.ok(
            applyResult.reloadedFamilies.includes(expectedFamily),
            `Expected ${expectedFamily} in applyResult.reloadedFamilies`,
        )
    }

    // Verify per-item template audit entries AND coalesced Bot Config summary entry
    const perItemAudits = targetSnapshot.audits.filter((entry) => entry.setting.startsWith("template "))
    assert.equal(perItemAudits.length, 27)
    assert.ok(
        perItemAudits.every((entry) => entry.source === "backup" && entry.summary.endsWith("from a settings template")),
    )
    const coalescedAudit = targetSnapshot.audits.find((entry) => entry.setting === "settings template apply")
    assert.ok(coalescedAudit)
    assert.equal(coalescedAudit.kind, "setting")
    assert.equal(coalescedAudit.feature, "export")
    assert.equal(coalescedAudit.source, "backup")
    assert.ok(coalescedAudit.summary.includes("27 created"))

    // Because metadata settings log route is enabled, coalesced entry was mirrored once to Bot Config records
    assert.equal(targetSnapshot.metadataRecords.length, 1)
    assert.equal(targetSnapshot.metadataRecords[0]!.event.details?.setting, "settings template apply")

    // 5. Second preview on server B reports every single item as unchanged
    const secondPreview = await t.action(api.templates.preview, {
        sessionToken: ownerSession.sessionToken,
        serverId: DST_SERVER,
        template: exported,
        mapping,
    })
    assert.equal(secondPreview.summary.create, 0)
    assert.equal(secondPreview.summary.update, 0)
    assert.equal(secondPreview.summary.blocked, 0)
    assert.equal(secondPreview.summary.skipped, 0)
    assert.equal(secondPreview.summary.unchanged, 27)
})

const draft = (index: number) =>
    makeItem("draft", { kind: "draft", name: `post${index}`, content: { content: `Synthetic text ${index}` } })
const file = (extra: Partial<SettingsTemplateFile>): SettingsTemplateFile => ({
    format: SETTINGS_TEMPLATE_FORMAT,
    version: SETTINGS_TEMPLATE_VERSION,
    exportedAt: Date.now(),
    sourceServerId: SRC_SERVER,
    roles: [],
    channels: [],
    items: [],
    stripped: [],
    ...extra,
})
test("a server with more than 100 saved messages saves its settings and copies them, in parts that go on after each other", async () => {
    const t = convexBackend(modules)
    await setupServers(t)
    const drafts = Array.from({ length: 150 }, (_, index) => draft(index))
    await seedConfigItems(t, SRC_SERVER, guilds[SRC_SERVER]!, [
        ...drafts,
        makeItem("general", { prefix: "?", replyStyle: "text" }),
    ])
    const { sessionToken } = await t.action(api.dashboard.admit, { accessToken: "synthetic-owner-token" })
    const template = await t.action(api.templates.exportTemplate, { sessionToken, serverId: SRC_SERVER })
    assert.equal(template.items.filter((item) => item.family === "draft").length, 150)
    const target = { sessionToken, serverId: DST_SERVER, template, mapping: { roles: {}, channels: {} } }
    const preview = await t.action(api.templates.preview, target)
    assert.equal(preview.summary.create, template.items.length)
    const applied = await t.action(api.templates.apply, { ...target, previewToken: preview.previewToken })
    assert.equal(applied.created, template.items.length)
    const stored = await t.run(async (ctx) => ({
        drafts: (await ctx.db.query("publishingDrafts").collect()).filter((row) => row.serverId === DST_SERVER).length,
        summaries: (await ctx.db.query("auditLogEntries").collect()).filter(
            (row) => row.serverId === DST_SERVER && row.setting === "settings template apply",
        ).length,
    }))
    assert.deepEqual(stored, { drafts: 150, summaries: 1 })
    assert.equal((await t.action(api.templates.preview, target)).summary.unchanged, template.items.length)
})
test("settings too big to copy again are refused when they are saved, with where most of it is", async () => {
    const t = convexBackend(modules)
    await setupServers(t)
    // Each of these takes three bytes, so far fewer characters than the limit's bytes fill a file
    const content = { content: "字".repeat(2000), embed: { description: "字".repeat(4000) } }
    await seedConfigItems(t, SRC_SERVER, guilds[SRC_SERVER]!, [
        ...Array.from({ length: 100 }, (_, index) =>
            makeItem("draft", { kind: "draft", name: `post${index}`, content }),
        ),
        makeItem("general", { prefix: "?", replyStyle: "text" }),
    ])
    const { sessionToken } = await t.action(api.dashboard.admit, { accessToken: "synthetic-owner-token" })
    await assert.rejects(
        t.action(api.templates.exportTemplate, { sessionToken, serverId: SRC_SERVER }),
        (error: unknown) => assertConvexError(error, 413, "Most of it is saved messages"),
    )
})
test("a copy that stops keeps the parts before it and names the settings that are missing", async (t) => {
    const backend = convexBackend(modules)
    await setupServers(backend)
    const { sessionToken } = await backend.action(api.dashboard.admit, { accessToken: "synthetic-owner-token" })
    const template = file({ items: Array.from({ length: 60 }, (_, index) => draft(index)) }),
        target = { sessionToken, serverId: DST_SERVER, template, mapping: { roles: {}, channels: {} } }
    const preview = await backend.action(api.templates.preview, target)
    // The write of one late setting fails, as it would when Convex refuses its transaction
    const name = preview.items[40]!.sourceId
    const { backupImports } = await import("../convex/backupImports.ts")
    const current = backupImports.backupCurrentConfig
    let seen = 0
    t.mock.method(backupImports, "backupCurrentConfig", ((...args: Parameters<typeof current>) => {
        if (args[2].sourceId === name && ++seen === 2) throw new Error("Synthetic transaction failure")
        return current(...args)
    }) as typeof current)
    const applied = await backend.action(api.templates.apply, { ...target, previewToken: preview.previewToken })
    assert.equal(applied.items.length, 60)
    assert.equal(applied.created, 25)
    assert.equal(applied.blocked, 35)
    assert.ok(
        applied.items.slice(25).every((item) => item.status === "blocked" && item.reason?.includes("copy stopped")),
    )
    const saved = await backend.run(async (ctx) => (await ctx.db.query("publishingDrafts").collect()).length)
    assert.equal(saved, 25)
    // Copying again adds the rest
    const again = await backend.action(api.templates.preview, target)
    assert.equal(again.summary.create, 35)
})
test("posts go to a forum where the feature allows one, and a copied voice generator reaches the running bot", async () => {
    const t = convexBackend(modules)
    await setupServers(t)
    const { sessionToken } = await t.action(api.dashboard.admit, { accessToken: "synthetic-owner-token" })
    const template = file({
        channels: [
            { id: SRC_CHAN_FORUM, name: "help-forum", type: 15 },
            { id: SRC_CHAN_VOICE, name: "Create Room", type: 2 },
        ],
        items: [
            makeItem("suggestions", { enabled: true, channelId: SRC_CHAN_FORUM }),
            makeItem("sticky", { channelId: SRC_CHAN_FORUM, content: "Sticky", intervalSeconds: 60 }),
            makeItem("voiceGenerator", {
                channelId: SRC_CHAN_VOICE,
                categoryId: null,
                template: "{owner} Room",
                userLimit: 4,
                region: null,
                panel: false,
            }),
        ],
    })
    const target = {
        sessionToken,
        serverId: DST_SERVER,
        template,
        mapping: {
            roles: {},
            channels: { [SRC_CHAN_FORUM]: DST_CHAN_FORUM, [SRC_CHAN_VOICE]: DST_CHAN_VOICE },
        },
    }
    const preview = await t.action(api.templates.preview, target),
        disposition = (family: BackupConfigFamily) => preview.items.find((item) => item.family === family)!.disposition
    assert.equal(disposition("suggestions"), "create")
    assert.equal(disposition("sticky"), "blocked")
    await t.action(api.templates.apply, { ...target, previewToken: preview.previewToken })
    const reloads = await t.run((ctx) => ctx.db.query("serverRuntimeReloads").first())
    assert.ok(reloads?.families.includes("voiceGenerator"))
})
test("a role or channel left out leaves only its place in a list, except where the setting would then reach everyone", async () => {
    const t = convexBackend(modules)
    await setupServers(t)
    const { sessionToken } = await t.action(api.dashboard.admit, { accessToken: "synthetic-owner-token" })
    const rule = {
        type: "words",
        enabled: true,
        priority: 1,
        action: "delete",
        threshold: 1,
        windowSeconds: 10,
        durationSeconds: 60,
        patterns: ["badword"],
        domainMode: "block",
    } satisfies Partial<Extract<BackupConfigObject, { family: "automod" }>["value"]>
    const template = file({
        roles: [
            { id: SRC_ROLE_STAFF, name: "Moderator", isEveryone: false },
            { id: SRC_ROLE_MEMBER, name: "Member", isEveryone: false },
        ],
        channels: [
            { id: SRC_CHAN_GENERAL, name: "general", type: 0 },
            { id: SRC_CHAN_LOGS, name: "mod-logs", type: 0 },
        ],
        items: [
            makeItem("automod", {
                ...rule,
                name: "exempt",
                channelIds: [SRC_CHAN_GENERAL],
                exemptChannelIds: [SRC_CHAN_LOGS],
                exemptRoleIds: [SRC_ROLE_STAFF, SRC_ROLE_MEMBER],
            }),
            // Limited to a channel that is left out, it would check every channel
            makeItem("automod", {
                ...rule,
                name: "limited",
                channelIds: [SRC_CHAN_LOGS],
                exemptChannelIds: [],
                exemptRoleIds: [],
            }),
            makeItem("access", {
                feature: "showcase",
                allowRoleIds: [SRC_ROLE_STAFF],
                blockRoleIds: [],
                allowUserIds: [],
                blockUserIds: [],
            }),
        ],
    })
    const target = {
        sessionToken,
        serverId: DST_SERVER,
        template,
        mapping: {
            roles: { [SRC_ROLE_MEMBER]: DST_ROLE_MEMBER },
            channels: { [SRC_CHAN_GENERAL]: DST_CHAN_GENERAL },
        },
    }
    const preview = await t.action(api.templates.preview, target),
        item = (id: string) => preview.items.find((entry) => entry.sourceId === id)!
    assert.equal(item("exempt").disposition, "create")
    assert.match(item("exempt").warning!, /Moderator/)
    assert.match(item("exempt").warning!, /#mod-logs/)
    assert.equal(item("limited").disposition, "blocked")
    assert.match(item("limited").reason!, /#mod-logs/)
    assert.equal(item("showcase").disposition, "blocked")
    await t.action(api.templates.apply, { ...target, previewToken: preview.previewToken })
    const rules = await t.run((ctx) => ctx.db.query("automodRules").collect())
    assert.deepEqual(
        rules.map(({ rule }) => [rule.channelIds, rule.exemptChannelIds, rule.exemptRoleIds]),
        [[[DST_CHAN_GENERAL], [], [DST_ROLE_MEMBER]]],
    )
})
test("a role above NeonFlux is refused by the bot's own look at the server, and a warning says when only the sign-in was read", async () => {
    const t = convexBackend(modules)
    await setupServers(t)
    const { sessionToken } = await t.action(api.dashboard.admit, { accessToken: "synthetic-owner-token" })
    const template = file({
        roles: [{ id: SRC_ROLE_MEMBER, name: "Member", isEveryone: false }],
        items: [
            makeItem("roles", {
                panelsEnabled: false,
                verificationEnabled: false,
                autoroleEnabled: true,
                humansOnly: true,
                autoroleIds: [SRC_ROLE_MEMBER],
            }),
        ],
    })
    const target = {
        sessionToken,
        serverId: DST_SERVER,
        template,
        mapping: { roles: { [SRC_ROLE_MEMBER]: DST_ROLE_MEMBER }, channels: {} },
    }
    const unread = await t.action(api.templates.preview, target)
    assert.equal(unread.items[0]!.disposition, "create")
    assert.equal(unread.warnings.length, 1)
    const guild = guilds[DST_SERVER]!
    const look = (higherRoleIds: string[]) =>
        t.run(async (ctx) => {
            for (const row of await ctx.db.query("dashboardCatalogJobs").collect()) await ctx.db.delete(row._id)
            const now = Date.now()
            await insertDocument(ctx, "dashboardCatalogJobs", DST_SERVER, {
                userId: OWNER_ID,
                state: "done",
                checkedAt: now,
                snapshot: {
                    serverId: DST_SERVER,
                    ownerId: OWNER_ID,
                    channels: [],
                    roles: guild.roles.map((role) => ({
                        id: role.id,
                        name: role.name,
                        position: role.position,
                        hoist: false,
                        hoistPosition: null,
                        permissions: String(role.permissions),
                        ...(role.managed ? { managed: true } : {}),
                    })),
                    higherRoleIds,
                },
            })
        })
    await look([DST_ROLE_MEMBER])
    const above = await t.action(api.templates.preview, target)
    assert.equal(above.items[0]!.disposition, "blocked")
    assert.match(above.items[0]!.reason!, /Member.*above/)
    await look([])
    const below = await t.action(api.templates.preview, target)
    assert.deepEqual([below.items[0]!.disposition, below.warnings], ["create", []])
})

test("channel type mismatches, @everyone restrictions and duplicate remapped targets are blocked cleanly", async () => {
    const t = convexBackend(modules)
    await setupServers(t)

    const template: SettingsTemplateFile = {
        format: SETTINGS_TEMPLATE_FORMAT,
        version: SETTINGS_TEMPLATE_VERSION,
        exportedAt: Date.now(),
        sourceServerId: SRC_SERVER,
        roles: [{ id: SRC_SERVER, name: "@everyone", isEveryone: true }],
        channels: [
            { id: SRC_CHAN_GENERAL, name: "general", type: 0 },
            { id: SRC_CHAN_LOGS, name: "mod-logs", type: 0 },
            { id: SRC_CHAN_VOICE, name: "Create Room", type: 2 },
            { id: SRC_CAT_COMMUNITY, name: "Community", type: 4 },
        ],
        items: [
            // @everyone cannot be a listed access role
            makeItem("access", {
                feature: "rolepicker",
                allowRoleIds: [SRC_SERVER],
                blockRoleIds: [],
                allowUserIds: [],
                blockUserIds: [],
            }),
            // Category mapped into text-only suggestions channel -> blocked
            makeItem("suggestions", { enabled: true, channelId: SRC_CAT_COMMUNITY }),
            // Text channel mapped into voice generator channel -> blocked
            makeItem("voiceGenerator", {
                channelId: SRC_CHAN_VOICE,
                categoryId: DST_CAT_COMMUNITY,
                template: "{owner} Room",
                userLimit: 4,
                region: null,
                panel: false,
            }),
            // Counter targeting a category channel IS allowed
            makeItem("counter", {
                channelId: SRC_CAT_COMMUNITY,
                kind: "members",
                template: "Members: {count}",
            }),
            // Two sticky messages mapped onto the same target text channel -> second is blocked
            makeItem("sticky", { channelId: SRC_CHAN_GENERAL, content: "First sticky", intervalSeconds: 60 }),
            makeItem("sticky", { channelId: SRC_CHAN_LOGS, content: "Second sticky", intervalSeconds: 60 }),
        ],
        stripped: [],
    }

    const mapping: TemplateMapping = {
        roles: { [SRC_SERVER]: DST_SERVER },
        channels: {
            [SRC_CAT_COMMUNITY]: DST_CAT_COMMUNITY,
            [DST_CAT_COMMUNITY]: DST_CAT_COMMUNITY,
            [SRC_CHAN_VOICE]: DST_CHAN_GENERAL, // wrong type: text instead of voice
            [SRC_CHAN_GENERAL]: DST_CHAN_GENERAL,
            [SRC_CHAN_LOGS]: DST_CHAN_GENERAL, // collides with SRC_CHAN_GENERAL on sticky
        },
    }

    const ownerSession = await t.action(api.dashboard.admit, { accessToken: "synthetic-owner-token" })
    const preview = await t.action(api.templates.preview, {
        sessionToken: ownerSession.sessionToken,
        serverId: DST_SERVER,
        template,
        mapping,
    })

    assert.equal(preview.items.find((i) => i.family === "access")?.disposition, "blocked")
    assert.equal(preview.items.find((i) => i.family === "suggestions")?.disposition, "blocked")
    assert.equal(preview.items.find((i) => i.family === "voiceGenerator")?.disposition, "blocked")
    assert.equal(preview.items.find((i) => i.family === "counter")?.disposition, "create")
    const stickies = preview.items.filter((i) => i.family === "sticky")
    assert.equal(stickies.length, 2)
    assert.equal(stickies[0]!.disposition, "create")
    assert.equal(stickies[1]!.disposition, "blocked")
    assert.ok(stickies[1]!.reason?.includes("already targets the same setting"))
})

test("backup and template round-trip preserves alt-guard, probation, probationExemptRoleIds and lockdown toggle settings", async () => {
    const t = convexBackend(modules)
    await setupServers(t)
    await seedConfigItems(t, SRC_SERVER, guilds[SRC_SERVER]!, [
        makeItem("moderation", {
            manualModerationEnabled: true,
            logChannelId: SRC_CHAN_LOGS,
            automodEnabled: true,
            automodMode: "enforce",
            automodBotMessagesEnabled: false,
            securityEnabled: true,
            securityMode: "enforce",
            joinEnabled: true,
            joinThreshold: 8,
            joinWindowSeconds: 30,
            joinDefcon2: true,
            joinPauseInvites: true,
            honeypotEnabled: false,
            honeypotChannelIds: [],
            watchlistEnabled: true,
            appealsEnabled: true,
            altGuardEnabled: true,
            altMinAccountAgeHours: 48,
            altRequireAvatar: true,
            altFlagSpammer: true,
            altBanEvaderNames: true,
            altSuspiciousNames: true,
            altAction: "quarantine",
            altQuarantineSeconds: 3600,
            probationEnabled: true,
            probationMinutes: 20,
            probationBlockLinks: true,
            probationBlockInvites: true,
            probationBlockAttachments: false,
            probationBlockForwards: true,
            probationAction: "timeout",
            probationDurationSeconds: 900,
            probationExemptRoleIds: [SRC_ROLE_MEMBER],
            staffRoleIds: {
                moderation: [SRC_ROLE_STAFF],
                cases: [],
                automod: [],
                security: [],
                appeals: [],
            },
        }),
        makeItem("lockdown", {
            exemptChannelIds: [SRC_CHAN_LOGS],
            endLiveStages: true,
            pauseInvites: true,
            pauseMemberDms: true,
        }),
    ])
    const ownerSession = await t.action(api.dashboard.admit, { accessToken: "synthetic-owner-token" })
    const exported = await t.action(api.templates.exportTemplate, {
        sessionToken: ownerSession.sessionToken,
        serverId: SRC_SERVER,
    })
    assert.ok(exported.roles.some((r) => r.id === SRC_ROLE_MEMBER))
    const modItem = exported.items.find((item) => item.family === "moderation")
    assert.ok(modItem && modItem.family === "moderation")
    assert.equal(modItem.value.joinPauseInvites, true)
    assert.equal(modItem.value.altGuardEnabled, true)
    assert.equal(modItem.value.altMinAccountAgeHours, 48)
    assert.equal(modItem.value.probationEnabled, true)
    assert.deepEqual(modItem.value.probationExemptRoleIds, [SRC_ROLE_MEMBER])
    const lockItem = exported.items.find((item) => item.family === "lockdown")
    assert.ok(lockItem && lockItem.family === "lockdown")
    assert.equal(lockItem.value.pauseInvites, true)
    assert.equal(lockItem.value.pauseMemberDms, true)

    const mapping: TemplateMapping = {
        roles: { [SRC_ROLE_STAFF]: DST_ROLE_STAFF, [SRC_ROLE_MEMBER]: DST_ROLE_MEMBER },
        channels: { [SRC_CHAN_LOGS]: DST_CHAN_LOGS },
        families: ["moderation", "lockdown"],
    }
    const preview = await t.action(api.templates.preview, {
        sessionToken: ownerSession.sessionToken,
        serverId: DST_SERVER,
        template: exported,
        mapping,
    })
    assert.equal(preview.summary.blocked, 0)
    assert.equal(preview.summary.create, 2)
    const applied = await t.action(api.templates.apply, {
        sessionToken: ownerSession.sessionToken,
        serverId: DST_SERVER,
        template: exported,
        mapping,
        previewToken: preview.previewToken,
    })
    assert.equal(applied.created, 2)

    const stored = await t.run(async (ctx) => ({
        mod: await ctx.db
            .query("moderationSettings")
            .withIndex("by_server", (q) => q.eq("serverId", DST_SERVER))
            .unique(),
        lock: await ctx.db
            .query("lockdownSettings")
            .withIndex("by_server", (q) => q.eq("serverId", DST_SERVER))
            .unique(),
    }))
    assert.equal(stored.mod?.config.joinPauseInvites, true)
    assert.equal(stored.mod?.config.altGuardEnabled, true)
    assert.equal(stored.mod?.config.altAction, "quarantine")
    assert.equal(stored.mod?.config.altQuarantineSeconds, 3600)
    assert.equal(stored.mod?.config.probationEnabled, true)
    assert.equal(stored.mod?.config.probationBlockAttachments, false)
    assert.deepEqual(stored.mod?.config.probationExemptRoleIds, [DST_ROLE_MEMBER])
    assert.equal(stored.lock?.pauseInvites, true)
    assert.equal(stored.lock?.pauseMemberDms, true)

    // Re-previewing after apply reports both families unchanged
    const secondPreview = await t.action(api.templates.preview, {
        sessionToken: ownerSession.sessionToken,
        serverId: DST_SERVER,
        template: exported,
        mapping,
    })
    assert.equal(secondPreview.summary.unchanged, 2)
})

test("exportTemplate, preview and apply report an uninstalled server separately from missing Manage community", async () => {
    const t = convexBackend(modules)
    await setupServers(t)
    const ownerSession = await t.action(api.dashboard.admit, { accessToken: "synthetic-owner-token" })
    const template: SettingsTemplateFile = {
        format: SETTINGS_TEMPLATE_FORMAT,
        version: SETTINGS_TEMPLATE_VERSION,
        exportedAt: Date.now(),
        sourceServerId: SRC_SERVER,
        roles: [],
        channels: [],
        items: [makeItem("general", { prefix: "?", replyStyle: "text" })],
        stripped: [],
    }
    const mapping: TemplateMapping = { roles: {}, channels: {} }
    const preview = await t.action(api.templates.preview, {
        sessionToken: ownerSession.sessionToken,
        serverId: DST_SERVER,
        template,
        mapping,
    })

    // Mark DST_SERVER as removed while the owner still manages it on Fluxer
    await t.run(async (ctx) => {
        const row = await ctx.db
            .query("serverInstallations")
            .withIndex("by_server", (q) => q.eq("serverId", DST_SERVER))
            .unique()
        await ctx.db.patch(row!._id, { status: "removed", removedAt: Date.now() })
    })

    await assert.rejects(
        t.action(api.templates.exportTemplate, { sessionToken: ownerSession.sessionToken, serverId: DST_SERVER }),
        (error: unknown) => assertConvexError(error, 403, "NeonFlux is no longer installed on this server"),
    )
    await assert.rejects(
        t.action(api.templates.preview, {
            sessionToken: ownerSession.sessionToken,
            serverId: DST_SERVER,
            template,
            mapping,
        }),
        (error: unknown) => assertConvexError(error, 403, "NeonFlux is no longer installed on this server"),
    )
    await assert.rejects(
        t.action(api.templates.apply, {
            sessionToken: ownerSession.sessionToken,
            serverId: DST_SERVER,
            template,
            mapping,
            previewToken: preview.previewToken,
        }),
        (error: unknown) => assertConvexError(error, 403, "NeonFlux is no longer installed on this server"),
    )
})
