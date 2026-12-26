import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import { getFunctionName } from "convex/server"
import type { ConvexReactClient } from "convex/react"
import type { DashboardConfigurationDataMap } from "@neonflux/backend/dashboard-contracts"
import { defaultJailSettings } from "@neonflux/contracts/jail"
import { defaultRightsSettings } from "@neonflux/contracts/rights"
import { metadataCategories } from "@neonflux/contracts/metadata-logs"
import { taskTargets, type SectionId } from "../src/dashboard-location.ts"
import { ServerDashboard } from "../src/dashboard.tsx"
import { preloadSections } from "../src/dashboard-sections.tsx"
import { setupSteps } from "../src/overview.tsx"

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost:3000" })
for (const [name, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
}))
    Object.defineProperty(globalThis, name, { value, configurable: true })
dom.window.scrollTo = () => {}
const { render, cleanup, act } = await import("@testing-library/react")
await preloadSections()
afterEach(() => {
    cleanup()
    window.sessionStorage.clear()
})

const route = { revision: 1, enabled: false, timing: "join" as const }
/** Every feature the links lead to, on but without anything set up */
const data = {
    responses: { settings: { customEnabled: true, autoEnabled: true }, definitions: [] },
    moderation: {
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
        },
        privateDataRoleId: null,
        rules: [],
        watchlist: [],
    },
    greetings: {
        settings: { claimsPerMinute: 10, retentionDays: 180, routes: { welcome: route, dm: route, goodbye: route } },
    },
    tickets: { settings: { enabled: true, retentionDays: 30 }, categories: [] },
    suggestions: {
        settings: {
            enabled: true,
            revision: 1,
            suggestions: 0,
            voters: 0,
            staffReceipts: 0,
            memberReceipts: 0,
            dirty: 0,
            blocked: 0,
        },
    },
    cleanup: { settings: { enabled: true, revision: 1, policies: 0, receipts: 0 }, policies: [] },
    schedules: { settings: { enabled: true, revision: 1 }, schedules: [] },
    rolepicker: {
        settings: { enabled: true, menus: [] },
        access: { allowRoleIds: [], blockRoleIds: [], allowUserIds: [], blockUserIds: [] },
    },
    lfg: {
        settings: {
            enabled: true,
            channelId: null,
            generatorChannelId: null,
            expiryMinutes: 60,
            maxSize: 10,
            memberGroups: 1,
            serverGroups: 20,
        },
        generators: [],
        open: 0,
    },
    jail: { settings: defaultJailSettings(), jailed: [] },
    rights: { settings: defaultRightsSettings(), suspendedCount: 0 },
    nickname: { settings: { nickname: null, revision: 0, result: null } },
} as unknown as Partial<DashboardConfigurationDataMap>
const views: Record<string, unknown> = {
    "dashboardViews:general": { serverId: "2", prefix: "!", replyStyle: "embed", revision: 0 },
    "dashboardViews:roles": {
        serverId: "2",
        general: { prefix: "!" },
        roles: {
            revision: 0,
            settings: { panelsEnabled: true, autoroleIds: [], humansOnly: true, revision: 1 },
            panels: [],
            jobs: [],
        },
    },
    "dashboardViews:templates": { serverId: "2", templates: [], cursor: null },
    "dashboardMetadata:snapshot": {
        serverId: "2",
        settings: {
            enabled: true,
            revision: 1,
            configRevision: 1,
            routes: metadataCategories.map((category) => ({ category, revision: 1, enabled: false })),
            eventRoutes: [],
            allChannels: true,
            webhookPosts: false,
            messageChannelIds: [],
            excludedChannelIds: [],
            retained: 0,
            capacity: 10000,
            retentionMs: 2592000000,
            suppressed: 0,
        },
        jobs: [],
    },
    "dashboardPresence:list": [],
}
const client = {
    connectionState: () => ({ isWebSocketConnected: true }),
    subscribeToConnectionState: () => () => {},
    action: () => new Promise(() => {}),
    mutation: () => new Promise(() => {}),
    query: () => new Promise(() => {}),
    watchQuery: (ref: unknown, { family }: { family?: keyof DashboardConfigurationDataMap }) => ({
        localQueryResult: () =>
            family
                ? { family, serverId: "2", configRevision: 1, jobs: [], data: data[family] }
                : views[getFunctionName(ref as never)],
        onUpdate: () => () => {},
    }),
} as unknown as ConvexReactClient

test("Every link from Home and the search to a form opens its page at that form", async () => {
    const links = [
        ...Object.values(setupSteps).flatMap(([, section, form]) => (section && form ? [[section, form]] : [])),
        ...Object.entries(taskTargets).flatMap(([section, forms]) =>
            Object.values(forms).map((form) => [section, `form-${form}`]),
        ),
    ]
    assert.ok(links.length > 20)
    const lost: string[] = []
    for (const [section, target] of new Map(
        links.map((link) => [link.join("#"), link as [SectionId, string]]),
    ).values()) {
        render(
            createElement(ServerDashboard, {
                session: {
                    sessionToken: "synthetic-session",
                    convexUrl: "https://synthetic.invalid",
                    expiresAt: 1,
                    user: { id: "1", name: "Synthetic user" },
                    mode: "single",
                    servers: [{ id: "2", name: "Synthetic server", icon: null }],
                },
                client,
                accessAvailable: true,
                location: { section, target },
                navigate: () => {},
            }),
        )
        await act(async () => {})
        const form = document.activeElement
        if (form?.id !== target || form.closest("details:not([open])")) lost.push(`${section}#${target}`)
        cleanup()
    }
    assert.deepEqual(lost, [])
})
