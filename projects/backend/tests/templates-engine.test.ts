import assert from "node:assert/strict"
import { Schema } from "effect"
import {
    BackupConfigObject,
    backupConfigFamilies,
    backupConfigIdentity,
    type BackupConfigFamily,
} from "@neonflux/contracts/backup"
import {
    SETTINGS_TEMPLATE_FORMAT,
    SETTINGS_TEMPLATE_VERSION,
    SettingsTemplateFile,
    TEMPLATE_OWNER_PLACEHOLDER,
    extractAllTemplateReferences,
    extractTemplateReferences,
    matchTemplateCatalog,
    orderTemplateItems,
    parseIdMapJson,
    rewriteTemplateConfig,
    sanitizeTemplateConfig,
    type TemplateTargetCatalog,
} from "@neonflux/contracts/templates"
import { scopedTest } from "./test-env.ts"

const test = scopedTest()

const SRC_ROLE_1 = "100000000000000001"
const SRC_ROLE_2 = "100000000000000002"
const SRC_ROLE_3 = "100000000000000003"
const SRC_ROLE_4 = "100000000000000004"
const SRC_CHAN_TEXT = "200000000000000001"
const SRC_CHAN_TEXT_2 = "200000000000000002"
const SRC_CHAN_CAT = "200000000000000003"
const SRC_CHAN_VOICE = "200000000000000004"
const SRC_CHAN_FORUM = "200000000000000005"
const SRC_USER_1 = "300000000000000001"
const SRC_USER_2 = "300000000000000002"
const SRC_MSG_1 = "400000000000000001"

const DST_ROLE_1 = "500000000000000001"
const DST_ROLE_2 = "500000000000000002"
const DST_ROLE_3 = "500000000000000003"
const DST_ROLE_4 = "500000000000000004"
const DST_CHAN_TEXT = "600000000000000001"
const DST_CHAN_TEXT_2 = "600000000000000002"
const DST_CHAN_CAT = "600000000000000003"
const DST_CHAN_VOICE = "600000000000000004"
const DST_CHAN_FORUM = "600000000000000005"
const DST_OWNER = "700000000000000001"

const fullMapping = {
    roles: {
        [SRC_ROLE_1]: DST_ROLE_1,
        [SRC_ROLE_2]: DST_ROLE_2,
        [SRC_ROLE_3]: DST_ROLE_3,
        [SRC_ROLE_4]: DST_ROLE_4,
    },
    channels: {
        [SRC_CHAN_TEXT]: DST_CHAN_TEXT,
        [SRC_CHAN_TEXT_2]: DST_CHAN_TEXT_2,
        [SRC_CHAN_CAT]: DST_CHAN_CAT,
        [SRC_CHAN_VOICE]: DST_CHAN_VOICE,
        [SRC_CHAN_FORUM]: DST_CHAN_FORUM,
    },
}

const sampleContent = { content: "Hello from template", embeds: [] }

function makeItem<K extends BackupConfigFamily>(
    family: K,
    value: Extract<BackupConfigObject, { family: K }>["value"],
): Extract<BackupConfigObject, { family: K }> {
    const draft = { family, sourceId: "", value } as Extract<BackupConfigObject, { family: K }>
    const item = { ...draft, sourceId: backupConfigIdentity(draft) } as Extract<BackupConfigObject, { family: K }>
    return Schema.decodeUnknownSync(BackupConfigObject)(item) as Extract<BackupConfigObject, { family: K }>
}

function allFamilySamples(): BackupConfigObject[] {
    return [
        makeItem("moderation", {
            manualModerationEnabled: true,
            logChannelId: SRC_CHAN_TEXT,
            automodEnabled: true,
            automodMode: "enforce",
            automodBotMessagesEnabled: false,
            securityEnabled: true,
            securityMode: "dry-run",
            joinEnabled: true,
            joinThreshold: 10,
            joinWindowSeconds: 30,
            joinDefcon2: true,
            honeypotEnabled: true,
            honeypotChannelIds: [SRC_CHAN_TEXT_2],
            watchlistEnabled: true,
            appealsEnabled: true,
            staffRoleIds: {
                moderation: [SRC_ROLE_1],
                cases: [SRC_ROLE_1],
                automod: [SRC_ROLE_2],
                security: [SRC_ROLE_2],
                appeals: [SRC_ROLE_1],
            },
            privateDataRoleId: SRC_ROLE_3,
        }),
        makeItem("responses", { customEnabled: true, autoEnabled: true }),
        makeItem("response", {
            kind: "custom",
            name: "rules",
            enabled: true,
            reply: { type: "text", text: "Be kind" },
            roleIds: [SRC_ROLE_1],
            channelIds: [SRC_CHAN_TEXT],
            cooldownSeconds: 5,
            priority: 0,
        }),
        makeItem("automod", {
            name: "badwords",
            type: "words",
            enabled: true,
            priority: 1,
            action: "delete",
            threshold: 1,
            windowSeconds: 10,
            durationSeconds: 60,
            patterns: ["spam"],
            domainMode: "block",
            channelIds: [SRC_CHAN_TEXT],
            exemptChannelIds: [SRC_CHAN_TEXT_2],
            exemptRoleIds: [SRC_ROLE_1],
        }),
        makeItem("publishing", { enabled: true }),
        makeItem("draft", { kind: "draft", name: "welcome", content: sampleContent }),
        makeItem("roles", {
            panelsEnabled: true,
            verificationEnabled: false,
            autoroleEnabled: true,
            humansOnly: true,
            autoroleIds: [SRC_ROLE_1, SRC_ROLE_2],
            reservations: [{ userId: SRC_USER_1, roleIds: [SRC_ROLE_3] }],
        }),
        makeItem("panel", {
            name: "colors",
            kind: "reaction",
            enabled: true,
            exclusive: false,
            mappings: [
                {
                    emoji: "🔴",
                    roleId: SRC_ROLE_1,
                    prerequisiteRoleIds: [SRC_ROLE_2],
                    exclusionRoleIds: [SRC_ROLE_3],
                },
            ],
        }),
        makeItem("greetings", {
            claimsPerMinute: 10,
            retentionDays: 30,
            routes: {
                welcome: {
                    enabled: true,
                    timing: "join",
                    channelId: SRC_CHAN_TEXT,
                    templateName: "welcome",
                    templateRevision: 1,
                    content: sampleContent,
                },
                dm: { enabled: false, timing: "join" },
                goodbye: {
                    enabled: true,
                    timing: "join",
                    channelId: SRC_CHAN_TEXT_2,
                    templateName: "bye",
                    templateRevision: 1,
                    content: sampleContent,
                },
            },
        }),
        makeItem("tickets", { enabled: true, retentionDays: 30 }),
        makeItem("ticketCategory", {
            name: "support",
            enabled: true,
            visibility: "private",
            description: "Help desk",
            parentId: SRC_CHAN_CAT,
            supportRoleIds: [SRC_ROLE_1],
            questions: ["What happened"],
            cannedReplies: [{ name: "hi", templateName: "hi", templateRevision: 1, content: sampleContent }],
        }),
        makeItem("leveling", {
            enabled: true,
            xpPerMessage: 15,
            cooldownSeconds: 60,
            onlyChannelIds: [SRC_CHAN_TEXT],
            excludedChannelIds: [SRC_CHAN_TEXT_2],
            excludedRoleIds: [SRC_ROLE_3],
            mappings: [{ level: 5, roleId: SRC_ROLE_1 }],
            rewardMode: "stack",
            levelUp: { channelId: SRC_CHAN_TEXT, rewardsOnly: false },
        }),
        makeItem("milestones", { enabled: true }),
        makeItem("milestoneRoute", {
            kind: "anniversary",
            channelId: SRC_CHAN_TEXT,
            zone: "UTC",
            time: "09:00",
            fold: "earlier",
            template: { name: "anniv", revision: 1 },
            content: sampleContent,
            enabled: true,
        }),
        makeItem("suggestions", { enabled: true, channelId: SRC_CHAN_TEXT }),
        makeItem("cleanup", { enabled: true }),
        makeItem("cleanupPolicy", {
            channelId: SRC_CHAN_TEXT,
            enabled: true,
            ageMs: 86400000,
            ownerId: SRC_USER_1,
            excludedAuthorIds: [SRC_USER_2],
            excludedMessageIds: [SRC_MSG_1],
        }),
        makeItem("metadata", {
            enabled: true,
            routes: [
                { category: "settings", enabled: true, channelId: SRC_CHAN_TEXT, ownerId: SRC_USER_1 },
                { category: "moderation", enabled: false },
                { category: "security", enabled: false },
                { category: "operations", enabled: false },
                { category: "messages", enabled: false },
                { category: "membership", enabled: false },
                { category: "resources", enabled: false },
                { category: "voice", enabled: false },
            ],
            eventRoutes: [{ eventType: "mod-case", enabled: true, channelId: SRC_CHAN_TEXT_2, ownerId: SRC_USER_1 }],
            allChannels: false,
            webhookPosts: false,
            messageChannelIds: [SRC_CHAN_TEXT],
            excludedChannelIds: [SRC_CHAN_TEXT_2],
        }),
        makeItem("events", { enabled: true, threads: false }),
        makeItem("event", {
            name: "gamenight",
            title: "Game Night",
            channelId: SRC_CHAN_TEXT,
            description: "Weekly games",
            capacity: null,
            reminderOffsets: [15],
        }),
        makeItem("schedules", { enabled: true }),
        makeItem("schedule", {
            name: "daily",
            channelId: SRC_CHAN_TEXT,
            calendar: {
                localMinute: "2030-01-01T12:00",
                zone: "UTC",
                fold: "earlier",
                recurrence: { type: "none" },
                dates: [
                    {
                        localMinute: "2030-01-01T12:00",
                        dueAt: Date.parse("2030-01-01T12:00:00Z"),
                        offsetMinutes: 0,
                    },
                ],
            },
            source: { kind: "draft", name: "daily", revision: 1 },
            content: sampleContent,
            enabled: true,
        }),
        makeItem("general", { prefix: "!", replyStyle: "embed", nickname: "Neon" }),
        makeItem("analytics", { enabled: true }),
        makeItem("voiceGenerator", {
            channelId: SRC_CHAN_VOICE,
            categoryId: SRC_CHAN_CAT,
            template: "{owner} Room",
            userLimit: 5,
            region: null,
            panel: true,
        }),
        makeItem("lfg", {
            enabled: true,
            channelId: SRC_CHAN_TEXT,
            generatorChannelId: SRC_CHAN_VOICE,
            expiryMinutes: 60,
            maxSize: 5,
            memberGroups: 1,
            serverGroups: 10,
        }),
        makeItem("rolepicker", {
            enabled: true,
            menus: [{ name: "games", mode: "multi", roleIds: [SRC_ROLE_1, SRC_ROLE_2] }],
        }),
        makeItem("access", {
            feature: "rolepicker",
            allowRoleIds: [SRC_ROLE_1],
            blockRoleIds: [SRC_ROLE_2],
            allowUserIds: [SRC_USER_1],
            blockUserIds: [SRC_USER_2],
        }),
        makeItem("temproles", {
            roles: [{ roleId: SRC_ROLE_1, defaultSeconds: 3600, maxSeconds: 86400 }],
        }),
        makeItem("onboarding", {
            enabled: true,
            delivery: "welcome",
            steps: [
                { type: "rules" },
                { type: "panel", name: "colors" },
                { type: "menu", name: "games" },
                { type: "link", channelId: SRC_CHAN_TEXT, text: "Say hi" },
            ],
            completionRoleId: SRC_ROLE_4,
        }),
        makeItem("sticky", { channelId: SRC_CHAN_TEXT, content: "Read pins", intervalSeconds: 60 }),
        makeItem("commandRule", { command: "rank", channelIds: [SRC_CHAN_TEXT], roleIds: [SRC_ROLE_1] }),
        makeItem("alerts", {
            invites: true,
            bots: true,
            webhooks: true,
            privileges: true,
            impersonation: false,
            kickBots: false,
            deleteWebhooks: false,
            removePermissions: false,
            expectedBotIds: [SRC_USER_1],
            expectedWebhookIds: [SRC_USER_2],
        }),
        makeItem("lockdown", { exemptChannelIds: [SRC_CHAN_TEXT], endLiveStages: true }),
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
        makeItem("helpdesk", {
            forumIds: [SRC_CHAN_FORUM],
            greeting: "Thanks for asking",
            solvedTag: "Solved",
            nudgeHours: 24,
            guardChannelId: SRC_CHAN_TEXT,
            autoArchive: false,
        }),
        makeItem("helpdeskAnswer", { name: "faq", title: "FAQ", content: "Check docs" }),
        makeItem("showcase", {
            enabled: true,
            channelId: SRC_CHAN_TEXT,
            maxPerMember: 5,
            intervalMinutes: 60,
        }),
        makeItem("profile", { enabled: true, cooldownSeconds: 60 }),
        makeItem("youtube", {
            youtubeChannelId: "UC1234567890123456789012",
            channelId: SRC_CHAN_TEXT,
            roleId: SRC_ROLE_1,
        }),
        makeItem("twitch", { twitchChannelId: "123456", channelId: SRC_CHAN_TEXT, roleId: SRC_ROLE_1 }),
        makeItem("counters", { enabled: true }),
        makeItem("counter", {
            channelId: SRC_CHAN_VOICE,
            kind: "role",
            roleId: SRC_ROLE_1,
            template: "VIP: {count}",
        }),
        makeItem("boards", { enabled: true }),
        makeItem("board", {
            name: "starboard",
            emoji: "⭐",
            channelId: SRC_CHAN_TEXT,
            threshold: 3,
            selfReactions: false,
            bots: false,
            ignoredChannelIds: [SRC_CHAN_TEXT_2],
        }),
        makeItem("feeds", {
            provider: "bluesky",
            accountId: "did:plc:abcdefghijklmnopqrstuvwx",
            channelId: SRC_CHAN_TEXT,
            roleId: SRC_ROLE_1,
        }),
    ]
}

test("all 46 backup config families sanitize, extract references and rewrite without leaking source IDs", () => {
    const items = allFamilySamples()
    assert.deepEqual(
        items.map((item) => item.family).sort(),
        [...backupConfigFamilies].sort(),
        "Test fixture must cover all 46 configuration families",
    )

    const allSourceIds = [
        SRC_ROLE_1,
        SRC_ROLE_2,
        SRC_ROLE_3,
        SRC_ROLE_4,
        SRC_CHAN_TEXT,
        SRC_CHAN_TEXT_2,
        SRC_CHAN_CAT,
        SRC_CHAN_VOICE,
        SRC_CHAN_FORUM,
        SRC_USER_1,
        SRC_USER_2,
        SRC_MSG_1,
    ]

    for (const item of items) {
        const sanitized = sanitizeTemplateConfig(item)
        // Sanitized output must remain a valid BackupConfigObject
        Schema.decodeUnknownSync(BackupConfigObject)(sanitized.item)
        const sanitizedJson = JSON.stringify(sanitized.item)
        assert.ok(!sanitizedJson.includes(SRC_USER_1), `${item.family} leaked SRC_USER_1 after sanitize`)
        assert.ok(!sanitizedJson.includes(SRC_USER_2), `${item.family} leaked SRC_USER_2 after sanitize`)
        assert.ok(!sanitizedJson.includes(SRC_MSG_1), `${item.family} leaked SRC_MSG_1 after sanitize`)

        const rewritten = rewriteTemplateConfig(item, fullMapping, DST_OWNER)
        assert.deepEqual(rewritten.missingRoles, [], `${item.family} had unexpected missing roles`)
        assert.deepEqual(rewritten.missingChannels, [], `${item.family} had unexpected missing channels`)
        assert.deepEqual(rewritten.conflicts, [], `${item.family} had unexpected conflicts`)
        assert.ok(rewritten.item, `${item.family} produced no rewritten item`)

        // Rewritten item must strictly decode against BackupConfigObject (including recomputed sourceId)
        Schema.decodeUnknownSync(BackupConfigObject)(rewritten.item)
        assert.equal(rewritten.item.sourceId, backupConfigIdentity(rewritten.item))

        const rewrittenJson = JSON.stringify(rewritten.item)
        for (const sourceId of allSourceIds)
            assert.ok(!rewrittenJson.includes(sourceId), `${item.family} retained unmapped source ID ${sourceId}`)
    }
})

test("A follow keeps the role its alerts mention through its mapping and is copied without a role that has none", () => {
    const follows = allFamilySamples().filter((item) => ["youtube", "twitch", "feeds"].includes(item.family))
    assert.equal(follows.length, 3)
    for (const follow of follows) {
        assert.deepEqual(
            extractTemplateReferences(follow).roles.map((role) => role.id),
            [SRC_ROLE_1],
        )
        const mapped = rewriteTemplateConfig(follow, fullMapping, DST_OWNER)
        assert.equal((mapped.item!.value as { roleId?: string }).roleId, DST_ROLE_1)
        const without = rewriteTemplateConfig(follow, { roles: {}, channels: fullMapping.channels }, DST_OWNER)
        assert.deepEqual([without.leftOutRoles, without.missingRoles], [[SRC_ROLE_1], []])
        assert.equal(Object.hasOwn(without.item!.value, "roleId"), false)
    }
})

test("sanitizeTemplateConfig reports stripped personal fields and sets owner placeholders", () => {
    const items = allFamilySamples()
    const stripped = items.flatMap((item) => sanitizeTemplateConfig(item).stripped)
    assert.ok(stripped.includes("roles.reservations"))
    assert.ok(stripped.includes(`cleanupPolicy(${SRC_CHAN_TEXT}).ownerId`))
    assert.ok(stripped.includes(`cleanupPolicy(${SRC_CHAN_TEXT}).excludedAuthorIds`))
    assert.ok(stripped.includes(`cleanupPolicy(${SRC_CHAN_TEXT}).excludedMessageIds`))
    assert.ok(stripped.includes("metadata.routeOwners"))
    assert.ok(stripped.includes("access(rolepicker).allowUserIds"))
    assert.ok(stripped.includes("access(rolepicker).blockUserIds"))
    assert.ok(stripped.includes("alerts.expectedBotIds"))
    assert.ok(stripped.includes("alerts.expectedWebhookIds"))
    assert.ok(stripped.includes("antinuke.trustedIds"))

    const cleanupItem = items.find((i) => i.family === "cleanupPolicy")!
    const cleanSanitized = sanitizeTemplateConfig(cleanupItem).item
    assert.equal(cleanSanitized.family, "cleanupPolicy")
    assert.equal(cleanSanitized.value.ownerId, TEMPLATE_OWNER_PLACEHOLDER)
})

test("rewriteTemplateConfig detects mapping collisions across panel, leveling, rolepicker and temproles", () => {
    const collidingRoles = {
        roles: { [SRC_ROLE_1]: DST_ROLE_1, [SRC_ROLE_2]: DST_ROLE_1, [SRC_ROLE_3]: DST_ROLE_3 },
        channels: {},
    }

    const panel = makeItem("panel", {
        name: "roles",
        kind: "reaction",
        enabled: true,
        exclusive: false,
        mappings: [
            { emoji: "1️⃣", roleId: SRC_ROLE_1, prerequisiteRoleIds: [], exclusionRoleIds: [] },
            { emoji: "2️⃣", roleId: SRC_ROLE_2, prerequisiteRoleIds: [], exclusionRoleIds: [] },
        ],
    })
    assert.ok(rewriteTemplateConfig(panel, collidingRoles).conflicts.length > 0)

    const rolepicker = makeItem("rolepicker", {
        enabled: true,
        menus: [
            { name: "alpha", mode: "single", roleIds: [SRC_ROLE_1] },
            { name: "beta", mode: "single", roleIds: [SRC_ROLE_2] },
        ],
    })
    assert.ok(rewriteTemplateConfig(rolepicker, collidingRoles).conflicts.length > 0)

    const leveling = makeItem("leveling", {
        enabled: true,
        xpPerMessage: 10,
        cooldownSeconds: 60,
        excludedChannelIds: [],
        excludedRoleIds: [],
        mappings: [
            { level: 1, roleId: SRC_ROLE_1 },
            { level: 2, roleId: SRC_ROLE_2 },
        ],
    })
    assert.ok(rewriteTemplateConfig(leveling, collidingRoles).conflicts.length > 0)

    const temproles = makeItem("temproles", {
        roles: [
            { roleId: SRC_ROLE_1, defaultSeconds: 300 },
            { roleId: SRC_ROLE_2, defaultSeconds: 600 },
        ],
    })
    assert.ok(rewriteTemplateConfig(temproles, collidingRoles).conflicts.length > 0)
})

test("matchTemplateCatalog applies 4-tier matching and refuses to guess ambiguous channels or roles", () => {
    const sourceServerId = "1514728169414852609"
    const targetServerId = "1576912625952882688"
    const template = {
        sourceServerId,
        roles: [
            { id: sourceServerId, name: "@everyone", isEveryone: true },
            { id: "11", name: "Moderator", isEveryone: false },
            { id: "12", name: "Member", isEveryone: false },
            { id: "13", name: "Color", isEveryone: false },
            { id: "14", name: "LegacyOnly", isEveryone: false },
        ],
        channels: [
            { id: "21", name: "general", type: 0, parentId: "20", parentName: "Community" },
            { id: "22", name: "logs", type: 0, parentId: "25", parentName: "Staff" },
            { id: "23", name: "chat", type: 0 },
            { id: "24", name: "Lounge", type: 2 },
        ],
    }
    const targetCatalog: TemplateTargetCatalog = {
        serverId: targetServerId,
        roles: [
            { id: targetServerId, name: "@everyone", isEveryone: true },
            { id: "91", name: "  moderator ", isEveryone: false },
            { id: "92", name: "ExplicitTarget", isEveryone: false },
            { id: "93", name: "Color", isEveryone: false },
            { id: "94", name: "color", isEveryone: false },
        ],
        channels: [
            { id: "80", name: "Community", type: 4 },
            { id: "85", name: "Staff", type: 4 },
            { id: "86", name: "Public", type: 4 },
            { id: "81", name: "general", type: 0, parentId: "80" },
            { id: "82", name: "logs", type: 0, parentId: "85" },
            { id: "83", name: "logs", type: 0, parentId: "86" },
            { id: "84", name: "chat", type: 0, parentId: "80" },
            { id: "87", name: "chat", type: 0, parentId: "86" },
            { id: "88", name: "Lounge", type: 0 }, // Wrong type: text instead of voice
        ],
    }

    const result = matchTemplateCatalog(template, targetCatalog, { roles: { "12": "92" } })
    assert.equal(result.suggestedMapping.roles[sourceServerId], targetServerId)
    assert.equal(result.suggestedMapping.roles["11"], "91")
    assert.equal(result.suggestedMapping.roles["12"], "92")
    assert.equal(result.suggestedMapping.roles["13"], undefined)
    assert.equal(result.roles.find((r) => r.sourceId === "13")?.status, "ambiguous")
    assert.equal(result.roles.find((r) => r.sourceId === "14")?.status, "unmapped")

    assert.equal(result.suggestedMapping.channels["21"], "81")
    // Two #logs channels exist, disambiguated by parent category "Staff"
    assert.equal(result.suggestedMapping.channels["22"], "82")
    assert.equal(result.channels.find((c) => c.sourceId === "22")?.reason, "name+category")
    // Two #chat channels without category context stay ambiguous
    assert.equal(result.suggestedMapping.channels["23"], undefined)
    assert.equal(result.channels.find((c) => c.sourceId === "23")?.status, "ambiguous")
    // Voice channel "Lounge" does not match text channel "Lounge"
    assert.equal(result.channels.find((c) => c.sourceId === "24")?.status, "unmapped")
})

test("parseIdMapJson handles clone staging-id-map format in both forward and inverted directions", () => {
    const stagingMap = {
        targetGuildId: "1576912625952882688",
        roleIdMap: {
            "1514728169414852609": "1576912625952882688",
            "1515374264927133696": "1576914046752403460",
        },
        channelIdMap: {
            "1515374267468886016": "1576916345927237633",
        },
    }

    // Forward: production -> staging
    const forward = parseIdMapJson(stagingMap, "1514728169414852609", "1576912625952882688")
    assert.equal(forward.inverted, false)
    assert.equal(forward.roles["1515374264927133696"], "1576914046752403460")
    assert.equal(forward.channels["1515374267468886016"], "1576916345927237633")

    // Inverted: staging -> production
    const reverse = parseIdMapJson(stagingMap, "1576912625952882688", "1514728169414852609")
    assert.equal(reverse.inverted, true)
    assert.equal(reverse.roles["1576914046752403460"], "1515374264927133696")
    assert.equal(reverse.channels["1576916345927237633"], "1515374267468886016")
})

test("orderTemplateItems places prerequisites before dependents and SettingsTemplateFile validates cleanly", () => {
    const samples = allFamilySamples()
    const reversed = [...samples].reverse()
    const ordered = orderTemplateItems(reversed)
    const idx = (family: BackupConfigFamily) => ordered.findIndex((item) => item.family === family)

    assert.ok(idx("moderation") < idx("roles"))
    assert.ok(idx("roles") < idx("onboarding"))
    assert.ok(idx("panel") < idx("onboarding"))
    assert.ok(idx("rolepicker") < idx("onboarding"))
    assert.ok(idx("voiceGenerator") < idx("lfg"))

    const refs = extractAllTemplateReferences(ordered.map((item) => sanitizeTemplateConfig(item).item))
    assert.ok(refs.roles.length >= 4)
    assert.ok(refs.channels.length >= 5)

    const templateFile = Schema.decodeUnknownSync(SettingsTemplateFile)({
        format: SETTINGS_TEMPLATE_FORMAT,
        version: SETTINGS_TEMPLATE_VERSION,
        exportedAt: 1700000000000,
        sourceServerId: "1514728169414852609",
        sourceServerName: "Staging",
        roles: [
            { id: SRC_ROLE_1, name: "Mod", isEveryone: false },
            { id: SRC_ROLE_2, name: "Helper", isEveryone: false },
        ],
        channels: [
            { id: SRC_CHAN_TEXT, name: "general", type: 0 },
            { id: SRC_CHAN_CAT, name: "Tickets", type: 4 },
        ],
        items: ordered.map((item) => sanitizeTemplateConfig(item).item),
        stripped: ["roles.reservations"],
    })
    assert.equal(templateFile.items.length, backupConfigFamilies.length)
})

test("extractTemplateReferences flags safeRole, staff, listed and channel kinds accurately", () => {
    const items = allFamilySamples()
    const modRefs = extractTemplateReferences(items.find((i) => i.family === "moderation")!)
    assert.equal(modRefs.roles.find((r) => r.id === SRC_ROLE_1)?.staff, true)
    assert.equal(modRefs.roles.find((r) => r.id === SRC_ROLE_3)?.listed, true)

    const voiceRefs = extractTemplateReferences(items.find((i) => i.family === "voiceGenerator")!)
    assert.equal(voiceRefs.channels.find((c) => c.id === SRC_CHAN_VOICE)?.kind, "voice")
    assert.equal(voiceRefs.channels.find((c) => c.id === SRC_CHAN_CAT)?.kind, "category")

    const helpRefs = extractTemplateReferences(items.find((i) => i.family === "helpdesk")!)
    assert.equal(helpRefs.channels.find((c) => c.id === SRC_CHAN_FORUM)?.kind, "forum")
    assert.equal(helpRefs.channels.find((c) => c.id === SRC_CHAN_TEXT)?.kind, "text")
})
