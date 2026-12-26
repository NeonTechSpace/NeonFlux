import assert from "node:assert/strict"
import { test } from "node:test"
import type { ComponentType } from "react"
import type { DashboardConfigurationDataMap, DashboardConfigurationFamily } from "@neonflux/backend/dashboard-contracts"
import { BoardSettings } from "../src/board-settings.tsx"
import { CleanupSettings } from "../src/cleanup-settings.tsx"
import { LevelingSettings } from "../src/community-settings.tsx"
import type { ConfigSectionProps } from "../src/configuration-form.tsx"
import { ReportSettings } from "../src/report-settings.tsx"
import { ResponseSettings } from "../src/response-settings.tsx"
import { RolePickerSettings } from "../src/role-picker-settings.tsx"
import { SafetySettings } from "../src/safety-settings.tsx"
import { ProfileSettings, ShowcaseSettings } from "../src/showcase-settings.tsx"
import { StickySettings } from "../src/sticky-settings.tsx"
import { VoiceSettings } from "../src/voice-settings.tsx"
import { act, cleanup, fireEvent, openAll, setup } from "./play-harness.ts"

const access = { allowRoleIds: [], blockRoleIds: [], allowUserIds: [], blockUserIds: [] }
const moderation: DashboardConfigurationDataMap["moderation"] = {
    settings: {
        manualModerationEnabled: true,
        appealsEnabled: true,
        staffRoleIds: { moderation: [], cases: [], automod: [], security: [], appeals: [] },
        logChannelId: null,
        automodEnabled: true,
        automodMode: "dry-run",
        automodBotMessagesEnabled: false,
        securityEnabled: true,
        securityMode: "dry-run",
        joinEnabled: false,
        joinThreshold: 5,
        joinWindowSeconds: 10,
        joinDefcon2: false,
        honeypotEnabled: false,
        honeypotChannelIds: [],
        watchlistEnabled: false,
        defcon: 3,
        reportChannelId: null,
        reportHourlyLimit: 5,
    },
    privateDataRoleId: null,
    rules: [
        {
            name: "uploads",
            type: "attachments",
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
    ],
    watchlist: [],
}
type Page = { name: string; open: () => ReturnType<typeof setup>["ui"] }
const page = <F extends DashboardConfigurationFamily>(
    name: string,
    Component: ComponentType<ConfigSectionProps<F>>,
    family: F,
    data: DashboardConfigurationDataMap[F],
): Page => ({ name, open: () => setup(Component, family, data, {}, true).ui as ReturnType<Page["open"]> })
const pages = [
    page("Moderation", SafetySettings, "moderation", moderation),
    page("Reports", ReportSettings, "moderation", moderation),
    page("Cleanup", CleanupSettings, "cleanup", {
        settings: { enabled: true, revision: 2, policies: 1, receipts: 0 },
        policies: [
            {
                channelId: "123",
                revision: 4,
                enabled: false,
                ageMs: 86400000,
                ownerId: "99",
                excludedAuthorIds: ["55"],
                excludedMessageIds: ["321"],
                nextCheckAt: 1,
            },
        ],
    } as unknown as DashboardConfigurationDataMap["cleanup"]),
    page("Role picker", RolePickerSettings, "rolepicker", {
        settings: { enabled: true, menus: [{ name: "games", mode: "multi", roleIds: ["55"] }] },
        access,
    } as DashboardConfigurationDataMap["rolepicker"]),
    page("Commands", ResponseSettings, "responses", {
        settings: { customEnabled: true, autoEnabled: true },
        definitions: [
            {
                name: "hello",
                kind: "auto",
                trigger: { match: "contains", text: "hello" },
                reply: { type: "text", text: "Hi" },
                enabled: true,
                channelIds: [],
                roleIds: [],
                cooldownSeconds: 0,
                priority: 0,
                createdAt: 1,
                updatedAt: 1,
            },
        ],
    } as unknown as DashboardConfigurationDataMap["responses"]),
    page("Sticky messages", StickySettings, "sticky", {
        stickies: [
            {
                channelId: "123",
                content: "Read the rules",
                intervalSeconds: 30,
                messageId: "900",
                revision: 2,
                updatedAt: 1,
            },
        ],
    } as DashboardConfigurationDataMap["sticky"]),
    page("Levels", LevelingSettings, "leveling", {
        settings: {
            enabled: true,
            xpPerMessage: 10,
            cooldownSeconds: 60,
            excludedChannelIds: [],
            excludedRoleIds: [],
            revision: 2,
            mappingRevision: 4,
            scoreEpoch: 1,
            mappings: [{ level: 5, roleId: "55" }],
        },
    }),
    page("Boards", BoardSettings, "boards", {
        enabled: true,
        boards: [
            {
                name: "stars",
                emoji: "⭐",
                channelId: "123",
                threshold: 3,
                selfReactions: false,
                bots: false,
                ignoredChannelIds: [],
                posted: 2,
                createdAt: 1,
            },
        ],
    }),
    page("Voice rooms", VoiceSettings, "voice", {
        generators: [
            {
                channelId: "501",
                categoryId: null,
                template: "{owner}'s room",
                userLimit: null,
                region: null,
                revision: 3,
                createdAt: 1,
                updatedAt: 2,
            },
        ],
        rooms: 0,
    }),
    page("Showcases", ShowcaseSettings, "showcase", {
        settings: { enabled: true, channelId: "123", maxPerMember: null, intervalMinutes: null },
        access,
    } as DashboardConfigurationDataMap["showcase"]),
    page("Profiles", ProfileSettings, "profile", {
        settings: { enabled: true, cooldownSeconds: null },
        access,
    } as DashboardConfigurationDataMap["profile"]),
]

test("The list of unsaved changes says every choice in the words of its page", async () => {
    // Stored values are JSON, lower case names such as dry-run, names in one word such as dryRun, or long numbers
    const raw = /^[[{"]|^[a-z]+(-[a-z]+)*$|[a-z][A-Z]|\d{5,}/
    for (const { name, open } of pages) {
        const ui = open()
        await openAll(ui)
        const groups = new Map<string, HTMLInputElement>()
        for (const radio of ui.container.querySelectorAll<HTMLInputElement>('input[type="radio"]:not(:disabled)'))
            if (!radio.checked && !groups.has(radio.name)) groups.set(radio.name, radio)
        for (const radio of groups.values()) fireEvent.click(radio)
        for (const select of ui.container.querySelectorAll<HTMLSelectElement>("select:not(:disabled)")) {
            const other = [...select.options].find((option) => !option.selected && option.value !== "other")
            if (other) fireEvent.change(select, { target: { value: other.value } })
        }
        const bar = ui.container.querySelector(".save-bar-text")
        assert.ok(bar, `${name}: something changed`)
        await act(async () => {
            fireEvent.click(bar)
        })
        const said = [...ui.container.querySelectorAll(".save-review li")].map((line) =>
            [...line.children].map((part) => part.textContent ?? ""),
        )
        assert.ok(said.length > 0, name)
        for (const [field, ...values] of said)
            for (const value of values) assert.doesNotMatch(value, raw, `${name}, ${field}`)
        cleanup()
        window.sessionStorage.clear()
    }
})
