import assert from "node:assert/strict"
import { afterEach, mock, test } from "node:test"
import { JSDOM } from "jsdom"
import { StrictMode, createElement, type ReactElement } from "react"
import { getFunctionName } from "convex/server"
import type { ConvexReactClient } from "convex/react"
import { DashboardOverviewSection } from "@neonflux/contracts/setup"
import type {
    DashboardConfigurationSnapshot,
    DashboardMemberFeature,
    DashboardOverview,
    DashboardRolesView,
    DashboardSetupCheck,
} from "@neonflux/backend/dashboard-contracts"
import type { WebSession } from "../src/dashboard-api.ts"
import { areas, dashboardLocationFromPath, placeOf, searchSections, sectionNames } from "../src/dashboard-location.ts"
import { Dashboard, ManagedDashboard, ServerDashboard, dashboardHref, dashboardSearch } from "../src/dashboard.tsx"
import { MotionToggle, useMotionEnabled, useMotionPreference } from "../src/motion-preference.tsx"
import type { DashboardLocation, NavigateOptions } from "../src/dashboard.tsx"
import { navigation, preloadSections } from "../src/dashboard-sections.tsx"
import type { SectionId } from "../src/dashboard-sections.tsx"
import { SearchPicker } from "../src/search-picker.tsx"
import { AccountContext } from "../src/shell.tsx"
import { parseSearch, stringifySearch } from "../src/search-params.ts"
import { ConfigForm } from "../src/configuration-form.tsx"
import { useLiveQuery } from "../src/live-query.ts"
import { CATALOG_CACHE_PREFIX } from "../src/catalog.tsx"
import { hasTemporaryDraft, writeDraft } from "../src/drafts.ts"
import { dashboardApi } from "../src/dashboard-api.ts"

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost:3000" })
for (const [name, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
}))
    Object.defineProperty(globalThis, name, { value, configurable: true })
dom.window.scrollTo = () => {}
const { render, fireEvent, cleanup, act, within, waitFor } = await import("@testing-library/react")
// Section code loads on first use. Loading it up front lets each render show its section at once
await preloadSections()
afterEach(() => {
    cleanup()
    window.sessionStorage.clear()
    window.localStorage.clear()
    setupCheck = null
    memberFeatures = []
    overviewSections = defaultOverviewSections
    overviewConfigured = undefined
})

const servers = [
    {
        id: "2",
        name: "Synthetic Alpha",
        icon: "https://fluxerusercontent.com/icons/2/abc.webp?size=128&animated=false",
    },
    { id: "3", name: "Synthetic beta", icon: null },
]
function roles(serverId: string): DashboardRolesView {
    return {
        serverId,
        general: { prefix: "!" },
        roles: {
            revision: 0,
            settings: {
                panelsEnabled: false,
                verificationEnabled: false,
                autoroleEnabled: false,
                humansOnly: true,
                autoroleIds: [],
                revision: 1,
            },
            panels: [],
            jobs: [],
        },
    }
}
function nickname(serverId: string): DashboardConfigurationSnapshot {
    return {
        family: "nickname",
        serverId,
        configRevision: 0,
        data: { settings: { nickname: null, revision: 0, result: null } },
        jobs: [],
    }
}
const defaultOverviewSections: DashboardOverview["sections"] = [
    { id: "custom", state: "setup" },
    { id: "moderation", state: "on" },
    { id: "cleanup", state: "off" },
]
let overviewSections: DashboardOverview["sections"] = defaultOverviewSections
let overviewConfigured: boolean | undefined = undefined
const overview = (serverId: string): DashboardOverview => ({
    serverId,
    sections: overviewSections,
    ...(overviewConfigured !== undefined ? { configured: overviewConfigured } : {}),
})
// Views the sections render. Other configuration families stay loading, which is enough to count their subscriptions
let setupCheck: DashboardSetupCheck | null = null
let memberFeatures: DashboardMemberFeature[] = []
function result(name: string, args: { serverId: string; family?: string }) {
    switch (name) {
        case "setupCheck:view":
            return setupCheck
        case "dashboard:memberFeatureList":
            return memberFeatures
        case "dashboardViews:overview":
            return overview(args.serverId)
        case "dashboardViews:general":
            return { serverId: args.serverId, prefix: "!", replyStyle: "embed", revision: 0 }
        case "dashboardViews:roles":
            return roles(args.serverId)
        case "dashboardViews:messages":
            return { serverId: args.serverId, jobs: [] }
        case "dashboardViews:templates":
            return { serverId: args.serverId, templates: [], cursor: null }
        case "dashboardConfiguration:snapshot":
            if (args.family === "alerts")
                return {
                    family: "alerts",
                    serverId: args.serverId,
                    configRevision: 1,
                    jobs: [],
                    data: {
                        settings: {
                            invites: false,
                            bots: false,
                            webhooks: false,
                            privileges: false,
                            impersonation: false,
                            kickBots: false,
                            deleteWebhooks: false,
                            removePermissions: false,
                            expectedBotIds: [],
                            expectedWebhookIds: [],
                        },
                        invites: null,
                    },
                }
            return args.family === "nickname" ? nickname(args.serverId) : undefined
        case "dashboardPresence:list":
            return []
        case "dashboardCatalog:view":
            return {
                serverId: args.serverId,
                state: "done",
                requestedAt: Date.now(),
                expiresAt: Date.now() + 120000,
                checkedAt: Date.now(),
                catalog: { serverId: args.serverId, channels: [], roles: [] },
            }
    }
}
function harness(
    mode: WebSession["mode"],
    list = servers,
    extra: Partial<WebSession> = {},
    refreshSession?: () => void,
    routing?: {
        location: DashboardLocation
        navigate: (location: DashboardLocation, options?: NavigateOptions) => void
    },
    around: (page: ReactElement) => ReactElement = (page) => page,
) {
    const watched: string[] = [],
        active = new Map<number, string>(),
        mutations: string[] = [],
        saves = { open: 0, most: 0, sent: [] as string[] }
    let next = 0
    const client = {
        connectionState: () => ({ isWebSocketConnected: true }),
        subscribeToConnectionState: () => () => {},
        action: async (_ref: unknown, args: { family?: string; operation?: { alert: string } }) => {
            if (args.family !== "alerts") return new Promise(() => {})
            saves.open++
            saves.most = Math.max(saves.most, saves.open)
            saves.sent.push(args.operation!.alert)
            await new Promise((resolve) => setTimeout(resolve, 1))
            saves.open--
            if (args.operation?.alert === "bots") throw new Error("Rejected")
            return { applied: true, revision: 1 }
        },
        mutation: async (ref: unknown, args: { serverId: string }) => {
            mutations.push(`${getFunctionName(ref as never)}:${args.serverId}`)
            return null
        },
        watchQuery: (ref: unknown, args: { serverId: string; family?: string }) => {
            const name = getFunctionName(ref as never),
                label = `${name}:${args.serverId}${args.family ? `:${args.family}` : ""}`
            watched.push(label)
            return {
                localQueryResult: () => result(name, args),
                onUpdate: () => {
                    const id = ++next
                    active.set(id, label)
                    return () => {
                        active.delete(id)
                    }
                },
            }
        },
    } as unknown as ConvexReactClient
    const session: WebSession = {
        sessionToken: "synthetic-session",
        convexUrl: "https://synthetic.invalid",
        expiresAt: 1,
        user: { id: "1", name: "Synthetic user" },
        mode,
        servers: list,
        ...extra,
    }
    const props = { session, client, accessAvailable: true, ...(refreshSession ? { refreshSession } : {}), ...routing }
    const ui = render(around(createElement(ServerDashboard, props)))
    return {
        ui,
        watched,
        mutations,
        saves,
        live: () => [...active.values()].sort(),
        rerender: (routing: {
            location: DashboardLocation
            navigate: (location: DashboardLocation, options?: NavigateOptions) => void
        }) => ui.rerender(createElement(ServerDashboard, { ...props, ...routing })),
        rerenderSession: (change: Partial<WebSession>) =>
            ui.rerender(createElement(ServerDashboard, { ...props, session: { ...session, ...change } })),
    }
}
const areaNav = (ui: ReturnType<typeof render>) => within(ui.getByRole("navigation", { name: "Areas" }))
const areaLink = (ui: ReturnType<typeof render>, name: string) =>
    areaNav(ui).getByRole("link", { name: new RegExp(`^${name}`) })
const click = (element: Element, init?: object) =>
    act(async () => {
        fireEvent.click(element, init)
    })
/** Walks to a section the way a person does: its area, its feature, and its tab when the feature has several */
async function visit(ui: ReturnType<typeof render>, id: SectionId) {
    const place = placeOf(id)
    if (!place) return click(areaLink(ui, "Home"))
    await click(areaLink(ui, place.area.name))
    await click(within(ui.getByRole("heading", { level: 2, name: place.feature.name })).getByRole("link"))
    if (place.feature.tabs[0]![0] !== id) await click(tab(ui, id))
}
const tabs = (ui: ReturnType<typeof render>) => within(ui.getByRole("navigation", { name: / pages$/ }))
const tab = (ui: ReturnType<typeof render>, id: SectionId) =>
    tabs(ui)
        .getAllByRole("link")
        .find((link) => link.getAttribute("title") === sectionNames[id])!
/** Whether a section is the open one, read from the page's heading and its current tab */
function isOpen(ui: ReturnType<typeof render>, id: SectionId): boolean {
    const place = placeOf(id)
    if (!place) return areaLink(ui, "Home").getAttribute("aria-current") === "page"
    return (
        ui.queryByRole("heading", { level: 1, name: place.feature.name }) !== null &&
        (place.feature.tabs.length === 1 || tab(ui, id).getAttribute("aria-current") === "page")
    )
}
const switchServer = (ui: ReturnType<typeof render>) => ui.getByRole("button", { name: /Switch server$/ })
const saveBar = (ui: ReturnType<typeof render>) => within(ui.getByRole("complementary", { name: "Unsaved changes" }))

test("Multi-server mode opens on a server picker, a server opens on its home, and the server button switches back", async () => {
    const { ui, watched, live } = harness("multi")
    assert.ok(ui.getByRole("heading", { name: "Choose a server" }))
    assert.deepEqual(watched, [])
    assert.ok(ui.queryByRole("navigation", { name: "Areas" }) === null)
    const alpha = ui.getByRole("link", { name: "Configure Synthetic Alpha" }),
        beta = ui.getByRole("link", { name: "Configure Synthetic beta" })
    assert.equal(alpha.getAttribute("href"), "/servers/2")
    assert.equal(beta.getAttribute("href"), "/servers/3")
    assert.equal(alpha.querySelector("img")?.getAttribute("src"), servers[0]!.icon)
    assert.ok(beta.querySelector("img") === null)
    assert.equal(beta.querySelector(".initials")?.textContent, "SB")
    await click(beta)
    assert.ok(isOpen(ui, "overview"))
    assert.ok(within(switchServer(ui)).getByText("Synthetic beta"))
    assert.deepEqual(live(), ["dashboardViews:overview:3", "setupCheck:view:3"])
    await visit(ui, "general")
    assert.ok(isOpen(ui, "general"))
    assert.ok(ui.getByRole("textbox", { name: /^(?:Command p|P)refix/ }))
    assert.deepEqual(live(), [
        "dashboardConfiguration:snapshot:3:nickname",
        "dashboardPresence:list:3",
        "dashboardViews:general:3",
    ])
    await click(switchServer(ui))
    assert.ok(ui.getByRole("heading", { name: "Choose a server" }))
    assert.deepEqual(live(), [])
})
test("An area page lists every feature with its state and leads to each of its parts", async () => {
    overviewSections = [
        { id: "antinuke", state: "setup" },
        { id: "alerts", state: "on" },
        { id: "logs", state: "on" },
        { id: "cleanup", state: "off" },
    ]
    const { ui, live } = harness("single", servers.slice(0, 1))
    await click(areaLink(ui, "Protect"))
    assert.ok(ui.getByRole("heading", { level: 1, name: "Protect" }))
    assert.deepEqual(live(), ["dashboardViews:overview:2"])
    const row = (name: string) => within(ui.getByRole("heading", { level: 2, name }).closest("li")!)
    // A part that waits for setup counts more than one that runs
    assert.ok(row("Raid protection").getByText("Needs setup"))
    assert.ok(row("Logs").getByText("On"))
    assert.ok(row("Cleanup").getByText("Off"))
    assert.equal(row("Moderation").queryByText(/^(?:On|Off|Needs setup)$/), null, "an unknown state shows none")
    const parts = within(ui.getByRole("list", { name: "Parts of Raid protection" })).getAllByRole("link")
    assert.deepEqual(
        parts.map((link) => link.getAttribute("href")),
        ["/antinuke", "/lockdown", "/alerts", "/jail"],
    )
    await click(parts[2]!)
    assert.ok(isOpen(ui, "alerts"))
    // The features next to it stay one click away
    await click(within(ui.getByRole("navigation", { name: "Protect features" })).getByRole("link", { name: "Logs" }))
    assert.ok(isOpen(ui, "logs"))
})
test("Sections that print DM commands learn from the session mode whether to name the server", async () => {
    for (const mode of ["single", "multi"] as const) {
        const { ui } = harness(mode)
        if (mode === "multi") await click(ui.getByRole("link", { name: "Configure Synthetic Alpha" }))
        await visit(ui, "export")
        const command = await ui.findByText(mode === "multi" ? `!export --server ${servers[0]!.id}` : "!export")
        assert.equal(command.tagName, "CODE")
        cleanup()
    }
})
test("Only the open section keeps live subscriptions, whichever sections were opened before", async () => {
    const { ui, live } = harness("single", servers.slice(0, 1))
    const most = new Map<string, number>()
    for (const [, items] of navigation)
        for (const [id] of items) {
            await visit(ui, id)
            assert.ok(isOpen(ui, id), id)
            most.set(id, live().length)
            assert.ok(
                live().every((label) => !label.startsWith("dashboardViews:overview")),
                `${id} leaves the overview unsubscribed`,
            )
        }
    assert.equal(most.size, navigation.flatMap(([, items]) => items).length)
    assert.ok(
        Math.max(...most.values()) <= 4,
        `at most four live queries per section (its own, saved messages, the prefix and who else edits), found ${JSON.stringify(Object.fromEntries(most))}`,
    )
    await visit(ui, "reaction")
    assert.deepEqual(live(), ["dashboardPresence:list:2", "dashboardViews:roles:2"])
})
test("Section and area links come from the address, keep the browser's own handling for modified clicks and ignore unknown values", async () => {
    const moves: DashboardLocation[] = []
    const navigate = (location: DashboardLocation) => {
        moves.push(location)
    }
    const { ui, rerender } = harness("multi", servers, {}, undefined, {
        location: { server: "3", section: "rolepicker" },
        navigate,
    })
    assert.ok(isOpen(ui, "rolepicker"))
    assert.equal(areaLink(ui, "Welcome").getAttribute("aria-current"), "page")
    assert.equal(areaLink(ui, "Play").getAttribute("href"), "/servers/3/play")
    assert.equal(areaLink(ui, "Home").getAttribute("href"), "/servers/3")
    assert.equal(tab(ui, "autorole").getAttribute("href"), "/servers/3/autorole")
    fireEvent.click(tab(ui, "autorole"))
    assert.equal(moves[0]?.section, "autorole")
    assert.equal(moves[0]?.server, "3")
    fireEvent.click(areaLink(ui, "Play"), { ctrlKey: true })
    assert.equal(moves.length, 1)
    fireEvent.click(areaLink(ui, "Play"))
    assert.deepEqual([moves[1]?.server, moves[1]?.area, moves[1]?.section], ["3", "play", undefined])
    rerender({ location: { server: "3", area: "play" }, navigate })
    assert.ok(ui.getByRole("heading", { level: 1, name: "Play" }))
    rerender({ location: { server: "99" }, navigate })
    assert.ok(ui.getByText(/The server in this link is not available to you/))
    assert.ok(ui.getByRole("heading", { name: "Choose a server" }))
    assert.deepEqual(dashboardSearch({ server: "3", section: "logs" }), { server: "3", section: "logs" })
    assert.deepEqual(dashboardSearch({ server: "x", section: "unknown" }), { server: undefined, section: undefined })
    assert.equal(dashboardHref({ section: "overview" as SectionId }), "/")
    assert.equal(dashboardHref({ section: "logs" as SectionId }), "/logs")
    assert.equal(dashboardHref({ section: "logs", area: "play" }), "/logs", "a section wins over an area")
})
test("Server links use clean paths and keep IDs too long for a number, as the bot and sign-in write them", () => {
    const id = "1546006414139338753",
        href = dashboardHref({ server: id, section: "general" as SectionId })
    assert.equal(href, `/servers/${id}/general`)
    assert.equal(dashboardHref({ server: id }), `/servers/${id}`)
    assert.deepEqual(dashboardLocationFromPath(href), { server: id, section: "general" })
    assert.deepEqual(dashboardLocationFromPath(`/servers/${id}`), { server: id })
    assert.deepEqual(dashboardLocationFromPath("/logs"), { section: "logs" })
    for (const { id: area } of areas) {
        assert.deepEqual(dashboardLocationFromPath(dashboardHref({ area })), { area })
        assert.deepEqual(dashboardLocationFromPath(dashboardHref({ server: id, area })), { server: id, area })
    }
    assert.equal(dashboardLocationFromPath("/servers/not-an-id"), undefined)
    assert.equal(dashboardLocationFromPath("/unknown"), undefined)
    assert.deepEqual(dashboardSearch(parseSearch(`?server=${id}&section=general`)), { server: id, section: "general" })
    assert.deepEqual(dashboardSearch(parseSearch("?server=123")), { server: "123", section: undefined })
    assert.equal(stringifySearch({ server: id, section: undefined }), `?server=${id}`)
    assert.equal(stringifySearch({}), "")
})
const invite = "https://fluxer.com/oauth2/authorize?client_id=30&scope=bot&permissions=9008694797888758"
test("Multi-server mode offers the bot invite after the servers and in the empty state, and single mode never does", () => {
    const picker = harness("multi", servers, { inviteUrl: invite }).ui
    const cards = picker.getAllByRole("listitem")
    const add = picker.getByRole("link", { name: /Add NeonFlux to a server/ })
    assert.equal(add.getAttribute("href"), invite)
    assert.equal(add.getAttribute("target"), "_blank")
    assert.equal(cards.at(-1)?.contains(add), true)
    cleanup()
    const empty = harness("multi", [], { inviteUrl: invite }).ui
    assert.ok(empty.getByRole("heading", { name: "No servers to manage yet" }))
    assert.equal(empty.getByRole("link", { name: "Add NeonFlux to a server" }).getAttribute("href"), invite)
    cleanup()
    const single = harness("single", [], { inviteUrl: invite }).ui
    assert.ok(single.getByText(/Manage community permission in a server with NeonFlux/))
    assert.ok(single.queryByRole("link", { name: /Add NeonFlux/ }) === null)
})
test("Coming back to the tab after opening the bot invitation reloads the server list once", () => {
    let refreshes = 0
    const { ui } = harness("multi", servers, { inviteUrl: invite }, () => {
        refreshes++
    })
    const add = ui.getByRole("link", { name: /Add NeonFlux to a server/ })
    add.addEventListener("click", (event) => event.preventDefault())
    fireEvent.click(add)
    fireEvent(window, new window.Event("focus"))
    fireEvent(window, new window.Event("focus"))
    assert.equal(refreshes, 1)
})
test("Single-server mode opens straight on its server without a picker or switch control", () => {
    const { ui, watched } = harness("single", servers.slice(0, 1))
    assert.ok(ui.queryByRole("heading", { name: "Choose a server" }) === null)
    assert.ok(ui.queryByRole("button", { name: /Switch server/ }) === null)
    assert.ok(ui.getByText("Synthetic Alpha"))
    assert.deepEqual(watched.sort(), ["dashboardViews:overview:2", "setupCheck:view:2"])
    assert.ok(ui.getByRole("heading", { level: 1, name: "One thing needs you" }))
})
test("A disabled picker closes its open result list", () => {
    const options = [{ id: "5", name: "general" }],
        props = { label: "Channel", options, value: [], onChange: () => {} }
    const ui = render(createElement(SearchPicker, props))
    fireEvent.focus(ui.getByRole("combobox"))
    assert.ok(ui.getByRole("listbox"))
    ui.rerender(createElement(SearchPicker, { ...props, disabled: true }))
    assert.ok(ui.queryByRole("listbox") === null)
    assert.equal(ui.getByRole("combobox").getAttribute("aria-expanded"), "false")
})
test("An unchanged save reuses its request ID only while the previous outcome is unknown", async () => {
    const ids: string[] = []
    const results: Array<() => never | { queued: false; conflict: true; revision: number }> = [
        () => {
            throw new Error("network")
        },
        () => ({ queued: false, conflict: true, revision: 0 }),
        () => ({ queued: false, conflict: true, revision: 0 }),
    ]
    const ui = render(
        createElement(ConfigForm<"leveling">, {
            title: "Leveling",
            description: "Synthetic",
            connected: true,
            snapshot: { revision: 0, values: { xp: "10" } },
            fields: (values, edit, disabled) =>
                createElement(
                    "label",
                    {},
                    "XP",
                    createElement("input", {
                        value: String(values.xp),
                        disabled,
                        onChange: (event) => edit("xp", (event.target as HTMLInputElement).value),
                    }),
                ),
            operation: (values) => ({
                type: "settings",
                expectedRevision: 1,
                patch: { xpPerMessage: Number(values.xp) },
            }),
            queue: async (_operation, _revision, requestId) => {
                ids.push(requestId)
                return results[ids.length - 1]!()
            },
        }),
    )
    fireEvent.change(ui.getByLabelText("XP"), { target: { value: "25" } })
    for (let attempt = 0; attempt < 3; attempt++)
        await act(async () => {
            fireEvent.submit(ui.getByLabelText("XP").closest("form")!)
        })
    assert.equal(ids.length, 3)
    assert.equal(ids[1], ids[0])
    assert.notEqual(ids[2], ids[1])
})

const prefix = (ui: ReturnType<typeof render>) =>
    ui.getByRole("textbox", { name: /^(?:Command p|P)refix/ }) as HTMLInputElement
test("An unsaved draft survives leaving its section and switching servers, is marked, and discarding it loads the current settings", async () => {
    const { ui } = harness("multi")
    await click(ui.getByRole("link", { name: "Configure Synthetic Alpha" }))
    await visit(ui, "general")
    fireEvent.change(prefix(ui), { target: { value: "$" } })
    await visit(ui, "custom")
    assert.ok(ui.getByRole("link", { name: "Run, unsaved changes" }))
    // The bar names what waits on other pages, and leads back to it
    assert.ok(saveBar(ui).getByText("Unsaved changes on 1 other page"))
    await click(switchServer(ui))
    await click(ui.getByRole("link", { name: "Configure Synthetic beta" }))
    assert.ok(isOpen(ui, "custom"))
    assert.equal(ui.queryByRole("complementary", { name: "Unsaved changes" }), null)
    await visit(ui, "general")
    assert.equal(prefix(ui).value, "!", "drafts belong to their server")
    await click(switchServer(ui))
    await click(ui.getByRole("link", { name: "Configure Synthetic Alpha" }))
    assert.ok(isOpen(ui, "general"))
    assert.equal(prefix(ui).value, "$")
    assert.ok(ui.getByText(/Your earlier changes to this form were restored/))
    await click(ui.getByRole("button", { name: "Discard draft" }))
    assert.equal(prefix(ui).value, "!")
    assert.ok(!ui.queryByText(/Your earlier changes to this form were restored/), "the note leaves with the draft")
    assert.ok(ui.queryByRole("link", { name: "Run, unsaved changes" }) === null)
    assert.deepEqual(
        Array.from({ length: window.sessionStorage.length }, (_, i) => window.sessionStorage.key(i)).filter((key) =>
            key?.startsWith("neonflux.draft."),
        ),
        [],
    )
})
test("The page's bar saves every changed form in turn, shows what changes, and discards only when asked twice", async () => {
    const { ui } = harness("single", servers.slice(0, 1))
    await visit(ui, "general")
    fireEvent.change(prefix(ui), { target: { value: "?" } })
    assert.ok(saveBar(ui).getByText("1 unsaved change"))
    fireEvent.click(saveBar(ui).getByRole("button", { name: /1 unsaved change/ }))
    const change = within(saveBar(ui).getByRole("listitem"))
    assert.ok(change.getByText("!"))
    assert.ok(change.getByText("?"))
    fireEvent.click(saveBar(ui).getByRole("button", { name: "Discard" }))
    assert.equal(prefix(ui).value, "?", "the first click only asks")
    fireEvent.click(saveBar(ui).getByRole("button", { name: "Really discard?" }))
    assert.equal(prefix(ui).value, "!")
    assert.equal(ui.queryByRole("complementary", { name: "Unsaved changes" }), null)
})
test("Another account signing in while a form has a draft opens a fresh form, and the draft is not stored for that account", async () => {
    const { ui, rerenderSession } = harness("single", servers.slice(0, 1))
    await visit(ui, "general")
    fireEvent.change(prefix(ui), { target: { value: "$" } })
    await act(async () => {
        rerenderSession({ user: { id: "9", name: "Another synthetic user" } })
    })
    assert.equal(prefix(ui).value, "!")
    const keys = Array.from({ length: window.sessionStorage.length }, (_, index) => window.sessionStorage.key(index)!)
    assert.ok(keys.length > 0 && keys.every((key) => !key.includes('["9"')), "only the first account keeps its draft")
})
test("Drafts belong to the signed-in user, stay bounded and end with sign-out", async () => {
    const first = harness("single", servers.slice(0, 1))
    await visit(first.ui, "general")
    fireEvent.change(prefix(first.ui), { target: { value: "$" } })
    cleanup()
    const other = harness("single", servers.slice(0, 1), { user: { id: "9", name: "Another synthetic user" } })
    await visit(other.ui, "general")
    assert.equal(prefix(other.ui).value, "!")
    cleanup()
    const { writeDraft, clearAllDrafts, MAX_DRAFTS } = await import("../src/drafts.ts")
    let now = 1_000
    mock.method(Date, "now", () => ++now)
    for (let index = 0; index < MAX_DRAFTS + 5; index++)
        writeDraft({ userId: "1", serverId: "2", section: "custom" }, `form ${index}`, { index })
    const savedKeys = () => Object.keys(window.sessionStorage).filter((key) => key.startsWith("neonflux.draft."))
    assert.equal(savedKeys().length, MAX_DRAFTS)
    assert.equal(
        window.sessionStorage.getItem(`neonflux.draft.v1:${JSON.stringify(["1", "2", "custom", "form 0"])}`),
        null,
        "the oldest draft goes first",
    )
    writeDraft({ userId: "1", serverId: "2", section: "custom" }, "large", { text: "x".repeat(200_000) })
    assert.equal(
        window.sessionStorage.getItem(`neonflux.draft.v1:${JSON.stringify(["1", "2", "custom", "large"])}`),
        null,
        "an oversized draft is not stored",
    )
    clearAllDrafts()
    assert.equal(savedKeys().length, 0)
    mock.restoreAll()
})
test("The overview asks the bot for a fresh permission check on open and on Check again, and shows each problem with its fix", async () => {
    setupCheck = {
        serverId: "2",
        state: "done",
        requestedAt: 1,
        checkedAt: 2,
        problems: [
            { kind: "permissions", feature: "moderation", permissions: ["KickMembers", "ManageGuild"] },
            { kind: "hierarchy", feature: "autorole", roles: [{ id: "40", name: "Member" }] },
        ],
    }
    const { ui, mutations } = harness("single", servers.slice(0, 1))
    assert.deepEqual(mutations, ["setupCheck:request:2"])
    const task = (title: string, text: string) =>
        assert.ok(within(ui.getByText(text).closest("li")!).getByText(title), title)
    task("Moderation", "Grant Kick members and Manage community to the NeonFlux role")
    task("Roles on joining", "Move the NeonFlux role above @Member")
    assert.ok(ui.getByRole("heading", { level: 1, name: "3 things need you" }), "two problems and one open setup")
    // Clicking Check again while the initial auto-check mutation is still in flight does not fire a duplicate
    fireEvent.click(ui.getByRole("button", { name: "Check again" }))
    assert.deepEqual(mutations, ["setupCheck:request:2"])
    await act(async () => {})
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Check again" }))
    })
    assert.deepEqual(mutations, ["setupCheck:request:2", "setupCheck:request:2"])
})
test("The overview shows the safety audit with each fix", () => {
    setupCheck = {
        serverId: "2",
        state: "done",
        requestedAt: 1,
        checkedAt: 2,
        problems: [
            { kind: "dangerous-role", role: { id: "2", name: "@everyone" }, permissions: ["BanMembers"] },
            {
                kind: "dangerous-role",
                role: { id: "41", name: "Member" },
                permissions: ["Administrator"],
                members: 120,
            },
            {
                kind: "staff-permissions",
                staffClass: "moderation",
                role: { id: "42", name: "Mods" },
                permissions: ["KickMembers", "BanMembers"],
            },
            { kind: "verification-bypass", features: ["autorole", "reaction"] },
        ],
    }
    const { ui } = harness("single", servers.slice(0, 1))
    fireEvent.click(ui.getByRole("button", { name: "Show all 5" }))
    assert.ok(ui.getByText("The everyone role gives Ban members to every member. Remove it from the everyone role"))
    assert.ok(
        ui.getByText(
            "@Member gives Administrator to 120 members. Remove it from the role, or keep it on a role only trusted staff hold",
        ),
    )
    assert.ok(
        ui.getByText(
            "The moderation staff role @Mods lacks Kick members and Ban members, so its members cannot run the !mod commands that need them. Grant them to the role, or choose other moderation staff roles in Moderation",
        ),
    )
    assert.ok(
        ui.getByText(
            /^Fluxer skips its verification level for members who have any role, so Roles on joining and Roles by reaction let members past it\. If you rely on the verification level/,
        ),
    )
})
test("A permission check the bot did not answer says so", () => {
    setupCheck = { serverId: "2", state: "failed", requestedAt: 1, problems: [] }
    const { ui } = harness("single", servers.slice(0, 1))
    assert.match(ui.getByRole("alert").textContent ?? "", /NeonFlux did not answer/)
})

test("Command palette opens with Cmd/Ctrl+K, searches sections and servers, and jumps on Enter", async () => {
    const { ui } = harness("multi")
    await act(async () => {
        fireEvent.click(ui.getByRole("link", { name: "Configure Synthetic Alpha" }))
    })
    await act(async () => {
        fireEvent.keyDown(window, { key: "k", ctrlKey: true })
    })
    const dialog = ui.getByRole("dialog", { name: "Command palette" })
    const input = within(dialog).getByRole("combobox", { name: "Jump to a section or server" })
    fireEvent.change(input, { target: { value: "audit" } })
    await act(async () => {
        fireEvent.keyDown(dialog, { key: "Enter" })
    })
    assert.ok(ui.queryByRole("dialog", { name: "Command palette" }) === null)
    assert.ok(isOpen(ui, "audit"))
    // Also jumps directly to another server in multi-server mode
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Search" }))
    })
    const serverDialog = ui.getByRole("dialog", { name: "Command palette" })
    // Pressing Enter on the Esc close button must not navigate to the highlighted option
    const closeBtn = within(serverDialog).getByRole("button", { name: "Close" })
    fireEvent.keyDown(closeBtn, { key: "Enter" })
    assert.ok(isOpen(ui, "audit"))
    fireEvent.change(within(serverDialog).getByRole("combobox", { name: "Jump to a section or server" }), {
        target: { value: "Synthetic beta" },
    })
    await act(async () => {
        fireEvent.keyDown(serverDialog, { key: "Enter" })
    })
    assert.ok(within(switchServer(ui)).getByText("Synthetic beta"))
})

test("Switching sessionToken in useLiveQuery immediately drops the previous account's data", () => {
    const fakeClient = {
        watchQuery(_query: unknown, args: { sessionToken: string }) {
            return {
                localQueryResult: () =>
                    args.sessionToken === "account-a" ? { secret: "Account A private case" } : undefined,
                onUpdate: () => () => {},
            }
        },
    } as unknown as ConvexReactClient
    function Probe({ sessionToken }: { sessionToken: string }) {
        const { data } = useLiveQuery(fakeClient, dashboardApi.privateAccess, {
            sessionToken,
            serverId: "2",
        })
        return createElement("p", { "data-testid": "probe" }, JSON.stringify(data ?? null))
    }
    const ui = render(createElement(Probe, { sessionToken: "account-a" }))
    assert.ok(ui.getByTestId("probe").textContent?.includes("Account A private case"))
    // Switching accounts must never render Account A's cached data while Account B loads
    ui.rerender(createElement(Probe, { sessionToken: "account-b" }))
    assert.equal(ui.getByTestId("probe").textContent, "null")
})

test("useLiveQuery marks warm SWR cache snapshots as not fresh until a live update arrives", async () => {
    let liveValue: unknown = { state: "done", checkedAt: 100 }
    let notify: (() => void) | undefined
    const fakeClient = {
        watchQuery() {
            return {
                localQueryResult: () => liveValue,
                onUpdate: (callback: () => void) => {
                    notify = callback
                    return () => {}
                },
            }
        },
    } as unknown as ConvexReactClient
    function Probe() {
        const { data, fresh } = useLiveQuery(fakeClient, dashboardApi.setupCheck, {
            sessionToken: "account-swr",
            serverId: "2",
        })
        return createElement("p", { "data-testid": "swr" }, `${fresh}:${JSON.stringify(data ?? null)}`)
    }
    const first = render(createElement(Probe))
    assert.ok(first.getByTestId("swr").textContent?.startsWith("true:"))
    first.unmount()
    // Next mount sees cached SWR data immediately with fresh=false until the live subscription delivers
    liveValue = undefined
    const second = render(createElement(Probe))
    assert.equal(second.getByTestId("swr").textContent, 'false:{"state":"done","checkedAt":100}')
    liveValue = { state: "done", checkedAt: 200 }
    await act(async () => {
        notify?.()
    })
    assert.equal(second.getByTestId("swr").textContent, 'true:{"state":"done","checkedAt":200}')
    second.unmount()
})

test("ManagedDashboard clears caches before mounting a switched account so the new account catalog loads", async () => {
    const catalogCalls: Array<{
        sessionToken: string
        resolve: (value: {
            serverId: string
            channels: never[]
            roles: { id: string; name: string; position: number; managed: boolean }[]
        }) => void
    }> = []
    const catalogViews = new Map<
        string,
        {
            view: {
                serverId: string
                state: "queued" | "done" | "failed"
                requestedAt: number
                expiresAt: number
                checkedAt?: number
                catalog: {
                    serverId: string
                    channels: never[]
                    roles: { id: string; name: string; position: number; managed: boolean }[]
                } | null
            } | null
            listeners: Set<() => void>
        }
    >()
    const entryFor = (sessionToken: string) => {
        let entry = catalogViews.get(sessionToken)
        if (!entry) {
            entry = { view: null, listeners: new Set() }
            catalogViews.set(sessionToken, entry)
        }
        return entry
    }
    const client = {
        connectionState: () => ({ isWebSocketConnected: true }),
        subscribeToConnectionState: () => () => {},
        close: async () => {},
        mutation: async (ref: unknown, args: { sessionToken: string; serverId: string }) => {
            if (getFunctionName(ref as never) !== "dashboardCatalog:request") return null
            const entry = entryFor(args.sessionToken)
            const requestedAt = Date.now()
            entry.view = {
                serverId: args.serverId,
                state: "queued",
                requestedAt,
                expiresAt: requestedAt + 120000,
                catalog: null,
            }
            for (const listener of [...entry.listeners]) listener()
            catalogCalls.push({
                sessionToken: args.sessionToken,
                resolve: (value) => {
                    entry.view = {
                        serverId: args.serverId,
                        state: "done",
                        requestedAt,
                        expiresAt: requestedAt + 120000,
                        checkedAt: requestedAt,
                        catalog: value,
                    }
                    for (const listener of [...entry.listeners]) listener()
                },
            })
            return { status: "queued", requestedAt, expiresAt: requestedAt + 120000 }
        },
        action: async () => new Promise(() => {}),
        watchQuery: (ref: unknown, args: { sessionToken?: string; serverId: string; family?: string }) => {
            const name = getFunctionName(ref as never)
            if (name === "dashboardCatalog:view" && args.sessionToken) {
                const entry = entryFor(args.sessionToken)
                return {
                    localQueryResult: () => entry.view,
                    onUpdate: (listener: () => void) => {
                        entry.listeners.add(listener)
                        return () => {
                            entry.listeners.delete(listener)
                        }
                    },
                }
            }
            return {
                localQueryResult: () => result(name, args),
                onUpdate: () => () => {},
            }
        },
    } as unknown as ConvexReactClient
    const factory = () => client
    const sessionFor = (userId: string, name: string, sessionToken: string): WebSession => ({
        sessionToken,
        convexUrl: "https://synthetic.invalid",
        expiresAt: 1,
        user: { id: userId, name },
        mode: "single",
        servers: [servers[0]!],
    })
    const ui = render(
        createElement(ManagedDashboard, {
            session: sessionFor("1", "Account A", "tok-a"),
            accessAvailable: true,
            refreshSession: () => {},
            refreshingSession: false,
            clientFactory: factory,
            location: { server: "2", section: "rolepicker" },
            navigate: () => {},
        }),
    )
    assert.equal(catalogCalls.length, 1)
    assert.equal(catalogCalls[0]!.sessionToken, "tok-a")
    await act(async () => {
        catalogCalls[0]!.resolve({
            serverId: "2",
            channels: [],
            roles: [{ id: "40", name: "AccountARole", position: 1, managed: false }],
        })
    })
    // Account A catalog is cached in sessionStorage
    const keysAfterA = Array.from({ length: window.sessionStorage.length }, (_, i) =>
        window.sessionStorage.key(i),
    ).filter((key) => key?.startsWith(CATALOG_CACHE_PREFIX))
    assert.equal(keysAfterA.length, 1)
    // Switch accounts in-place through ManagedDashboard
    ui.rerender(
        createElement(ManagedDashboard, {
            session: sessionFor("2", "Account B", "tok-b"),
            accessAvailable: true,
            refreshSession: () => {},
            refreshingSession: false,
            clientFactory: factory,
            location: { server: "2", section: "rolepicker" },
            navigate: () => {},
        }),
    )
    // Account A's cached catalog was cleared before Account B mounted and requested its own catalog
    assert.equal(window.sessionStorage.getItem(keysAfterA[0]!), null)
    assert.equal(catalogCalls.length, 2)
    assert.equal(catalogCalls[1]!.sessionToken, "tok-b")
    await act(async () => {
        catalogCalls[1]!.resolve({
            serverId: "2",
            channels: [],
            roles: [{ id: "50", name: "AccountBRole", position: 1, managed: false }],
        })
    })
    // Account B's catalog response was accepted and stored, not discarded by the clear generation
    const keysAfterB = Array.from({ length: window.sessionStorage.length }, (_, i) =>
        window.sessionStorage.key(i),
    ).filter((key) => key?.startsWith(CATALOG_CACHE_PREFIX))
    assert.equal(keysAfterB.length, 1)
    assert.ok(window.sessionStorage.getItem(keysAfterB[0]!)?.includes("AccountBRole"))
    assert.ok(!window.sessionStorage.getItem(keysAfterB[0]!)?.includes("AccountARole"))
    ui.unmount()
})

test("Dashboard handles 1s, fresh 65s, and >5m stale tab returns calmly while keeping WebSocket alive and clearing Account A cache on switch", async () => {
    let now = 1_700_000_000_000
    const dateNow = mock.method(Date, "now", () => now)
    const sessionFor = (
        userId: string,
        name: string,
        sessionToken: string,
        expiresAt = now + 5 * 60 * 1000,
    ): WebSession => ({
        sessionToken,
        convexUrl: "https://synthetic.invalid",
        expiresAt,
        user: { id: userId, name },
        mode: "single",
        servers: [servers[0]!],
    })
    let activeSession = sessionFor("1", "Account A", "tab-tok-a")
    let resolvePendingSession: ((response: Response) => void) | undefined
    const takePendingSession = () => {
        const next = resolvePendingSession
        resolvePendingSession = undefined
        return next
    }
    const originalFetch = globalThis.fetch
    let visibility: DocumentVisibilityState = "visible"
    const originalVisibility = Object.getOwnPropertyDescriptor(document, "visibilityState")
    Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => visibility,
    })
    const catalogCalls: Array<{
        sessionToken: string
        resolve: (value: {
            serverId: string
            channels: never[]
            roles: { id: string; name: string; position: number; managed: boolean }[]
        }) => void
    }> = []
    const catalogViews = new Map<
        string,
        {
            view: {
                serverId: string
                state: "queued" | "done" | "failed"
                requestedAt: number
                expiresAt: number
                checkedAt?: number
                catalog: {
                    serverId: string
                    channels: never[]
                    roles: { id: string; name: string; position: number; managed: boolean }[]
                } | null
            } | null
            listeners: Set<() => void>
        }
    >()
    const entryFor = (sessionToken: string) => {
        let entry = catalogViews.get(sessionToken)
        if (!entry) {
            entry = { view: null, listeners: new Set() }
            catalogViews.set(sessionToken, entry)
        }
        return entry
    }
    let clientCreates = 0
    let clientCloses = 0
    const client = {
        connectionState: () => ({ isWebSocketConnected: true, hasEverConnected: true, connectionRetries: 0 }),
        subscribeToConnectionState: () => () => {},
        close: async () => {
            clientCloses += 1
        },
        mutation: async (ref: unknown, args: { sessionToken: string; serverId: string }) => {
            if (getFunctionName(ref as never) !== "dashboardCatalog:request") return null
            const entry = entryFor(args.sessionToken)
            const requestedAt = now
            entry.view = {
                serverId: args.serverId,
                state: "queued",
                requestedAt,
                expiresAt: requestedAt + 120000,
                catalog: null,
            }
            for (const listener of [...entry.listeners]) listener()
            catalogCalls.push({
                sessionToken: args.sessionToken,
                resolve: (value) => {
                    entry.view = {
                        serverId: args.serverId,
                        state: "done",
                        requestedAt,
                        expiresAt: requestedAt + 120000,
                        checkedAt: requestedAt,
                        catalog: value,
                    }
                    for (const listener of [...entry.listeners]) listener()
                },
            })
            return { status: "queued", requestedAt, expiresAt: requestedAt + 120000 }
        },
        action: async () => new Promise(() => {}),
        watchQuery: (ref: unknown, args: { sessionToken?: string; serverId: string; family?: string }) => {
            const name = getFunctionName(ref as never)
            if (name === "dashboardCatalog:view" && args.sessionToken) {
                const entry = entryFor(args.sessionToken)
                return {
                    localQueryResult: () => entry.view,
                    onUpdate: (listener: () => void) => {
                        entry.listeners.add(listener)
                        return () => {
                            entry.listeners.delete(listener)
                        }
                    },
                }
            }
            return {
                localQueryResult: () => result(name, args),
                onUpdate: () => () => {},
            }
        },
    } as unknown as ConvexReactClient
    let sessionFetchCount = 0
    globalThis.fetch = (async () => {
        sessionFetchCount += 1
        if (sessionFetchCount === 1) return Response.json(activeSession)
        return new Promise<Response>((resolve) => {
            resolvePendingSession = resolve
        })
    }) as typeof fetch
    const storageCatalogKeys = () =>
        Array.from({ length: window.sessionStorage.length }, (_, i) => window.sessionStorage.key(i)).filter((key) =>
            key?.startsWith(CATALOG_CACHE_PREFIX),
        )
    try {
        const ui = render(
            createElement(Dashboard, {
                clientFactory: () => {
                    clientCreates += 1
                    return client
                },
                location: { server: "2", section: "rolepicker" },
                navigate: () => {},
            }),
        )
        await waitFor(() => {
            assert.equal(clientCreates, 1)
            assert.equal(catalogCalls.length, 1)
        })
        assert.equal(clientCloses, 0)
        assert.equal(catalogCalls[0]!.sessionToken, "tab-tok-a")
        await act(async () => {
            catalogCalls[0]!.resolve({
                serverId: "2",
                channels: [],
                roles: [{ id: "40", name: "TabAccountARole", position: 1, managed: false }],
            })
        })
        const keysAfterA = storageCatalogKeys()
        assert.equal(keysAfterA.length, 1)

        // (a) Brief 1-second tab switch even after 2 minutes active never triggers tab-return re-verification
        now += 120_000
        visibility = "hidden"
        fireEvent(document, new window.Event("visibilitychange"))
        now += 1_000
        visibility = "visible"
        fireEvent(document, new window.Event("visibilitychange"))
        assert.equal(sessionFetchCount, 1)
        assert.equal(ui.queryByText("Checking your sign-in…"), null)

        // (b) Fresh 65s tab return within 5m read lease keeps dashboard mounted, pauses writes cleanly,
        // keeps WebSocket alive, and switches cleanly to Account B after wiping Account A's catalog cache
        visibility = "hidden"
        fireEvent(document, new window.Event("visibilitychange"))
        now += 65_000
        activeSession = sessionFor("2", "Account B", "tab-tok-b", now + 5 * 60 * 1000)
        visibility = "visible"
        fireEvent(document, new window.Event("visibilitychange"))
        assert.equal(ui.queryByText("Checking your sign-in…"), null, "fresh tab return keeps dashboard mounted")
        assert.equal(ui.queryByText(/Offline/), null, "fresh tab return never flashes Offline")
        assert.ok(
            ui.getByRole("button", { name: "Account: Account A" }),
            "header stays mounted during silent background revalidation",
        )
        assert.ok(ui.getByText("Read only"), "writes pause cleanly during background revalidation")
        assert.equal(clientCloses, 0, "hoisted WebSocket stays alive")
        const resolveFresh = takePendingSession()
        assert.ok(resolveFresh)
        await act(async () => {
            resolveFresh(Response.json(activeSession))
        })
        await waitFor(() => {
            assert.equal(window.sessionStorage.getItem(keysAfterA[0]!), null)
            assert.equal(catalogCalls.length, 2)
            assert.ok(ui.getByRole("button", { name: "Account: Account B" }))
            assert.equal(ui.queryByText("Read only"), null)
            assert.equal(ui.queryByText("Live sync"), null)
            assert.equal(ui.container.querySelector(".server-sync"), null)
        })
        // Account A's cached catalog is gone and Account B's catalog call started after the clear with the same WebSocket
        assert.equal(clientCreates, 1)
        assert.equal(clientCloses, 0)
        assert.equal(catalogCalls[1]!.sessionToken, "tab-tok-b")
        await act(async () => {
            catalogCalls[1]!.resolve({
                serverId: "2",
                channels: [],
                roles: [{ id: "50", name: "TabAccountBRole", position: 1, managed: false }],
            })
        })
        const keysAfterB = storageCatalogKeys()
        assert.equal(keysAfterB.length, 1)
        assert.ok(window.sessionStorage.getItem(keysAfterB[0]!)?.includes("TabAccountBRole"))
        assert.ok(!window.sessionStorage.getItem(keysAfterB[0]!)?.includes("TabAccountARole"))

        // (c) >5m stale tab return hides content behind Checking your sign-in… while keeping the hoisted WebSocket alive
        visibility = "hidden"
        fireEvent(document, new window.Event("visibilitychange"))
        now += 5 * 60 * 1000 + 5_000
        activeSession = sessionFor("2", "Account B", "tab-tok-b", now + 5 * 60 * 1000)
        visibility = "visible"
        fireEvent(document, new window.Event("visibilitychange"))
        assert.ok(ui.getByText("Checking your sign-in…"))
        assert.ok(ui.getByText("Checking your sign-in…"))
        assert.equal(clientCloses, 0, "stale tab return still keeps hoisted WebSocket alive")
        const resolveStale = takePendingSession()
        assert.ok(resolveStale)
        await act(async () => {
            resolveStale(Response.json(activeSession))
        })
        await waitFor(() => {
            assert.equal(ui.queryByText("Checking your sign-in…"), null)
            assert.equal(ui.queryByText("Live sync"), null)
            assert.equal(ui.container.querySelector(".server-sync"), null)
        })
        assert.equal(ui.queryByText(/Offline/), null)
        assert.equal(clientCreates, 1)
        assert.equal(clientCloses, 0)
        // Account B's cached catalog aged past CATALOG_FRESH_MS during the >5m absence; resolve the background SWR refresh cleanly
        if (catalogCalls[2]) {
            await act(async () => {
                catalogCalls[2]!.resolve({
                    serverId: "2",
                    channels: [],
                    roles: [{ id: "50", name: "TabAccountBRole", position: 1, managed: false }],
                })
            })
        }
        ui.unmount()
        assert.equal(clientCloses, 1)
    } finally {
        globalThis.fetch = originalFetch
        dateNow.mock.restore()
        if (originalVisibility) Object.defineProperty(document, "visibilityState", originalVisibility)
        else delete (document as { visibilityState?: unknown }).visibilityState
    }
})

test("MotionToggle hydrates cleanly under StrictMode with nf.motion=off, persists toggles, and updates data-still and data-motion", () => {
    window.localStorage.setItem("nf.motion", "off")
    document.documentElement.setAttribute("data-still", "")
    document.documentElement.dataset.motion = "off"
    const firstRenderValues: boolean[] = []
    const seenMotionWrites: string[] = []
    const originalToggle = document.documentElement.toggleAttribute.bind(document.documentElement)
    document.documentElement.toggleAttribute = ((name: string, force?: boolean) => {
        if (name === "data-still") seenMotionWrites.push(force ? "off" : "on")
        return originalToggle(name, force)
    }) as typeof document.documentElement.toggleAttribute
    function Probe() {
        const motion = useMotionPreference()
        firstRenderValues.push(motion.enabled)
        return createElement(MotionToggle, { enabled: motion.enabled, onToggle: motion.toggle })
    }
    try {
        const ui = render(createElement(StrictMode, null, createElement(Probe)))
        // First render matches SSR default (true) before mount effect syncs stored "off"
        assert.equal(firstRenderValues[0], true)
        // StrictMode mount must never flash data-still off / data-motion="on"
        assert.equal(seenMotionWrites.includes("on"), false)
        const toggle = ui.getByRole("switch", { name: "Animations" })
        assert.equal(toggle.getAttribute("aria-checked"), "false")
        assert.equal(document.documentElement.hasAttribute("data-still"), true)
        assert.equal(document.documentElement.dataset.motion, "off")
        fireEvent.click(toggle)
        assert.equal(toggle.getAttribute("aria-checked"), "true")
        assert.equal(window.localStorage.getItem("nf.motion"), "on")
        assert.equal(document.documentElement.hasAttribute("data-still"), false)
        assert.equal(document.documentElement.dataset.motion, "on")
        fireEvent.click(toggle)
        assert.equal(toggle.getAttribute("aria-checked"), "false")
        assert.equal(window.localStorage.getItem("nf.motion"), "off")
        assert.equal(document.documentElement.hasAttribute("data-still"), true)
        assert.equal(document.documentElement.dataset.motion, "off")
        ui.unmount()
    } finally {
        document.documentElement.toggleAttribute = originalToggle
        window.localStorage.removeItem("nf.motion")
        document.documentElement.removeAttribute("data-still")
        delete document.documentElement.dataset.motion
    }
})

test("Command palette keeps options untabbable, navigates with Home/End, and scrolls active options into view", async () => {
    const { ui } = harness("single", servers.slice(0, 1))
    const scrolled: string[] = []
    const originalScroll = window.HTMLElement.prototype.scrollIntoView
    window.HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
        scrolled.push(this.textContent ?? "")
    }
    try {
        await act(async () => {
            fireEvent.keyDown(window, { key: "k", ctrlKey: true })
        })
        const dialog = ui.getByRole("dialog", { name: "Command palette" })
        const options = within(dialog).getAllByRole("option")
        assert.ok(options.length > 5)
        assert.equal(options[0]!.getAttribute("tabindex"), "-1")
        await act(async () => {
            fireEvent.keyDown(dialog, { key: "End" })
        })
        assert.equal(options.at(-1)!.getAttribute("aria-selected"), "true")
        await act(async () => {
            fireEvent.keyDown(dialog, { key: "Home" })
        })
        assert.equal(options[0]!.getAttribute("aria-selected"), "true")
        assert.ok(scrolled.length >= 2)
    } finally {
        window.HTMLElement.prototype.scrollIntoView = originalScroll
    }
})

test("CommandPalette and SearchPicker preserve native Home/End caret movement when query is non-empty", async () => {
    const { ui } = harness("single", servers.slice(0, 1))
    await act(async () => {
        fireEvent.keyDown(window, { key: "k", ctrlKey: true })
    })
    const dialog = ui.getByRole("dialog", { name: "Command palette" })
    const paletteInput = within(dialog).getByRole("combobox", { name: "Jump to a section" })
    fireEvent.change(paletteInput, { target: { value: "g" } })
    const paletteOptions = within(dialog).getAllByRole("option")
    assert.ok(paletteOptions.length >= 3)
    await act(async () => {
        fireEvent.keyDown(paletteInput, { key: "ArrowDown" })
    })
    assert.equal(paletteOptions[1]!.getAttribute("aria-selected"), "true")
    const paletteEnd = new window.KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true })
    fireEvent(paletteInput, paletteEnd)
    assert.equal(paletteEnd.defaultPrevented, false)
    assert.equal(paletteOptions[1]!.getAttribute("aria-selected"), "true")
    const paletteHome = new window.KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true })
    fireEvent(paletteInput, paletteHome)
    assert.equal(paletteHome.defaultPrevented, false)
    assert.equal(paletteOptions[1]!.getAttribute("aria-selected"), "true")
    cleanup()

    const picker = render(
        createElement(SearchPicker, {
            label: "Channel",
            options: [
                { id: "1", name: "general" },
                { id: "2", name: "gaming" },
                { id: "3", name: "guides" },
            ],
            value: [],
            onChange: () => {},
        }),
    )
    const combobox = picker.getByRole("combobox")
    fireEvent.focus(combobox)
    const emptyEnd = new window.KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true })
    fireEvent(combobox, emptyEnd)
    assert.equal(emptyEnd.defaultPrevented, true)
    assert.equal(picker.getAllByRole("option")[2]!.getAttribute("aria-selected"), "true")
    const emptyHome = new window.KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true })
    fireEvent(combobox, emptyHome)
    assert.equal(emptyHome.defaultPrevented, true)
    assert.equal(picker.getAllByRole("option")[0]!.getAttribute("aria-selected"), "true")

    fireEvent.change(combobox, { target: { value: "g" } })
    fireEvent.keyDown(combobox, { key: "ArrowDown" })
    assert.equal(picker.getAllByRole("option")[1]!.getAttribute("aria-selected"), "true")
    const queryEnd = new window.KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true })
    fireEvent(combobox, queryEnd)
    assert.equal(queryEnd.defaultPrevented, false)
    assert.equal(picker.getAllByRole("option")[1]!.getAttribute("aria-selected"), "true")
    const queryHome = new window.KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true })
    fireEvent(combobox, queryHome)
    assert.equal(queryHome.defaultPrevented, false)
    assert.equal(picker.getAllByRole("option")[1]!.getAttribute("aria-selected"), "true")
})

test("Home tells what needs a person, what runs in each area, and where to finish a setup", async () => {
    const { ui, live } = harness("single", servers.slice(0, 1))
    assert.deepEqual(live(), ["dashboardViews:overview:2", "setupCheck:view:2"])
    assert.ok(ui.getByRole("heading", { level: 1, name: "One thing needs you" }))
    assert.ok(ui.getByText("1 feature runs"))
    const task = within(ui.getByRole("region", { name: "Needs you" })).getByRole("listitem")
    assert.ok(within(task).getByText("Custom commands"))
    assert.equal(
        within(task).getByRole("link", { name: "Finish setup" }).getAttribute("href"),
        "/custom#form-create-custom-command",
    )
    const map = within(ui.getByRole("region", { name: "Areas" }))
    assert.deepEqual(
        map.getAllByRole("heading").map((heading) => heading.textContent),
        areas.map((area) => area.name),
    )
    assert.ok(map.getByRole("link", { name: "Moderation, On" }))
    assert.ok(map.getByRole("link", { name: "Commands, Needs setup" }))
    assert.equal(map.getByRole("link", { name: "Cleanup, Off" }).getAttribute("href"), "/cleanup")
    assert.equal(ui.queryByRole("region", { name: "Ready-made sets" }), null)
})
test("Home of a quiet server says that all is good", () => {
    overviewSections = [{ id: "moderation", state: "on" }]
    setupCheck = { serverId: "2", state: "done", requestedAt: 1, checkedAt: Date.now(), problems: [] }
    const { ui } = harness("single", servers.slice(0, 1))
    assert.ok(ui.getByRole("heading", { level: 1, name: "All good in Synthetic Alpha" }))
    assert.ok(ui.getByText("Permissions and role order are fine"))
})

test("A new server starts with ready-made sets, until something was configured", () => {
    overviewSections = DashboardOverviewSection.literals.map((id) => ({ id, state: "off" }))
    const { ui, live } = harness("single", servers.slice(0, 1))
    assert.deepEqual(live(), ["dashboardViews:overview:2", "setupCheck:view:2"])
    assert.ok(ui.getByRole("heading", { level: 1, name: /set up Synthetic Alpha/ }))
    assert.deepEqual(
        within(ui.getByRole("region", { name: "Ready-made sets" }))
            .getAllByRole("link")
            .map((link) => link.getAttribute("href")),
        ["/presets#preset-balanced", "/presets#preset-gaming", "/presets#preset-support"],
    )
    cleanup()
    overviewConfigured = true
    const configured = harness("single", servers.slice(0, 1)).ui
    assert.equal(configured.queryByRole("region", { name: "Ready-made sets" }), null)
    assert.ok(configured.getByText("0 features run"))
})

test("ServerPicker links preserve modified clicks and use role-picker aria-label only when rolepicker is the sole feature", async () => {
    const moves: Array<{ location: DashboardLocation; options?: NavigateOptions | undefined }> = []
    const memberServers = [
        { id: "5", name: "Roles Only", icon: null, features: ["rolepicker" as const] },
        { id: "6", name: "Roles And Cases", icon: null, features: ["rolepicker" as const, "private" as const] },
    ]
    const { ui } = harness("multi", servers, { memberServers }, undefined, {
        location: {},
        navigate: (location, options) => {
            moves.push({ location, options })
        },
    })
    const alpha = ui.getByRole("link", { name: "Configure Synthetic Alpha" })
    assert.equal(alpha.getAttribute("href"), "/servers/2")
    const rolesOnly = ui.getByRole("link", { name: "Choose roles in Roles Only" })
    assert.equal(rolesOnly.getAttribute("href"), "/servers/5")
    const rolesAndCases = ui.getByRole("link", { name: "Open member features in Roles And Cases" })
    assert.equal(rolesAndCases.getAttribute("href"), "/servers/6")

    // Modified and middle clicks keep browser link behavior without calling navigate
    fireEvent.click(alpha, { ctrlKey: true })
    fireEvent.click(rolesOnly, { metaKey: true })
    fireEvent.click(rolesAndCases, { button: 1 })
    assert.deepEqual(moves, [])

    fireEvent.click(alpha)
    assert.deepEqual(moves, [{ location: { server: "2" }, options: undefined }])
})

test("ServerDashboard canonicalizes non-canonical URLs in single mode, member view, and multi mode", async () => {
    const moves: Array<{ location: DashboardLocation; options?: NavigateOptions | undefined }> = []
    const record = (location: DashboardLocation, options?: NavigateOptions) => {
        moves.push({ location, options })
    }

    // Single mode strips /servers/<id> cleanly while keeping section
    harness("single", servers.slice(0, 1), {}, undefined, {
        location: { server: "2", section: "logs" },
        navigate: record,
    })
    assert.deepEqual(moves, [{ location: { section: "logs" }, options: { replace: true } }])
    cleanup()
    moves.length = 0

    // An unavailable member link keeps its requested destination and offers allowed alternatives
    const memberServers = [
        { id: "5", name: "Member server", icon: null, features: ["rolepicker" as const, "private" as const] },
    ]
    const unavailable = harness("multi", [], { memberServers }, undefined, {
        location: { server: "5", section: "logs" },
        navigate: record,
    })
    assert.deepEqual(moves, [])
    assert.ok(unavailable.ui.getByText(/You cannot open Logs/))
    assert.equal(unavailable.ui.getByRole("navigation", { name: "Your pages" }).querySelector("[aria-current]"), null)
    assert.equal(unavailable.ui.getAllByRole("link").length, 2)
    assert.deepEqual(unavailable.live(), [])
    cleanup()
    moves.length = 0

    // Single mode retains the unavailable section while stripping the server
    harness("single", [], { memberServers }, undefined, {
        location: { server: "5", section: "logs" },
        navigate: record,
    })
    assert.deepEqual(moves, [{ location: { section: "logs" }, options: { replace: true } }])
    cleanup()
    moves.length = 0

    // Multi mode on /<section> carries section to managed servers, navigates cleanly to member servers
    const { ui } = harness("multi", servers, { memberServers }, undefined, {
        location: { section: "logs" },
        navigate: record,
    })
    assert.deepEqual(moves, [])
    const alpha = ui.getByRole("link", { name: "Configure Synthetic Alpha" })
    assert.equal(alpha.getAttribute("href"), "/servers/2/logs")
    const member = ui.getByRole("link", { name: /You cannot open Logs in Member server/ })
    assert.equal(member.getAttribute("href"), "/servers/5/logs")
    fireEvent.click(alpha)
    fireEvent.click(member)
    assert.deepEqual(moves, [
        { location: { server: "2", section: "logs" }, options: undefined },
        { location: { server: "5", section: "logs" }, options: undefined },
    ])
    cleanup()
    moves.length = 0

    // A pending section remains in the URL while choosing a joined server
    harness("multi", [], { memberServers }, undefined, {
        location: { section: "logs" },
        navigate: record,
    })
    assert.deepEqual(moves, [])
})

test("Everyone's own pages have an address of their own, on one server and on many", () => {
    for (const [location, path] of [
        [{ own: "rolepicker" }, "/me/roles"],
        [{ own: "profile" }, "/me/profile"],
        [{ server: "2", own: "showcase" }, "/servers/2/me/showcases"],
    ] as const) {
        assert.equal(dashboardHref(location), path)
        assert.deepEqual(dashboardLocationFromPath(path), location)
    }
    for (const path of ["/me", "/me/settings", "/servers/2/me", "/servers/x/me/roles", "/me/roles/more"])
        assert.equal(dashboardLocationFromPath(path)?.own, undefined, path)
})

test("A member's page always names itself in the address, also on links from before", async () => {
    const memberServers = [
            { id: "5", name: "Member server", icon: null, features: ["profile" as const, "rolepicker" as const] },
        ],
        moves: DashboardLocation[] = []
    const opens = (mode: WebSession["mode"], location: DashboardLocation) => {
        harness(mode, [], { memberServers }, undefined, { location, navigate: (next) => moves.push(next) })
        cleanup()
        return moves.splice(0)
    }
    assert.deepEqual(opens("single", {}), [{ own: "profile" }])
    assert.deepEqual(opens("single", { section: "rolepicker" }), [{ own: "rolepicker" }])
    assert.deepEqual(opens("multi", { server: "5" }), [{ server: "5", own: "profile" }])
    assert.deepEqual(opens("multi", { server: "5", section: "rolepicker" }), [{ server: "5", own: "rolepicker" }])
    assert.deepEqual(opens("multi", { server: "5", own: "profile" }), [])
})

test("Whoever manages a server reaches their own pages from the account menu, and the settings from there", async () => {
    memberFeatures = ["rolepicker", "profile", "private"]
    const account = { name: "Synthetic user", signingOut: false, onSignOut: () => {}, onSignOutEverywhere: () => {} }
    const { ui, live } = harness("single", servers.slice(0, 1), {}, undefined, undefined, (page) =>
        createElement(AccountContext.Provider, { value: account }, page),
    )
    assert.ok(!live().some((name) => name.includes("memberFeatureList")), "nothing is asked before someone wants it")
    await click(ui.getByRole("button", { name: "Account: Synthetic user" }))
    // React sees a pointer that enters as one that moves over the button from elsewhere
    await act(async () => {
        fireEvent.pointerOver(ui.getByRole("button", { name: "Account: Synthetic user" }))
    })
    const links = within(ui.getByRole("navigation", { name: "Your pages" })).getAllByRole("link")
    assert.deepEqual(
        links.map((link) => link.getAttribute("href")),
        ["/me/roles", "/me/profile"],
        "private cases are with the others in Protect",
    )
    await click(links[1]!)
    assert.ok(ui.getByRole("heading", { level: 1, name: "Your profile" }))
    assert.equal(ui.queryByRole("navigation", { name: "Areas" }), null)
    await click(ui.getByRole("link", { name: "Back to the settings" }))
    assert.ok(isOpen(ui, "overview"))
})

test("A manager's own page that is off leads to its settings", async () => {
    memberFeatures = ["rolepicker"]
    const moves: DashboardLocation[] = []
    const { ui } = harness("single", servers.slice(0, 1), {}, undefined, {
        location: { own: "profile" },
        navigate: (next) => moves.push(next),
    })
    assert.ok(ui.getByText("This page is off on this server"))
    await click(ui.getByRole("link", { name: "Open its settings" }))
    assert.deepEqual(moves, [{ server: undefined, section: "profile" }])
})

test("CommandPalette tailors labels and empty copy for single-mode sections and member-view servers", async () => {
    const single = harness("single", servers.slice(0, 1))
    await act(async () => {
        fireEvent.keyDown(window, { key: "k", ctrlKey: true })
    })
    const singleDialog = single.ui.getByRole("dialog", { name: "Command palette" })
    const singleInput = within(singleDialog).getByRole("combobox", { name: "Jump to a section" })
    assert.equal(singleInput.getAttribute("placeholder"), "Jump to a section…")
    assert.ok(within(singleDialog).getByRole("listbox", { name: "Matching sections" }))
    fireEvent.change(singleInput, { target: { value: "zzzzzz" } })
    assert.ok(within(singleDialog).getByText("No matching sections"))
    cleanup()

    const memberServers = [{ id: "5", name: "Member server", icon: null, features: ["rolepicker" as const] }]
    const member = harness("multi", [], { memberServers }, undefined, {
        location: { server: "5" },
        navigate: () => {},
    })
    await act(async () => {
        fireEvent.click(member.ui.getByRole("button", { name: "Search" }))
    })
    const memberDialog = member.ui.getByRole("dialog", { name: "Command palette" })
    const memberInput = within(memberDialog).getByRole("combobox", { name: "Jump to a server" })
    assert.equal(memberInput.getAttribute("placeholder"), "Jump to a server…")
    assert.ok(within(memberDialog).getByRole("listbox", { name: "Matching servers" }))
    fireEvent.change(memberInput, { target: { value: "zzzzzz" } })
    assert.ok(within(memberDialog).getByText("No matching servers"))
})

test("Search groups sections by area, shows servers with their icons, and Escape closes it", async () => {
    const { ui } = harness("multi", [
        { id: "2", name: "Alpha Guild", icon: "/icons/alpha.png" },
        { id: "3", name: "Beta Guild", icon: "//evil.example/bad.png" },
    ])
    // safeServerIconUrl accepts relative / paths and rejects protocol-relative // URLs
    const alphaCard = ui.getByRole("link", { name: "Configure Alpha Guild" })
    const betaCard = ui.getByRole("link", { name: "Configure Beta Guild" })
    assert.equal(alphaCard.querySelector("img")?.getAttribute("src"), "/icons/alpha.png")
    assert.equal(betaCard.querySelector("img"), null)

    await act(async () => {
        fireEvent.click(alphaCard)
    })
    await act(async () => {
        fireEvent.keyDown(window, { key: "k", ctrlKey: true })
    })
    const dialog = ui.getByRole("dialog", { name: "Command palette" })

    // Without a query, sections come grouped by area
    const groups = [...dialog.querySelectorAll(".palette-group")]
    assert.deepEqual(
        groups
            .slice(1, -1)
            .map((group) => [
                group.querySelector(".palette-group-label")?.textContent,
                group.getAttribute("data-group"),
            ]),
        areas.map((area) => [area.name, area.id]),
    )

    // Servers use compact ServerIcon (no generic palette-server-mark) and avoid duplicate Current prefix
    assert.equal(dialog.querySelector(".palette-server-mark"), null)
    const serverGroup = groups.at(-1)!
    assert.ok(serverGroup.querySelector(".palette-server-icon"))
    const currentServerBtn = within(serverGroup as HTMLElement).getByRole("option", { name: /Alpha Guild/ })
    assert.equal(currentServerBtn.querySelector(".palette-badge.active")?.textContent, "Current")
    assert.equal(currentServerBtn.querySelector(".palette-item-meta")?.textContent, "Managed")

    // Searching preserves data-group on matching section rows
    const input = within(dialog).getByRole("combobox", { name: "Jump to a section or server" })
    fireEvent.change(input, { target: { value: "audit" } })
    const auditOption = within(dialog).getByRole("option", { name: /Changes/ })
    assert.equal(auditOption.getAttribute("data-group"), "run")

    await act(async () => {
        fireEvent.keyDown(window, { key: "Escape" })
    })
    assert.equal(ui.queryByRole("dialog", { name: "Command palette" }), null)
})

test("Offline dashboard skips auto permission check, shows the member view's offline notice, and home handles errors cleanly", () => {
    const mutations: string[] = []
    const offlineClient = {
        connectionState: () => ({ isWebSocketConnected: false }),
        subscribeToConnectionState: () => () => {},
        action: async () => new Promise(() => {}),
        mutation: async (ref: unknown) => {
            mutations.push(getFunctionName(ref as never))
            return null
        },
        watchQuery: (ref: unknown) => ({
            localQueryResult: () => {
                if (getFunctionName(ref as never) === "dashboardViews:overview") throw new Error("unavailable")
                return undefined
            },
            onUpdate: () => () => {},
        }),
    } as unknown as ConvexReactClient

    // H7: offline + overview error renders Unavailable cleanly and skips auto setupCheck:request
    const managerSession: WebSession = {
        sessionToken: "synthetic-session",
        convexUrl: "https://synthetic.invalid",
        expiresAt: 1,
        user: { id: "1", name: "Synthetic user" },
        mode: "single",
        servers: [servers[0]!],
    }
    const ui = render(
        createElement(ServerDashboard, { session: managerSession, client: offlineClient, accessAvailable: true }),
    )
    assert.deepEqual(mutations, [])
    assert.ok(ui.getByText(/What is set up could not be loaded/))
    assert.equal((ui.getByRole("button", { name: "Check again" }) as HTMLButtonElement).disabled, true)
    cleanup()

    // M8 + consistent ServerIcon in member-only view
    const memberSession: WebSession = {
        sessionToken: "synthetic-session",
        convexUrl: "https://synthetic.invalid",
        expiresAt: 1,
        user: { id: "1", name: "Member user" },
        mode: "single",
        servers: [],
        memberServers: [{ id: "5", name: "Member Guild", icon: null, features: ["rolepicker"] }],
    }
    const memberUi = render(
        createElement(ServerDashboard, { session: memberSession, client: offlineClient, accessAvailable: true }),
    )
    assert.ok(memberUi.getByText("Offline. Reconnecting to NeonFlux…"))
    assert.ok(memberUi.getByText("Member Guild"))
})

test("The frame shows before the live connection does, names every connection state but a healthy one, and an offline notice says that drafts are kept", async () => {
    const managerSession: WebSession = {
        sessionToken: "synthetic-session",
        convexUrl: "https://synthetic.invalid",
        expiresAt: Date.now() + 5 * 60 * 1000,
        user: { id: "1", name: "Synthetic user" },
        mode: "single",
        servers: [servers[0]!],
    }

    // Before the client exists, as on the server, the frame is there and each section says that it loads
    const early = render(
        createElement(ServerDashboard, { session: managerSession, client: undefined, accessAvailable: true }),
    )
    assert.ok(early.getByRole("navigation", { name: "Areas" }))
    assert.ok(early.getByText("Synthetic Alpha"))
    assert.ok(early.getByText("Connecting…"))
    assert.equal(early.queryByText(/Offline/), null)
    cleanup()
    for (const section of ["moderation", "presets", "analytics", "structure", "audit", "backup"] as const) {
        const loading = render(
            createElement(ServerDashboard, {
                session: managerSession,
                client: undefined,
                accessAvailable: true,
                location: { section },
                navigate: () => {},
            }),
        )
        assert.ok(isOpen(loading, section))
        assert.ok(loading.getByText(`Loading ${sectionNames[section]}…`))
        cleanup()
    }
    const memberUi = render(
        createElement(ServerDashboard, {
            session: {
                ...managerSession,
                servers: [],
                memberServers: [
                    { id: "5", name: "Member Guild", icon: null, features: ["rolepicker", "private", "profile"] },
                ],
            },
            client: undefined,
            accessAvailable: true,
        }),
    )
    assert.ok(memberUi.getByText("Loading Choose your roles…"))
    cleanup()

    // Interactive 5-state transitions + draft-aware notice-collapse offline banner + unified presets stage
    let connState = { isWebSocketConnected: false, hasEverConnected: false, connectionRetries: 0 }
    const listeners = new Set<(next: typeof connState) => void>()
    const emit = (next: typeof connState) => {
        connState = next
        for (const listener of [...listeners]) listener(connState)
    }
    const client = {
        connectionState: () => connState,
        subscribeToConnectionState: (listener: (next: typeof connState) => void) => {
            listeners.add(listener)
            return () => {
                listeners.delete(listener)
            }
        },
        action: async () => new Promise(() => {}),
        mutation: async () => null,
        watchQuery: (ref: unknown, args: { serverId: string; family?: string }) => ({
            localQueryResult: () => result(getFunctionName(ref as never), args),
            onUpdate: () => () => {},
        }),
    } as unknown as ConvexReactClient

    const ui = render(createElement(ServerDashboard, { session: managerSession, client, accessAvailable: true }))
    const states = ["Connecting…", "Reconnecting…", "Offline", "Read only"]
    const connection = () => states.filter((label) => ui.queryByText(label))

    // 1. Connecting: no offline banner
    assert.deepEqual(connection(), ["Connecting…"])
    assert.equal(ui.container.querySelector(".notice-collapse"), null)

    // 2. Healthy live connection stays quiet (no misleading Live sync badge)
    await act(async () => {
        emit({ isWebSocketConnected: true, hasEverConnected: true, connectionRetries: 0 })
    })
    assert.deepEqual(connection(), [])
    assert.equal(ui.container.querySelector(".notice-collapse"), null)

    // 3. Reconnecting: no offline banner
    await act(async () => {
        emit({ isWebSocketConnected: false, hasEverConnected: true, connectionRetries: 1 })
    })
    assert.deepEqual(connection(), ["Reconnecting…"])
    assert.equal(ui.container.querySelector(".notice-collapse"), null)

    // 4. Offline without drafts
    await act(async () => {
        emit({ isWebSocketConnected: false, hasEverConnected: true, connectionRetries: 2 })
    })
    assert.deepEqual(connection(), ["Offline"])
    assert.ok(ui.container.querySelector(".notice-collapse[data-state='open']"))
    assert.ok(ui.getByText("Offline. Saving is paused until the connection returns"))

    // 5. Read only
    await act(async () => {
        emit({ isWebSocketConnected: true, hasEverConnected: true, connectionRetries: 0 })
    })
    ui.rerender(createElement(ServerDashboard, { session: managerSession, client, accessAvailable: false }))
    assert.deepEqual(connection(), ["Read only"])
    assert.equal(ui.container.querySelector(".notice-collapse"), null)

    // Offline WITH an unsaved draft switches banner copy to reassure drafts are kept
    ui.rerender(createElement(ServerDashboard, { session: managerSession, client, accessAvailable: true }))
    await visit(ui, "general")
    fireEvent.change(prefix(ui), { target: { value: "$" } })
    await act(async () => {
        emit({ isWebSocketConnected: false, hasEverConnected: true, connectionRetries: 2 })
    })
    assert.ok(ui.getByText(/Offline.*Your changes are kept/))
})

test("useMotionEnabled resolves to false for prefers-reduced-motion and nf.motion=off without StrictMode or useCardTilt", () => {
    const originalMatchMedia = window.matchMedia
    window.matchMedia = ((query: string) => ({
        matches: query === "(prefers-reduced-motion: reduce)",
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
    })) as typeof window.matchMedia
    const seen: boolean[] = []
    function Probe() {
        const enabled = useMotionEnabled()
        seen.push(enabled)
        return createElement("p", { "data-testid": "motion" }, String(enabled))
    }
    try {
        // 1. System prefers-reduced-motion: reduce on mobile/verify (no StrictMode, no useCardTilt)
        const reduced = render(createElement(Probe))
        assert.equal(seen[0], true, "initial render matches SSR default")
        assert.equal(reduced.getByTestId("motion").textContent, "false")
        assert.equal(document.documentElement.hasAttribute("data-still"), true)
        assert.equal(document.documentElement.dataset.motion, "off")
        reduced.unmount()

        // 2. Stored nf.motion="off" when system does not prefer reduced motion
        window.matchMedia = ((query: string) => ({
            matches: false,
            media: query,
            onchange: null,
            addListener: () => {},
            removeListener: () => {},
            addEventListener: () => {},
            removeEventListener: () => {},
            dispatchEvent: () => false,
        })) as typeof window.matchMedia
        window.localStorage.setItem("nf.motion", "off")
        document.documentElement.removeAttribute("data-still")
        delete document.documentElement.dataset.motion
        seen.length = 0
        const storedOff = render(createElement(Probe))
        assert.equal(seen[0], true)
        assert.equal(storedOff.getByTestId("motion").textContent, "false")
        assert.equal(document.documentElement.hasAttribute("data-still"), true)
        storedOff.unmount()
    } finally {
        window.matchMedia = originalMatchMedia
        window.localStorage.removeItem("nf.motion")
        document.documentElement.removeAttribute("data-still")
        delete document.documentElement.dataset.motion
    }
})

test("Hydrating Dashboard with a stored motion choice, unsaved drafts, and SSR bootstrap causes zero hydration mismatches", async () => {
    const { renderToString } = await import("react-dom/server")
    const { hydrateRoot } = await import("react-dom/client")
    const bootstrapSession: WebSession = {
        sessionToken: "hydrate-session",
        convexUrl: "https://synthetic.invalid",
        expiresAt: Date.now() + 5 * 60 * 1000,
        user: { id: "1", name: "Hydrated user" },
        mode: "single",
        servers: [servers[0]!],
    }
    const fakeClient = {
        connectionState: () => ({ isWebSocketConnected: false, hasEverConnected: false, connectionRetries: 0 }),
        subscribeToConnectionState: () => () => {},
        close: async () => {},
        action: async () => new Promise(() => {}),
        mutation: async () => null,
        watchQuery: () => ({ localQueryResult: () => undefined, onUpdate: () => () => {} }),
    } as unknown as ConvexReactClient
    const element = createElement(Dashboard, {
        initialBootstrap: { status: "authenticated", session: bootstrapSession },
        clientFactory: () => fakeClient,
        location: {},
        navigate: () => {},
    })

    // Server render produces clean HTML before client storage exists
    const html = renderToString(element)

    // Populate persisted client preferences, unsaved drafts, and offline navigator before hydration
    window.localStorage.setItem("nf.motion", "off")
    writeDraft({ userId: "1", serverId: "2", section: "general" }, "prefix", { prefix: "$" })
    const originalOnLine = Object.getOwnPropertyDescriptor(dom.window.navigator, "onLine")
    Object.defineProperty(dom.window.navigator, "onLine", { configurable: true, get: () => false })

    const container = document.createElement("div")
    document.body.appendChild(container)
    container.innerHTML = html
    const recoverableErrors: unknown[] = []
    let root: ReturnType<typeof hydrateRoot> | undefined
    try {
        await act(async () => {
            root = hydrateRoot(container, element, {
                onRecoverableError: (error) => {
                    recoverableErrors.push(error)
                },
            })
        })
        assert.deepEqual(recoverableErrors, [], "hydration completed with zero recoverable errors")
        // What only the browser knows shows after hydration
        const page = within(container)
        assert.ok(page.getByRole("complementary", { name: "Unsaved changes" }))
        assert.ok(page.getByText("Offline"))
        await click(page.getByRole("button", { name: "Account: Hydrated user" }))
        assert.equal(page.getByRole("switch", { name: "Animations" }).getAttribute("aria-checked"), "false")
    } finally {
        await act(async () => {
            root?.unmount()
        })
        container.remove()
        if (originalOnLine) Object.defineProperty(dom.window.navigator, "onLine", originalOnLine)
        else delete (dom.window.navigator as { onLine?: unknown }).onLine
        document.documentElement.removeAttribute("data-still")
        delete document.documentElement.dataset.motion
    }
})

test("Tab-return uses clock-skew-safe leaseRemainingMs, preserves in-flight session fetches without aborting, and sign-out clears overview mode hints", async () => {
    let now = 1_700_000_000_000
    const dateNow = mock.method(Date, "now", () => now)
    const originalFetch = globalThis.fetch
    let visibility: DocumentVisibilityState = "visible"
    const originalVisibility = Object.getOwnPropertyDescriptor(document, "visibilityState")
    Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => visibility,
    })
    const client = {
        connectionState: () => ({ isWebSocketConnected: true, hasEverConnected: true, connectionRetries: 0 }),
        subscribeToConnectionState: () => () => {},
        close: async () => {},
        action: async () => new Promise(() => {}),
        mutation: async () => null,
        watchQuery: (ref: unknown, args: { serverId: string; family?: string }) => ({
            localQueryResult: () => result(getFunctionName(ref as never), args),
            onUpdate: () => () => {},
        }),
    } as unknown as ConvexReactClient
    // Client clock is 10 minutes ahead of server (expiresAt < now), while server reports 5m leaseRemainingMs
    const skewedSession = (): WebSession & { leaseRemainingMs: number } => ({
        sessionToken: "skew-tok",
        convexUrl: "https://synthetic.invalid",
        expiresAt: now - 10 * 60 * 1000,
        leaseRemainingMs: 5 * 60 * 1000,
        user: { id: "1", name: "Skew user" },
        mode: "single",
        servers: [servers[0]!],
    })
    let postCalls = 0
    const signals: AbortSignal[] = []
    let resolveInFlight: ((response: Response) => void) | undefined
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
        if (init?.method === "DELETE") return Response.json({ signedOut: true })
        postCalls += 1
        if (init?.signal) signals.push(init.signal)
        if (postCalls === 1) return Response.json(skewedSession())
        return new Promise<Response>((resolve) => {
            resolveInFlight = resolve
        })
    }) as typeof fetch

    const originalWindow = globalThis.window
    try {
        const ui = render(
            createElement(Dashboard, {
                clientFactory: () => client,
                location: {},
                navigate: () => {},
            }),
        )
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 10))
        })
        assert.equal(postCalls, 1)
        const account = () => ui.getByRole("button", { name: "Account: Skew user" })
        assert.ok(account())

        // Brief 1s hide with skewed client clock never triggers false stale-session lock
        visibility = "hidden"
        fireEvent(document, new window.Event("visibilitychange"))
        now += 1_000
        visibility = "visible"
        fireEvent(document, new window.Event("visibilitychange"))
        assert.equal(postCalls, 1)
        assert.equal(ui.queryByText("Checking your sign-in…"), null)

        // 65s return triggers silent revalidation; a duplicate focus event while in flight does NOT abort it (cancelRefetch: false)
        visibility = "hidden"
        fireEvent(document, new window.Event("visibilitychange"))
        now += 65_000
        visibility = "visible"
        fireEvent(document, new window.Event("visibilitychange"))
        assert.equal(postCalls, 2)
        assert.equal(ui.queryByText("Checking your sign-in…"), null)
        assert.ok(ui.getByText("Read only"))

        // Simulate a rapid focus/visibility re-entry while POST /api/session #2 is still in flight
        visibility = "hidden"
        fireEvent(document, new window.Event("visibilitychange"))
        now += 65_000
        visibility = "visible"
        fireEvent(window, new window.Event("focus"))
        assert.equal(postCalls, 2, "in-flight refresh is reused instead of cancelled and duplicated")
        assert.equal(signals[1]?.aborted, false, "in-flight POST /api/session signal is never aborted")

        await act(async () => {
            resolveInFlight?.(Response.json(skewedSession()))
            await new Promise((resolve) => setTimeout(resolve, 10))
        })
        assert.equal(ui.queryByText("Read only"), null)
        await click(account())

        // Sign-out clears neonflux.overview.mode:* keys alongside drafts and catalog cache
        window.sessionStorage.setItem("neonflux.overview.mode:2", "fresh")
        window.sessionStorage.setItem("other.keep", "yes")
        const replaced: string[] = []
        Object.defineProperty(globalThis, "window", {
            configurable: true,
            value: new Proxy(originalWindow, {
                get(target, prop) {
                    if (prop === "location")
                        return {
                            search: "",
                            href: "http://localhost:3000/",
                            origin: "http://localhost:3000",
                            pathname: "/",
                            hash: "",
                            replace: (href: string) => replaced.push(href),
                        }
                    const value = Reflect.get(target, prop)
                    return typeof value === "function" ? value.bind(target) : value
                },
            }),
        })
        await act(async () => {
            fireEvent.click(ui.getByRole("button", { name: "Sign out" }))
            await new Promise((resolve) => setTimeout(resolve, 10))
        })
        assert.deepEqual(replaced, ["/"])
        assert.equal(originalWindow.sessionStorage.getItem("neonflux.overview.mode:2"), null)
        assert.equal(originalWindow.sessionStorage.getItem("other.keep"), "yes")
        ui.unmount()
    } finally {
        Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow })
        globalThis.fetch = originalFetch
        dateNow.mock.restore()
        if (originalVisibility) Object.defineProperty(document, "visibilityState", originalVisibility)
        else delete (document as { visibilityState?: unknown }).visibilityState
    }
})

test("Search finds a section by what people call it, without unrelated matches", async () => {
    const { ui } = harness("single", servers.slice(0, 1))
    for (const [query, id, name] of [
        ["welcome", "greetings", "Greetings"],
        ["XP", "leveling", "Levels"],
        ["token", "mcp", "AI access"],
        ["birthday", "milestones", "Birthdays and anniversaries"],
        ["!automod", "moderation", "Moderation"],
        ["!ban", "moderation", "Moderation"],
        ["!lockdown", "lockdown", "Lockdown"],
    ] as const) {
        assert.equal(searchSections(query)[0], id)
        fireEvent.keyDown(window, { key: "k", ctrlKey: true })
        const palette = within(ui.getByRole("dialog"))
        fireEvent.change(palette.getByRole("combobox"), { target: { value: query } })
        assert.ok(palette.getAllByRole("option")[0]?.textContent?.includes(name))
        fireEvent.keyDown(window, { key: "Escape" })
    }
    assert.ok(!searchSections("welcome").includes("lockdown"))
    assert.ok(!searchSections("XP").includes("export"))
})

test("Multi-select stays open, reopens on click, removes by keyboard and announces the remaining selection", () => {
    const options = ["Red", "Green", "Blue"].map((name, index) => ({ id: String(index + 1), name }))
    const props = {
        label: "Channels",
        multiple: true,
        options,
        value: [] as string[],
        onChange: (ids: string[]) => {
            props.value = ids
            ui.rerender(createElement(SearchPicker, props))
        },
    }
    const ui = render(createElement(SearchPicker, props))
    const input = ui.getByRole("combobox")
    act(() => input.focus())
    fireEvent.keyDown(input, { key: "Enter" })
    assert.equal(input.getAttribute("aria-expanded"), "true")
    fireEvent.keyDown(input, { key: "Escape" })
    assert.equal(input.getAttribute("aria-expanded"), "false")
    fireEvent.click(input)
    fireEvent.click(ui.getByRole("option", { name: /Green/ }))
    fireEvent.keyDown(input, { key: "Enter" })
    assert.deepEqual(props.value, ["1", "2", "3"])
    fireEvent.keyDown(input, { key: "Backspace" })
    assert.deepEqual(props.value, ["1", "2"])
    assert.equal(document.activeElement, input)
    assert.match(ui.container.querySelector("[aria-live]")!.textContent!, /2 selected/)
})

test("One click that flips several switches saves them one after the other, and a refused one goes back alone with its reason", async () => {
    const { ui, saves } = harness("single", servers.slice(0, 1))
    await visit(ui, "alerts")
    // Every switch of the ready-made set changes at once, and the harness refuses the one for bots
    await click(ui.getByText("Active defense"))
    await waitFor(() => assert.equal(saves.sent.length, 8, "the ones after the refused one are sent too"))
    assert.equal(saves.most, 1, "never two saves at a time")
    const bots = within(ui.getByRole("region", { name: "An unknown bot joins", hidden: true }))
    assert.match((await bots.findByRole("alert", { hidden: true })).textContent!, /Save failed/)
    assert.equal(bots.getByRole<HTMLInputElement>("checkbox", { hidden: true }).checked, false)
    assert.equal(ui.queryByRole("complementary", { name: "Unsaved changes" }), null, "nothing is left to save")
})

test("A storage failure leaves edits reviewable and temporary until they fit again", async () => {
    const { ui } = harness("single", servers.slice(0, 1))
    await visit(ui, "general")
    const write = mock.method(window.Storage.prototype, "setItem", () => {
        throw new Error("Storage blocked")
    })
    try {
        fireEvent.change(prefix(ui), { target: { value: "%" } })
        assert.equal(hasTemporaryDraft(), true)
        const bar = ui.getByRole("complementary", { name: "Unsaved changes" })
        assert.ok(within(bar).getByText(/lost if you leave/))
        assert.ok(!bar.textContent?.includes("%"))
        assert.equal(prefix(ui).value, "%")
    } finally {
        write.mock.restore()
    }
    fireEvent.change(prefix(ui), { target: { value: "$" } })
    assert.equal(hasTemporaryDraft(), false)
    await visit(ui, "overview")
    assert.ok(saveBar(ui).getByText("Unsaved changes on 1 other page"))
    await visit(ui, "general")
    assert.equal(prefix(ui).value, "$")
})

test("Recent tasks stay with their server and account", async () => {
    const { ui, rerenderSession } = harness("multi")
    await act(async () => {
        fireEvent.click(ui.getByRole("link", { name: "Configure Synthetic Alpha" }))
    })
    await visit(ui, "general")
    await visit(ui, "overview")
    const recent = within(ui.getByRole("navigation", { name: "Recent pages" }))
    assert.equal(recent.getByRole("link", { name: /General/ }).getAttribute("href"), "/servers/2/general")
    await act(async () => {
        fireEvent.click(switchServer(ui))
    })
    await act(async () => {
        fireEvent.click(ui.getByRole("link", { name: "Configure Synthetic beta" }))
    })
    assert.equal(ui.queryByRole("navigation", { name: "Recent pages" }), null)
    await visit(ui, "general")
    await visit(ui, "overview")
    rerenderSession({ user: { id: "99", name: "Another account" } })
    assert.equal(ui.queryByRole("navigation", { name: "Recent pages" }), null)
})

test("Eviction retains an open form for review until it is stored again", async () => {
    const { ui } = harness("single", servers.slice(0, 1))
    await visit(ui, "general")
    let now = Date.now()
    const time = mock.method(Date, "now", () => ++now)
    try {
        fireEvent.change(prefix(ui), { target: { value: "%" } })
        act(() => {
            for (let index = 0; index < 50; index++)
                writeDraft({ userId: "1", serverId: "3", section: "custom" }, "form " + index, { index })
        })
        assert.equal(hasTemporaryDraft(), true)
        assert.ok(saveBar(ui).getByText("1 unsaved change"))
        assert.ok(saveBar(ui).getByText(/lost if you leave/))
        fireEvent.change(prefix(ui), { target: { value: "$" } })
        assert.equal(hasTemporaryDraft(), false)
    } finally {
        time.mock.restore()
    }
})

test("A single-server link to another server never loads the configured server's settings", () => {
    const { ui, live } = harness("single", servers.slice(0, 1), {}, undefined, {
        location: { server: "99", section: "general" },
        navigate: () => {},
    })
    assert.deepEqual(live(), [])
    assert.ok(ui.getByText(/server in this link is not available/))
    assert.equal(ui.getByRole("link", { name: "Configure Synthetic Alpha" }).getAttribute("href"), "/servers/2/general")
})

test("Signing out lets saves on their way finish, and asks when some still wait", async (context) => {
    const active: WebSession = {
        sessionToken: "synthetic-session",
        convexUrl: "https://synthetic.invalid",
        expiresAt: Date.now() + 60_000,
        user: { id: "1", name: "Synthetic user" },
        mode: "single",
        servers: servers.slice(0, 1),
    }
    let answer: (result: { saved: true; revision: number }) => void = () => {},
        signOuts = 0
    const client = {
        connectionState: () => ({ isWebSocketConnected: true }),
        subscribeToConnectionState: () => () => {},
        close: async () => {},
        mutation: async () => null,
        action: () =>
            new Promise((resolve) => {
                answer = resolve
            }),
        watchQuery: (ref: unknown, args: { serverId: string; family?: string }) => ({
            localQueryResult: () => result(getFunctionName(ref as never), args),
            onUpdate: () => () => {},
        }),
    } as unknown as ConvexReactClient
    context.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
        if (init?.method !== "DELETE") return Response.json(active)
        signOuts++
        // A refused sign-out keeps the page, which a test cannot leave
        return new Response(null, { status: 500 })
    })
    const asked: string[] = []
    let agrees = false
    context.mock.method(window, "confirm", (text: string) => {
        asked.push(text)
        return agrees
    })
    const ui = render(
        createElement(Dashboard, {
            clientFactory: () => client,
            initialBootstrap: { status: "authenticated", session: active, leaseRemainingMs: 60_000 } as never,
        }),
    )
    await waitFor(() => assert.ok(ui.getByRole("navigation", { name: "Areas" })))
    await visit(ui, "general")
    const savePrefix = async (value: string) => {
        fireEvent.change(prefix(ui), { target: { value } })
        await click(saveBar(ui).getByRole("button", { name: "Save" }))
    }
    const signOut = async () => {
        if (!ui.queryByRole("button", { name: /^Sign out$/ }))
            await click(ui.getByRole("button", { name: "Account: Synthetic user" }))
        await click(ui.getByRole("button", { name: /^Sign out$/ }))
    }
    context.mock.timers.enable({ apis: ["setTimeout"] })
    await savePrefix("?")
    await signOut()
    assert.equal(signOuts, 0, "the save goes first")
    await act(async () => answer({ saved: true, revision: 1 }))
    await act(async () => context.mock.timers.tick(100))
    assert.deepEqual([signOuts, asked.length], [1, 0])
    await savePrefix("$")
    await signOut()
    await act(async () => context.mock.timers.tick(5000))
    await act(async () => context.mock.timers.tick(100))
    assert.match(asked[0]!, /not saved yet/)
    assert.equal(signOuts, 1, "nobody is signed out without agreeing")
    agrees = true
    await signOut()
    await act(async () => context.mock.timers.tick(5000))
    await act(async () => context.mock.timers.tick(100))
    assert.equal(signOuts, 2)
    // What was typed and never sent is asked about before the sign-in ends, not after
    await act(async () => answer({ saved: true, revision: 2 }))
    agrees = false
    fireEvent.change(prefix(ui), { target: { value: "%" } })
    await signOut()
    await act(async () => context.mock.timers.tick(100))
    assert.match(asked.at(-1)!, /unsaved changes/)
    assert.equal(signOuts, 2)
})
