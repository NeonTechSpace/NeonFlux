import assert from "node:assert/strict"
import { afterEach, mock, test } from "node:test"
import { JSDOM } from "jsdom"
import { StrictMode, createElement } from "react"
import { getFunctionName } from "convex/server"
import type { ConvexReactClient } from "convex/react"
import { DashboardOverviewSection } from "@neonflux/contracts/setup"
import type {
    DashboardConfigurationSnapshot,
    DashboardOverview,
    DashboardRolesView,
    DashboardSetupCheck,
} from "@neonflux/backend/dashboard-contracts"
import type { WebSession } from "../src/dashboard-api.ts"
import { dashboardLocationFromPath, sectionDescriptions, searchSections } from "../src/dashboard-location.ts"
import { Dashboard, ManagedDashboard, ServerDashboard, dashboardHref, dashboardSearch } from "../src/dashboard.tsx"
import { AmbientLava, MotionToggle, useMotionEnabled, useMotionPreference } from "../src/ambient-lava.tsx"
import type { DashboardLocation, NavigateOptions } from "../src/dashboard.tsx"
import { navigation, preloadSections } from "../src/dashboard-sections.tsx"
import type { SectionId } from "../src/dashboard-sections.tsx"
import { SearchPicker } from "../src/search-picker.tsx"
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
const { render, fireEvent, cleanup, act, within, waitFor } = await import("@testing-library/react")
// Section code loads on first use. Loading it up front lets each render show its section at once
await preloadSections()
afterEach(() => {
    cleanup()
    window.sessionStorage.clear()
    window.localStorage.clear()
    setupCheck = null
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
function result(name: string, args: { serverId: string; family?: string }) {
    switch (name) {
        case "setupCheck:view":
            return setupCheck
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
) {
    const watched: string[] = [],
        active = new Map<number, string>(),
        mutations: string[] = []
    let next = 0
    const client = {
        connectionState: () => ({ isWebSocketConnected: true }),
        subscribeToConnectionState: () => () => {},
        action: async (_ref: unknown, args: { family?: string; operation?: { alert: string } }) => {
            if (args.family !== "alerts") return new Promise(() => {})
            if (args.operation?.alert === "bots") throw new Error("Rejected")
            return { applied: true, revision: 2 }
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
    const ui = render(createElement(ServerDashboard, props))
    return {
        ui,
        watched,
        mutations,
        live: () => [...active.values()].sort(),
        rerender: (routing: {
            location: DashboardLocation
            navigate: (location: DashboardLocation, options?: NavigateOptions) => void
        }) => ui.rerender(createElement(ServerDashboard, { ...props, ...routing })),
        rerenderSession: (change: Partial<WebSession>) =>
            ui.rerender(createElement(ServerDashboard, { ...props, session: { ...session, ...change } })),
    }
}
const nav = (ui: ReturnType<typeof render>, name: string) =>
    within(ui.getByRole("navigation", { name: "Configuration sections" })).getByRole("link", {
        name: new RegExp(`^${name}`),
    })
const navGroup = (ui: ReturnType<typeof render>, group: string) =>
    within(ui.getByRole("navigation", { name: "Configuration sections" })).getByRole("button", {
        name: new RegExp(`^${group}`),
    })

test("Multi-server mode opens on a server picker, a server opens on its overview, and the header switches back", async () => {
    const { ui, watched, live } = harness("multi")
    assert.ok(ui.getByRole("heading", { name: "Choose a server" }))
    assert.deepEqual(watched, [])
    assert.ok(ui.queryByRole("navigation", { name: "Configuration sections" }) === null)
    const alpha = ui.getByRole("link", { name: "Configure Synthetic Alpha" }),
        beta = ui.getByRole("link", { name: "Configure Synthetic beta" })
    assert.equal(alpha.getAttribute("href"), "/servers/2")
    assert.equal(beta.getAttribute("href"), "/servers/3")
    assert.equal(alpha.querySelector("img")?.getAttribute("src"), servers[0]!.icon)
    assert.ok(beta.querySelector("img") === null)
    assert.equal(beta.querySelector(".initials")?.textContent, "SB")
    await act(async () => {
        fireEvent.click(beta)
    })
    assert.ok(ui.getByRole("heading", { name: "Synthetic beta" }))
    assert.ok(ui.getByRole("heading", { name: "Overview" }))
    assert.deepEqual(live(), ["dashboardViews:overview:3", "setupCheck:view:3"])
    await act(async () => {
        fireEvent.click(nav(ui, "General"))
    })
    assert.ok(ui.getByRole("region", { name: "General" }))
    assert.ok(ui.getByRole("region", { name: "Bot nickname" }))
    assert.deepEqual(live(), [
        "dashboardConfiguration:snapshot:3:nickname",
        "dashboardPresence:list:3",
        "dashboardViews:general:3",
    ])
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Switch server" }))
    })
    assert.ok(ui.getByRole("heading", { name: "Choose a server" }))
    assert.deepEqual(live(), [])
})
test("Find a section searches across collapsed groups, Enter opens the first, Escape restores the groups and drafts survive", async () => {
    const { ui } = harness("single", servers.slice(0, 1))
    const navigationRegion = () => within(ui.getByRole("navigation", { name: "Configuration sections" }))
    const search = () => navigationRegion().getByRole("searchbox", { name: "Find a section" }) as HTMLInputElement
    const names = () =>
        navigationRegion()
            .queryAllByRole("link")
            .map((link) => link.textContent)
    // Only Overview + Basics (7 sections) start expanded on first visit
    assert.equal(names().length, 8)
    // A draft in one section keeps its marker when that section appears in the results, and survives moving by search
    await act(async () => {
        fireEvent.click(nav(ui, "General"))
    })
    fireEvent.change(prefix(ui), { target: { value: "$" } })
    fireEvent.change(search(), { target: { value: "gen" } })
    assert.ok(navigationRegion().queryByText("Basics") === null, "the groups are replaced")
    assert.deepEqual(
        names().map((label) => label?.replace(", unsaved draft", "")),
        ["General"],
    )
    assert.ok(nav(ui, "General").textContent?.includes("unsaved draft"))
    assert.equal(navigationRegion().getByRole("status").textContent, "1 section matches")
    // Enter opens the first result even when its group was collapsed
    await act(async () => {
        fireEvent.change(search(), { target: { value: "tickets" } })
    })
    assert.equal(navigationRegion().getByRole("status").textContent, "1 section matches")
    await act(async () => {
        fireEvent.keyDown(search(), { key: "Enter" })
    })
    assert.equal(nav(ui, "Tickets").getAttribute("aria-current"), "page")
    // Overview is included in the sidebar filter candidates
    await act(async () => {
        fireEvent.change(search(), { target: { value: "overview" } })
    })
    assert.deepEqual(names(), ["Overview"])
    await act(async () => {
        fireEvent.keyDown(search(), { key: "Enter" })
    })
    assert.equal(nav(ui, "Overview").getAttribute("aria-current"), "page")
    // No match says so, and Enter opens nothing
    fireEvent.change(search(), { target: { value: "zzzz" } })
    assert.deepEqual(names(), [])
    assert.ok(navigationRegion().getByText("No section matches"))
    assert.equal(navigationRegion().getByRole("status").textContent, "0 sections match")
    await act(async () => {
        fireEvent.keyDown(search(), { key: "Enter" })
    })
    // Escape clears the field and brings the groups back, with Community auto-expanded from visiting Tickets
    fireEvent.keyDown(search(), { key: "Escape" })
    assert.equal(search().value, "")
    assert.equal(navGroup(ui, "Basics").getAttribute("aria-expanded"), "true")
    assert.equal(navGroup(ui, "Community").getAttribute("aria-expanded"), "true")
    assert.equal(navGroup(ui, "Moderation").getAttribute("aria-expanded"), "false")
    assert.ok(navigationRegion().getByText("Basics"))
    assert.equal(navigationRegion().getByRole("status").textContent, "")
    assert.ok(nav(ui, "General").textContent?.includes("unsaved draft"))
    assert.equal(nav(ui, "Overview").getAttribute("aria-current"), "page", "Enter without a match opened nothing")
})
test("Sections that print DM commands learn from the session mode whether to name the server", async () => {
    for (const mode of ["single", "multi"] as const) {
        const { ui } = harness(mode)
        if (mode === "multi")
            await act(async () => {
                fireEvent.click(ui.getByRole("link", { name: "Configure Synthetic Alpha" }))
            })
        fireEvent.click(navGroup(ui, "Insights"))
        await act(async () => {
            fireEvent.click(nav(ui, "Server export"))
        })
        const command = await ui.findByText(mode === "multi" ? `!export --server ${servers[0]!.id}` : "!export")
        assert.equal(command.tagName, "CODE")
        cleanup()
        window.localStorage.clear()
    }
})
test("Only the open section keeps live subscriptions, whichever sections were opened before", async () => {
    const { ui, live } = harness("single", servers.slice(0, 1))
    const most = new Map<string, number>()
    for (const [group, items] of navigation) {
        if (navGroup(ui, group).getAttribute("aria-expanded") !== "true") fireEvent.click(navGroup(ui, group))
        for (const [id, name] of items) {
            await act(async () => {
                fireEvent.click(nav(ui, name))
            })
            assert.equal(nav(ui, name).getAttribute("aria-current"), "page")
            most.set(id, live().length)
            assert.ok(
                live().every((label) => !label.startsWith("dashboardViews:overview")),
                `${id} leaves the overview unsubscribed`,
            )
        }
    }
    assert.ok(
        Math.max(...most.values()) <= 3,
        `at most three live queries per section (section queries plus scoped presence), found ${JSON.stringify(Object.fromEntries(most))}`,
    )
    await act(async () => {
        fireEvent.click(nav(ui, "Greetings"))
    })
    assert.deepEqual(live(), [
        "dashboardConfiguration:snapshot:2:greetings",
        "dashboardPresence:list:2",
        "dashboardViews:templates:2",
    ])
    await act(async () => {
        fireEvent.click(nav(ui, "Reaction roles"))
    })
    assert.deepEqual(live(), ["dashboardPresence:list:2", "dashboardViews:roles:2"])
})
test("Section links come from the address, keep the browser's own handling for modified clicks and ignore unknown values", async () => {
    const moves: DashboardLocation[] = []
    const { ui, rerender } = harness("multi", servers, {}, undefined, {
        location: { server: "3", section: "rolepicker" },
        navigate: (location) => {
            moves.push(location)
        },
    })
    assert.ok(ui.getByRole("heading", { name: "Synthetic beta" }))
    assert.equal(nav(ui, "Role picker").getAttribute("aria-current"), "page")
    assert.equal(navGroup(ui, "Basics").getAttribute("aria-expanded"), "false")
    fireEvent.click(navGroup(ui, "Basics"))
    assert.equal(nav(ui, "General").getAttribute("href"), "/servers/3/general")
    assert.equal(nav(ui, "Overview").getAttribute("href"), "/servers/3")
    fireEvent.click(nav(ui, "General"))
    assert.deepEqual(moves, [{ server: "3", section: "general" }])
    fireEvent.click(navGroup(ui, "Community"))
    fireEvent.click(nav(ui, "Tickets"), { ctrlKey: true })
    assert.equal(moves.length, 1)
    rerender({
        location: { server: "99" },
        navigate: (location) => {
            moves.push(location)
        },
    })
    assert.ok(ui.getByText(/The server in this link is not available to you/))
    assert.ok(ui.getByRole("heading", { name: "Choose a server" }))
    assert.deepEqual(dashboardSearch({ server: "3", section: "logs" }), { server: "3", section: "logs" })
    assert.deepEqual(dashboardSearch({ server: "x", section: "unknown" }), { server: undefined, section: undefined })
    assert.equal(dashboardHref({ section: "overview" as SectionId }), "/")
    assert.equal(dashboardHref({ section: "logs" as SectionId }), "/logs")
})
test("Server links use clean paths and keep IDs too long for a number, as the bot and sign-in write them", () => {
    const id = "1546006414139338753",
        href = dashboardHref({ server: id, section: "general" as SectionId })
    assert.equal(href, `/servers/${id}/general`)
    assert.equal(dashboardHref({ server: id }), `/servers/${id}`)
    assert.deepEqual(dashboardLocationFromPath(href), { server: id, section: "general" })
    assert.deepEqual(dashboardLocationFromPath(`/servers/${id}`), { server: id })
    assert.deepEqual(dashboardLocationFromPath("/logs"), { section: "logs" })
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
    assert.ok(empty.getByRole("heading", { name: "No manageable servers" }))
    assert.equal(empty.getByRole("link", { name: "Add NeonFlux to a server" }).getAttribute("href"), invite)
    cleanup()
    const single = harness("single", [], { inviteUrl: invite }).ui
    assert.ok(single.getByText(/Manage community permission in a server with NeonFlux/))
    assert.ok(single.queryByRole("link") === null)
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
    assert.ok(ui.queryByRole("button", { name: "Switch server" }) === null)
    assert.ok(ui.getByRole("heading", { name: "Synthetic Alpha" }))
    assert.deepEqual(watched.sort(), ["dashboardViews:overview:2", "setupCheck:view:2"])
    assert.ok(ui.getByRole("heading", { name: "Needs setup" }))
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
    ui.getByRole("textbox", { name: /^Command prefix/ }) as HTMLInputElement
test("An unsaved draft survives leaving its section and switching servers, is marked, and discarding it loads the current settings", async () => {
    const { ui } = harness("multi")
    await act(async () => {
        fireEvent.click(ui.getByRole("link", { name: "Configure Synthetic Alpha" }))
    })
    await act(async () => {
        fireEvent.click(nav(ui, "General"))
    })
    fireEvent.change(prefix(ui), { target: { value: "$" } })
    await act(async () => {
        fireEvent.click(nav(ui, "Custom commands"))
    })
    assert.ok(nav(ui, "General").textContent?.includes("unsaved draft"))
    // The switch control names the drafts of the server being left, and says nothing for a server without any
    assert.ok(ui.getByText(/1 unsaved change.*storage limits/))
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Switch server" }))
    })
    await act(async () => {
        fireEvent.click(ui.getByRole("link", { name: "Configure Synthetic beta" }))
    })
    assert.equal(ui.getByRole("button", { name: "Switch server" }).hasAttribute("aria-describedby"), false)
    assert.equal(nav(ui, "Custom commands").getAttribute("aria-current"), "page")
    await act(async () => {
        fireEvent.click(nav(ui, "General"))
    })
    assert.equal(prefix(ui).value, "!", "drafts belong to their server")
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Switch server" }))
    })
    await act(async () => {
        fireEvent.click(ui.getByRole("link", { name: "Configure Synthetic Alpha" }))
    })
    assert.equal(nav(ui, "General").getAttribute("aria-current"), "page")
    await act(async () => {
        fireEvent.click(nav(ui, "General"))
    })
    assert.equal(prefix(ui).value, "$")
    assert.ok(ui.getByText(/Your earlier changes to this form were restored/))
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Discard draft" }))
    })
    assert.equal(prefix(ui).value, "!")
    assert.ok(!ui.queryByText(/Your earlier changes to this form were restored/), "the note leaves with the draft")
    assert.ok(!nav(ui, "General").textContent?.includes("unsaved draft"))
    assert.deepEqual(
        Array.from({ length: window.sessionStorage.length }, (_, i) => window.sessionStorage.key(i)).filter((key) =>
            key?.startsWith("neonflux.draft."),
        ),
        [],
    )
})
test("Another account signing in while a form has a draft opens a fresh form, and the draft is not stored for that account", async () => {
    const { ui, rerenderSession } = harness("single", servers.slice(0, 1))
    await act(async () => {
        fireEvent.click(nav(ui, "General"))
    })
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
    await act(async () => {
        fireEvent.click(nav(first.ui, "General"))
    })
    fireEvent.change(prefix(first.ui), { target: { value: "$" } })
    cleanup()
    const other = harness("single", servers.slice(0, 1), { user: { id: "9", name: "Another synthetic user" } })
    await act(async () => {
        fireEvent.click(nav(other.ui, "General"))
    })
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
    assert.ok(ui.getByText("Moderation and safety: Grant Kick members and Manage community to the NeonFlux role"))
    assert.ok(ui.getByText("Autorole: Move the NeonFlux role above @Member"))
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
    assert.ok(
        ui.getByText("Safety: The everyone role gives Ban members to every member. Remove it from the everyone role"),
    )
    assert.ok(
        ui.getByText(
            "Safety: @Member gives Administrator to 120 members. Remove it from the role, or keep it on a role only trusted staff hold",
        ),
    )
    assert.ok(
        ui.getByText(
            "Safety: The moderation staff role @Mods lacks Kick members and Ban members, so its members cannot run the !mod commands that need them. Grant them to the role, or choose other moderation staff roles in Moderation and safety",
        ),
    )
    assert.ok(
        ui.getByText(
            /^Safety: Fluxer skips its verification level for members who have any role, so Autorole and Reaction roles let members past it\. If you rely on the verification level/,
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
    const input = within(dialog).getByRole("searchbox", { name: "Jump to a section or server" })
    fireEvent.change(input, { target: { value: "audit" } })
    await act(async () => {
        fireEvent.keyDown(dialog, { key: "Enter" })
    })
    assert.ok(ui.queryByRole("dialog", { name: "Command palette" }) === null)
    assert.equal(nav(ui, "Audit log").getAttribute("aria-current"), "page")
    // Also jumps directly to another server in multi-server mode
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Open command palette" }))
    })
    const serverDialog = ui.getByRole("dialog", { name: "Command palette" })
    // Pressing Enter on the Esc close button must not navigate to the highlighted option
    const closeBtn = within(serverDialog).getByRole("button", { name: "Esc" })
    fireEvent.keyDown(closeBtn, { key: "Enter" })
    assert.equal(nav(ui, "Audit log").getAttribute("aria-current"), "page")
    fireEvent.change(within(serverDialog).getByRole("searchbox", { name: "Jump to a section or server" }), {
        target: { value: "Synthetic beta" },
    })
    await act(async () => {
        fireEvent.keyDown(serverDialog, { key: "Enter" })
    })
    assert.ok(ui.getByRole("heading", { name: "Synthetic beta" }))
})

test("Sidebar collapses cleanly and floating unsaved-changes bar jumps to and discards drafts", async () => {
    const { ui } = harness("single", servers.slice(0, 1))
    const toggle = ui.getByRole("button", { name: "Collapse sidebar" })
    assert.equal(toggle.getAttribute("aria-expanded"), "true")
    fireEvent.click(toggle)
    assert.equal(ui.getByRole("button", { name: "Expand sidebar" }).getAttribute("aria-expanded"), "false")
    assert.equal(window.localStorage.getItem("neonflux:sidebar-collapsed"), "1")
    fireEvent.click(ui.getByRole("button", { name: "Expand sidebar" }))
    window.localStorage.clear()
    await act(async () => {
        fireEvent.click(nav(ui, "General"))
    })
    fireEvent.change(prefix(ui), { target: { value: "$" } })
    await act(async () => {
        fireEvent.click(nav(ui, "Overview"))
    })
    const bar = ui.getByRole("complementary", { name: "Unsaved drafts" })
    fireEvent.click(within(bar).getByRole("button", { name: "Review 1 change" }))
    await act(async () => {
        fireEvent.click(within(bar).getByRole("button", { name: "General" }))
    })
    assert.equal(nav(ui, "General").getAttribute("aria-current"), "page")
    assert.equal(prefix(ui).value, "$")
    fireEvent.click(within(bar).getByRole("button", { name: "Review 1 change" }))
    fireEvent.click(
        within(ui.getByRole("complementary", { name: "Unsaved drafts" })).getByRole("button", {
            name: "Discard all drafts",
        }),
    )
    await act(async () => {
        fireEvent.click(
            within(ui.getByRole("complementary", { name: "Unsaved drafts" })).getByRole("button", {
                name: "Confirm discard all",
            }),
        )
    })
    assert.ok(ui.queryByRole("complementary", { name: "Unsaved drafts" }) === null)
    assert.equal(prefix(ui).value, "!")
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
        assert.equal(ui.queryByText("Live sync"), null)
        assert.equal(ui.container.querySelector(".server-sync"), null)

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
        assert.ok(ui.getByText("Account A"), "header stays mounted during silent background revalidation")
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
            assert.ok(ui.getByText("Account B"))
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
        assert.ok(ui.container.querySelector(".verifying-card .mascot-stage.mascot-compact"))
        assert.ok(ui.container.querySelector(".verifying-card .verifying-skeleton-row .skeleton-block"))
        assert.ok(ui.container.querySelector(".verifying-card .verifying-skeleton-row .skeleton-pill"))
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

test("AmbientLava falls back to a fresh 2D canvas when WebGL shader compilation fails", () => {
    const proto = window.HTMLCanvasElement.prototype
    const originalGetContext = proto.getContext
    const seenContexts: Array<{ canvas: unknown; type: string }> = []
    const lockedCanvases = new WeakSet<object>()
    let drew2D = 0
    proto.getContext = function (this: HTMLCanvasElement, type: string) {
        seenContexts.push({ canvas: this, type })
        if (type === "webgl") {
            lockedCanvases.add(this)
            // Simulate a WebGL context whose shader compilation fails after locking the canvas
            return {
                VERTEX_SHADER: 1,
                FRAGMENT_SHADER: 2,
                COMPILE_STATUS: 3,
                createShader: () => ({}),
                shaderSource: () => {},
                compileShader: () => {},
                getShaderParameter: () => false,
                deleteShader: () => {},
            } as unknown as WebGLRenderingContext
        }
        if (type === "2d") {
            if (lockedCanvases.has(this)) return null
            return {
                createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
                putImageData: () => {
                    drew2D++
                },
            } as unknown as CanvasRenderingContext2D
        }
        return null
    } as typeof proto.getContext
    try {
        const ui = render(createElement(AmbientLava, { enabled: false }))
        assert.equal(seenContexts.length, 2)
        assert.equal(seenContexts[0]!.type, "webgl")
        assert.equal(seenContexts[1]!.type, "2d")
        // 2D fallback must run on a freshly mounted canvas element, not the WebGL-locked one
        assert.notEqual(seenContexts[0]!.canvas, seenContexts[1]!.canvas)
        assert.ok(drew2D >= 1)
        assert.equal(ui.container.querySelector("canvas.ambient-lava")?.getAttribute("data-ready"), "1")
        ui.unmount()
    } finally {
        proto.getContext = originalGetContext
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

test("Mobile drawer locks body scroll, clears search on Escape without closing, and restores trigger focus on close", async () => {
    const { ui } = harness("single", servers.slice(0, 1))
    const trigger = ui.container.querySelector(".section-menu") as HTMLButtonElement
    await act(async () => {
        fireEvent.click(trigger)
    })
    assert.equal(trigger.getAttribute("aria-expanded"), "true")
    assert.equal(document.body.style.overflow, "hidden")
    const search = within(ui.getByRole("navigation", { name: "Configuration sections" })).getByRole("searchbox", {
        name: "Find a section",
    }) as HTMLInputElement
    fireEvent.change(search, { target: { value: "gen" } })
    await act(async () => {
        fireEvent.keyDown(search, { key: "Escape" })
    })
    assert.equal(search.value, "")
    assert.equal(trigger.getAttribute("aria-expanded"), "true", "first Escape clears search without closing drawer")
    await act(async () => {
        fireEvent.keyDown(window, { key: "Escape" })
    })
    assert.equal(trigger.getAttribute("aria-expanded"), "false")
    assert.equal(document.body.style.overflow, "")
    assert.equal(document.activeElement, trigger)
})

test("Mobile drawer section selection focuses content without stealing focus back to the trigger, traps Tab, and unlocks scroll on desktop resize", async () => {
    const originalMatchMedia = window.matchMedia
    let mediaListener: ((event: MediaQueryListEvent) => void) | undefined
    const mediaQuery = {
        matches: true,
        media: "(max-width: 900px)",
        addEventListener: (type: string, listener: (event: MediaQueryListEvent) => void) => {
            if (type === "change") mediaListener = listener
        },
        removeEventListener: (type: string, listener: (event: MediaQueryListEvent) => void) => {
            if (type === "change" && mediaListener === listener) mediaListener = undefined
        },
    }
    window.matchMedia = ((query: string) =>
        query === "(max-width: 900px)"
            ? mediaQuery
            : {
                  matches: false,
                  media: query,
                  addEventListener: () => {},
                  removeEventListener: () => {},
              }) as typeof window.matchMedia
    try {
        const { ui } = harness("single", servers.slice(0, 1))
        const trigger = ui.container.querySelector(".section-menu") as HTMLButtonElement
        const content = ui.container.querySelector(".content") as HTMLDivElement
        const drawerNav = ui.getByRole("navigation", { name: "Configuration sections" })

        // Choosing a section from the open drawer moves focus to content instead of returning to trigger
        await act(async () => {
            fireEvent.click(trigger)
        })
        assert.equal(trigger.getAttribute("aria-expanded"), "true")
        assert.equal(document.body.style.overflow, "hidden")
        await act(async () => {
            fireEvent.click(nav(ui, "General"))
        })
        assert.equal(trigger.getAttribute("aria-expanded"), "false")
        assert.equal(document.body.style.overflow, "")
        assert.equal(document.activeElement, content)

        // Reopen drawer and verify Shift+Tab and Tab wrap inside drawer focusable elements
        await act(async () => {
            fireEvent.click(trigger)
        })
        const closeBtn = within(drawerNav).getByRole("button", { name: "Close sections menu" })
        const lastFocusable = within(drawerNav).getByRole("button", { name: "Insights" })
        assert.equal(document.activeElement, closeBtn)
        const shiftTab = new window.KeyboardEvent("keydown", {
            key: "Tab",
            shiftKey: true,
            bubbles: true,
            cancelable: true,
        })
        fireEvent(closeBtn, shiftTab)
        assert.equal(shiftTab.defaultPrevented, true)
        assert.equal(document.activeElement, lastFocusable)
        const forwardTab = new window.KeyboardEvent("keydown", {
            key: "Tab",
            bubbles: true,
            cancelable: true,
        })
        fireEvent(lastFocusable, forwardTab)
        assert.equal(forwardTab.defaultPrevented, true)
        assert.equal(document.activeElement, closeBtn)

        // Widening the viewport past 900px closes the drawer and restores body overflow
        assert.ok(mediaListener)
        mediaQuery.matches = false
        await act(async () => {
            mediaListener!({ matches: false } as MediaQueryListEvent)
        })
        assert.equal(trigger.getAttribute("aria-expanded"), "false")
        assert.equal(document.body.style.overflow, "")
        assert.equal(mediaListener, undefined)
    } finally {
        window.matchMedia = originalMatchMedia
    }
})

test("Collapsed rail tooltip clears immediately when clicking a rail section link", async () => {
    const { ui } = harness("single", servers.slice(0, 1))
    try {
        fireEvent.click(ui.getByRole("button", { name: "Collapse sidebar" }))
        const generalLink = nav(ui, "General")
        generalLink.getBoundingClientRect = () =>
            ({
                top: 100,
                left: 0,
                right: 48,
                bottom: 132,
                width: 48,
                height: 32,
                x: 0,
                y: 100,
                toJSON: () => {},
            }) as DOMRect
        fireEvent.focus(generalLink)
        assert.ok(ui.container.querySelector(".sidebar-rail-tooltip"))
        await act(async () => {
            fireEvent.click(generalLink)
        })
        assert.equal(ui.container.querySelector(".sidebar-rail-tooltip"), null)
    } finally {
        window.localStorage.removeItem("neonflux:sidebar-collapsed")
    }
})

test("CommandPalette and SearchPicker preserve native Home/End caret movement when query is non-empty", async () => {
    const { ui } = harness("single", servers.slice(0, 1))
    await act(async () => {
        fireEvent.keyDown(window, { key: "k", ctrlKey: true })
    })
    const dialog = ui.getByRole("dialog", { name: "Command palette" })
    const paletteInput = within(dialog).getByRole("searchbox", { name: "Jump to a section" })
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

test("Overview active server shows Needs setup, Active features, and a category-filtered catalog with All (53)", () => {
    const { ui, live } = harness("single", servers.slice(0, 1))
    const allNavCount = navigation.reduce((sum, [, items]) => sum + items.length, 0)
    assert.equal(allNavCount, 53)
    assert.deepEqual(live(), ["dashboardViews:overview:2", "setupCheck:view:2"])
    assert.ok(ui.getByText(/1 of 3 tracked features are on/))
    const progress = ui.getByRole("progressbar", { name: "Features on" })
    assert.equal(progress.getAttribute("max"), "3")
    assert.equal(progress.getAttribute("value"), "1")

    const setupRegion = within(ui.getByRole("heading", { name: "Needs setup" }).closest("section")!)
    assert.equal(setupRegion.getAllByRole("link").length, 1)
    assert.ok(setupRegion.getByText("Custom commands"))
    assert.ok(setupRegion.getByText("Finish setup"))

    const activeRegion = within(ui.getByRole("heading", { name: "Active features" }).closest("section")!)
    assert.equal(activeRegion.getAllByRole("link").length, 1)
    assert.ok(activeRegion.getByText("Moderation and safety"))
    assert.ok(activeRegion.getByText("Configure"))

    assert.equal(ui.queryByRole("heading", { name: "All features and tools" }), null)
    fireEvent.click(ui.getByRole("button", { name: /Browse all sections/ }))
    const catalog = within(ui.getByRole("heading", { name: "All features and tools" }).closest("section")!)
    assert.ok(catalog.getByRole("button", { name: `All (${allNavCount})` }))
    // Default view shows only Basics (7 cards) rather than dumping all 53 at once
    assert.equal(catalog.getAllByRole("link").length, 7)
    assert.equal(catalog.getByRole("button", { name: "Basics" }).getAttribute("aria-pressed"), "true")

    // Switching category updates the visible cards cleanly
    fireEvent.click(catalog.getByRole("button", { name: "Moderation" }))
    assert.equal(catalog.getAllByRole("link").length, 10)
    // Off features never show noisy Off pills
    assert.equal(catalog.queryByText("Off"), null)

    // Filtering by Off searches across all categories
    fireEvent.click(catalog.getByRole("button", { name: "Off (1)" }))
    assert.equal(catalog.getAllByRole("link").length, 1)
    assert.ok(catalog.getByText("Message cleanup"))
    assert.equal(catalog.getByRole("link").getAttribute("data-state"), "off")

    // Inline search matches across all categories by title and plain-English description
    fireEvent.click(catalog.getByRole("button", { name: `All (${allNavCount})` }))
    const catalogSearch = catalog.getByRole("searchbox", { name: "Search features and tools" })
    fireEvent.change(catalogSearch, { target: { value: "transcripts" } })
    assert.equal(catalog.getAllByRole("link").length, 1)
    assert.ok(catalog.getByText("Tickets"))

    // Clearing search and selecting All categories shows all 53 sections
    fireEvent.change(catalogSearch, { target: { value: "" } })
    fireEvent.click(catalog.getByRole("button", { name: "All categories" }))
    assert.equal(catalog.getAllByRole("link").length, allNavCount)
})

test("Overview fresh server shows 3 quick-start presets and 4 starter features until Browse all sections is clicked", () => {
    const trackedIds = navigation.flatMap(([, items]) => items.map(([id]) => id)).slice(0, 39)
    overviewSections = trackedIds.map((id) => ({ id: id as DashboardOverview["sections"][number]["id"], state: "off" }))
    const { ui, live } = harness("single", servers.slice(0, 1))
    assert.deepEqual(live(), ["dashboardViews:overview:2", "setupCheck:view:2"])
    assert.ok(ui.getByText("No features are turned on yet. Pick a preset or turn on one feature below"))
    assert.equal(ui.container.querySelectorAll(".starter-card").length, 3)
    assert.equal(ui.container.querySelectorAll(".feature-card").length, 4)
    assert.equal(ui.queryByRole("heading", { name: "All features and tools" }), null)
    assert.ok(ui.getByRole("link", { name: "All 6 presets" }))
    const browseBtn = ui.getByRole("button", { name: "Browse all sections (53)" })
    assert.equal(browseBtn.getAttribute("aria-expanded"), "false")
    fireEvent.click(browseBtn)
    assert.equal(browseBtn.getAttribute("aria-expanded"), "true")
    const catalog = within(ui.getByRole("heading", { name: "All features and tools" }).closest("section")!)
    assert.ok(catalog.getByRole("button", { name: "All (53)" }))
    assert.equal(catalog.getAllByRole("link").length, 7)
    fireEvent.click(ui.getByRole("button", { name: "Hide feature catalog" }))
    assert.equal(ui.queryByRole("heading", { name: "All features and tools" }), null)
})

test("Collapsible sidebar groups default to Basics, persist toggles, mark collapsed drafts, auto-expand on navigation, and / opens palette", async () => {
    const { ui } = harness("single", servers.slice(0, 1))
    assert.equal(navGroup(ui, "Basics").getAttribute("aria-expanded"), "true")
    for (const group of ["Moderation", "Roles", "Messaging", "Community", "Insights"]) {
        assert.equal(navGroup(ui, group).getAttribute("aria-expanded"), "false")
    }
    fireEvent.click(navGroup(ui, "Moderation"))
    assert.equal(navGroup(ui, "Moderation").getAttribute("aria-expanded"), "true")
    assert.ok(nav(ui, "Moderation and safety"))
    const stored = JSON.parse(window.localStorage.getItem("neonflux:sidebar-groups") ?? "[]") as string[]
    assert.deepEqual(stored.sort(), ["Basics", "Moderation"])
    fireEvent.click(navGroup(ui, "Moderation"))
    assert.equal(navGroup(ui, "Moderation").getAttribute("aria-expanded"), "false")

    // Creating a draft in General and collapsing Basics shows the collapsed draft dot
    await act(async () => {
        fireEvent.click(nav(ui, "General"))
    })
    fireEvent.change(prefix(ui), { target: { value: "$" } })
    fireEvent.click(navGroup(ui, "Basics"))
    assert.equal(navGroup(ui, "Basics").getAttribute("aria-expanded"), "false")
    assert.ok(navGroup(ui, "Basics").querySelector(".nav-group-draft"))

    // Pressing / inside an input does not open the palette, while pressing / outside inputs opens it
    fireEvent.keyDown(prefix(ui), { key: "/" })
    assert.equal(ui.queryByRole("dialog", { name: "Command palette" }), null)
    await act(async () => {
        fireEvent.keyDown(window, { key: "/" })
    })
    const dialog = ui.getByRole("dialog", { name: "Command palette" })
    const paletteInput = within(dialog).getByRole("searchbox", { name: "Jump to a section" })
    fireEvent.change(paletteInput, { target: { value: "tickets" } })
    await act(async () => {
        fireEvent.keyDown(dialog, { key: "Enter" })
    })
    assert.equal(navGroup(ui, "Community").getAttribute("aria-expanded"), "true")
    assert.equal(nav(ui, "Tickets").getAttribute("aria-current"), "page")
    cleanup()

    // Direct landing on a non-Basics section with no stored preference opens only that section's group
    window.localStorage.clear()
    const directMod = harness("single", servers.slice(0, 1), undefined, undefined, {
        location: { server: "2", section: "moderation" },
        navigate: () => {},
    })
    assert.equal(navGroup(directMod.ui, "Moderation").getAttribute("aria-expanded"), "true")
    assert.equal(navGroup(directMod.ui, "Basics").getAttribute("aria-expanded"), "false")
    assert.equal(nav(directMod.ui, "Moderation and safety").getAttribute("aria-current"), "page")
})

test("Every navigation section has a plain-English description without em dashes, semicolons, or trailing periods", () => {
    const allIds = navigation.flatMap(([, items]) => items.map(([id]) => id))
    assert.equal(allIds.length, 53)
    for (const id of allIds) {
        const text = sectionDescriptions[id]
        assert.ok(text && text.length >= 20, `${id} has a clear description`)
        assert.equal(text.includes("\u2014"), false, `${id} contains no em dash`)
        assert.equal(text.includes(";"), false, `${id} contains no semicolon`)
        assert.equal(text.endsWith("."), false, `${id} has no trailing period`)
    }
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
    assert.ok(unavailable.ui.getByText(/Channel logs is unavailable/))
    assert.equal(
        unavailable.ui.getByRole("navigation", { name: "Member features" }).querySelector("[aria-current]"),
        null,
    )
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
    const member = ui.getByRole("link", { name: /Channel logs is unavailable in Member server/ })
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

test("CommandPalette tailors labels and empty copy for single-mode sections and member-view servers", async () => {
    const single = harness("single", servers.slice(0, 1))
    await act(async () => {
        fireEvent.keyDown(window, { key: "k", ctrlKey: true })
    })
    const singleDialog = single.ui.getByRole("dialog", { name: "Command palette" })
    const singleInput = within(singleDialog).getByRole("searchbox", { name: "Jump to a section" })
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
        fireEvent.click(member.ui.getByRole("button", { name: "Open command palette" }))
    })
    const memberDialog = member.ui.getByRole("dialog", { name: "Command palette" })
    const memberInput = within(memberDialog).getByRole("searchbox", { name: "Jump to a server" })
    assert.equal(memberInput.getAttribute("placeholder"), "Jump to a server…")
    assert.ok(within(memberDialog).getByRole("listbox", { name: "Matching servers" }))
    fireEvent.change(memberInput, { target: { value: "zzzzzz" } })
    assert.ok(within(memberDialog).getByText("No matching servers"))
})

test("Overview Clockwork Bench renders NeonFluxMascot, bench telemetry, state-aware actions, painted starter bays, and art-backed permission dock", async () => {
    setupCheck = {
        serverId: "2",
        state: "done",
        requestedAt: 1,
        checkedAt: 2,
        problems: [{ kind: "permissions", feature: "moderation", permissions: ["KickMembers"] }],
    }
    const active = harness("single", servers.slice(0, 1))
    assert.deepEqual(active.live(), ["dashboardViews:overview:2", "setupCheck:view:2"])
    const stage = active.ui.container.querySelector(".command-stage")
    assert.ok(stage)
    assert.equal(stage.hasAttribute("data-glass"), false)
    assert.equal(stage.classList.contains("panel"), false)
    assert.ok(stage.classList.contains("is-active"))
    assert.equal(stage.querySelector(".status-ring-wrap"), null)
    assert.equal(stage.querySelector(".stage-badge"), null)
    assert.equal(stage.querySelector(".live-jewel"), null)
    assert.equal(stage.querySelector(".stage-kicker-star"), null)
    const activeEyebrow = stage.querySelector(".stage-eyebrow")
    assert.ok(activeEyebrow?.classList.contains("is-setup"))
    assert.equal(activeEyebrow?.textContent, "Needs setup")

    const telemetry = stage.querySelector(".bench-telemetry")
    assert.equal(telemetry?.getAttribute("aria-hidden"), "true")
    assert.deepEqual(
        [...(telemetry?.querySelectorAll(".bench-metric-value") ?? [])].map((node) => node.textContent),
        ["1", "1", "1"],
    )
    assert.ok(telemetry?.querySelector(".bench-rail-on"))
    assert.ok(telemetry?.querySelector(".bench-rail-setup"))

    const withMotionEnabled = (fn: () => void) => {
        const originalElement = globalThis.Element
        const originalGetAnimations = dom.window.Element.prototype.getAnimations
        Object.defineProperty(globalThis, "Element", { value: dom.window.Element, configurable: true })
        dom.window.Element.prototype.getAnimations = () => []
        try {
            fn()
        } finally {
            dom.window.Element.prototype.getAnimations = originalGetAnimations
            if (originalElement === undefined) delete (globalThis as { Element?: unknown }).Element
            else Object.defineProperty(globalThis, "Element", { value: originalElement, configurable: true })
        }
    }
    const compactMascot = stage.querySelector(".bench-stage-right .mascot-stage.mascot-compact") as HTMLElement | null
    assert.ok(compactMascot)
    assert.equal(compactMascot.querySelector(".mascot-puddle"), null)
    assert.equal(compactMascot.classList.contains("is-boing"), false)
    withMotionEnabled(() => {
        fireEvent.click(compactMascot)
    })
    assert.equal(compactMascot.classList.contains("is-boing"), true)

    const finishSetupCta = within(stage as HTMLElement).getByRole("link", { name: "Finish setup" })
    assert.ok(within(stage as HTMLElement).getByRole("link", { name: "Setup presets" }))

    // Distinct active section silhouettes: horizontal setup strips, painted switchboard cards with quiet state tag, and crisp catalog
    assert.ok(active.ui.container.querySelector(".setup-strip-list .feature-card.state-setup .art-emblem"))
    const switchboardCard = active.ui.container.querySelector(".active-switchboard-grid .feature-card.state-on")
    assert.equal(switchboardCard?.hasAttribute("data-glass"), false)
    assert.ok(switchboardCard?.querySelector(".art-emblem"))
    assert.equal(switchboardCard?.querySelector(".live-jewel"), null)
    assert.equal(switchboardCard?.querySelector(".state-tag.on")?.textContent, "On")
    fireEvent.click(active.ui.getByRole("button", { name: /Browse all sections/ }))
    assert.ok(active.ui.container.querySelector(".catalog-search .icon"))
    assert.equal(active.ui.container.querySelector(".feature-card-arrow"), null)

    // Permission check lives inside the integrated dock with the alarm beacon when problems exist and toggles details cleanly
    const dock = stage.querySelector(".command-stage-dock")
    assert.ok(dock)
    assert.equal(dock.querySelector(".health-dot"), null)
    assert.equal(dock.querySelector(".health-art img")?.getAttribute("src"), "/art/b-25-errors-beacon.webp")
    assert.equal(dock.querySelector(".live-object-testing-flask"), null)
    const problemCopy = "Moderation and safety: Grant Kick members to the NeonFlux role"
    assert.ok(within(dock as HTMLElement).getByText(problemCopy))
    const toggleBtn = within(dock as HTMLElement).getByRole("button", { name: "Hide details" })
    assert.equal(toggleBtn.getAttribute("aria-expanded"), "true")
    fireEvent.click(toggleBtn)
    assert.equal(within(dock as HTMLElement).queryByText(problemCopy), null)
    const showBtn = within(dock as HTMLElement).getByRole("button", { name: "Show details" })
    assert.equal(showBtn.getAttribute("aria-expanded"), "false")
    fireEvent.click(showBtn)
    assert.ok(within(dock as HTMLElement).getByText(problemCopy))

    // State-aware primary CTA navigates directly to the first item needing setup (Custom commands)
    await act(async () => {
        fireEvent.click(finishSetupCta)
    })
    assert.equal(nav(active.ui, "Custom commands").getAttribute("aria-current"), "page")
    cleanup()

    // Active server with multiple setup items shows the count in Finish setup, and healthy checks show the testing flask
    overviewSections = [
        { id: "custom", state: "setup" },
        { id: "greetings", state: "setup" },
        { id: "moderation", state: "on" },
    ]
    setupCheck = {
        serverId: "2",
        state: "done",
        requestedAt: 1,
        checkedAt: Date.now(),
        problems: [],
    }
    const multiSetup = harness("single", servers.slice(0, 1))
    const multiStage = multiSetup.ui.container.querySelector(".command-stage")
    assert.equal(
        within(multiStage as HTMLElement)
            .getByRole("link", { name: "Review setup (2)" })
            .getAttribute("href"),
        "#overview-setup-title",
    )
    assert.ok(within(multiStage as HTMLElement).getByRole("link", { name: "Setup presets" }))
    const healthyDock = multiStage?.querySelector(".command-stage-dock")
    assert.ok(healthyDock?.querySelector(".live-object-testing-flask.health-art"))
    assert.equal(healthyDock?.querySelector('img[src="/art/b-25-errors-beacon.webp"]'), null)
    cleanup()

    // An active server with no setup issues offers the recent task and setup presets
    overviewSections = [
        { id: "moderation", state: "on" },
        { id: "logs", state: "on" },
        { id: "cleanup", state: "off" },
    ]
    setupCheck = null
    const allConfigured = harness("single", servers.slice(0, 1))
    const configuredStage = allConfigured.ui.container.querySelector(".command-stage")
    const liveEyebrow = configuredStage?.querySelector(".stage-eyebrow.is-live")
    assert.equal(liveEyebrow?.textContent, "Active server")
    assert.ok(within(configuredStage as HTMLElement).getByRole("link", { name: "Setup presets" }))
    assert.equal(
        within(configuredStage as HTMLElement)
            .getByRole("link", { name: "Resume Custom commands" })
            .getAttribute("href"),
        "/custom",
    )
    assert.equal(configuredStage?.querySelector(".bench-rail-setup"), null)
    const activeLogsScroll = allConfigured.ui.container.querySelector(
        ".active-switchboard-grid .live-object-logs-scroll",
    )
    assert.ok(activeLogsScroll)
    assert.equal(activeLogsScroll.querySelector("img")?.getAttribute("width"), "42")
    assert.equal(allConfigured.ui.container.querySelectorAll(".active-switchboard-grid .art-emblem").length, 1)
    cleanup()

    // Setup strip renders the painted logs scroll LiveObject when Channel logs needs setup
    overviewSections = [
        { id: "logs", state: "setup" },
        { id: "moderation", state: "on" },
    ]
    const setupLogs = harness("single", servers.slice(0, 1))
    const setupLogsScroll = setupLogs.ui.container.querySelector(".setup-strip-list .live-object-logs-scroll")
    assert.ok(setupLogsScroll)
    assert.equal(setupLogsScroll.querySelector("img")?.getAttribute("width"), "44")
    assert.equal(setupLogs.ui.container.querySelectorAll(".setup-strip-list .art-emblem").length, 0)
    cleanup()

    // Fresh server shows hero mascot, Explore presets CTA, painted starter bays with manifests, and horizontal quick-launch rows
    overviewSections = [
        { id: "moderation", state: "off" },
        { id: "leveling", state: "off" },
        { id: "tickets", state: "off" },
    ]
    const fresh = harness("single", servers.slice(0, 1))
    assert.deepEqual(fresh.live(), ["dashboardViews:overview:2", "setupCheck:view:2"])
    const freshStage = fresh.ui.container.querySelector(".command-stage")
    assert.ok(freshStage?.classList.contains("is-fresh"))
    assert.equal(freshStage?.hasAttribute("data-glass"), false)
    assert.equal(freshStage?.querySelector(".status-ring-wrap"), null)
    assert.equal(freshStage?.querySelector(".bench-telemetry"), null)
    const standbyEyebrow = freshStage?.querySelector(".stage-eyebrow.is-standby")
    assert.equal(standbyEyebrow?.textContent, "Get started")
    const heroMascot = freshStage?.querySelector(
        ".command-stage-main > .mascot-stage.mascot-hero",
    ) as HTMLElement | null
    assert.ok(heroMascot)
    withMotionEnabled(() => {
        fireEvent.click(heroMascot)
    })
    assert.equal(heroMascot.classList.contains("is-boing"), true)
    assert.ok(within(freshStage as HTMLElement).getByRole("link", { name: "Explore presets" }))
    assert.equal(
        within(freshStage as HTMLElement)
            .getByRole("link", { name: "Set up a welcome" })
            .getAttribute("href"),
        "/greetings",
    )
    const allPresetsLink = fresh.ui.getByRole("link", { name: "All 6 presets" })
    assert.ok(allPresetsLink.querySelector(".button-arrow"))
    const starterCards = [...fresh.ui.container.querySelectorAll(".starter-card")]
    assert.deepEqual(
        starterCards.map((card) => card.getAttribute("data-tone")),
        ["blue", "violet", "pink"],
    )
    assert.deepEqual(
        starterCards.map((card) => card.querySelector(".starter-card-cta")?.textContent),
        ["Preview safety bundle", "Preview community kit", "Preview support kit"],
    )
    assert.ok(
        starterCards.every(
            (card) =>
                !card.hasAttribute("data-glass") &&
                card.querySelector(".art-emblem img") !== null &&
                (card.querySelector(".starter-manifest")?.textContent?.length ?? 0) > 0 &&
                card.querySelectorAll(".starter-chip").length === 0,
        ),
    )
    const quickLaunchCards = [...fresh.ui.container.querySelectorAll(".quick-launch-grid .feature-card")]
    assert.deepEqual(
        quickLaunchCards.map((card) => card.querySelector(".feature-card-title")?.textContent),
        ["Greetings", "Reaction roles", "Channel logs", "Custom commands"],
    )
    assert.equal(fresh.ui.container.querySelectorAll(".quick-launch-grid .live-object-logs-scroll").length, 1)
    assert.equal(fresh.ui.container.querySelectorAll(".quick-launch-grid .art-emblem").length, 3)
})

test("Overview hides starter presets when configured is true even if all 40 features are off", () => {
    overviewSections = DashboardOverviewSection.literals.map((id) => ({ id, state: "off" }))
    overviewConfigured = true
    const { ui } = harness("single", servers.slice(0, 1))
    const stage = ui.container.querySelector(".command-stage")
    assert.ok(stage?.classList.contains("is-active"))
    assert.equal(stage?.classList.contains("is-fresh"), false)
    const eyebrow = stage?.querySelector(".stage-eyebrow")
    assert.equal(eyebrow?.textContent, "Configured")
    assert.equal(eyebrow?.classList.contains("is-standby"), true)
    assert.equal(eyebrow?.classList.contains("is-live"), false)
    assert.equal(stage?.querySelector(".bench-metric-value.is-live"), null)
    assert.equal(stage?.querySelector(".bench-rail-on"), null)
    assert.ok(ui.getByText("0 of 40 tracked features are on. Pick a preset or turn on a feature below"))
    assert.equal(ui.queryByRole("heading", { name: "Start with a preset" }), null)
    assert.equal(ui.queryByRole("heading", { name: "Or turn on one feature" }), null)
    assert.equal(ui.container.querySelectorAll(".starter-card").length, 0)
    fireEvent.click(ui.getByRole("button", { name: /Browse all sections/ }))
    assert.ok(ui.getByRole("heading", { name: "All features and tools" }))
})

test("Collapsing sidebar clears search, focuses expanded category header, uses GPU tooltip coords, and preserves category data-group", async () => {
    const { ui } = harness("single", servers.slice(0, 1))
    const navRegion = within(ui.getByRole("navigation", { name: "Configuration sections" }))
    const search = navRegion.getByRole("searchbox", { name: "Find a section" }) as HTMLInputElement
    fireEvent.change(search, { target: { value: "tickets" } })
    assert.equal(navRegion.queryByText("Basics"), null)

    // H1: collapsing sidebar clears search so the rail never gets trapped in search results
    fireEvent.click(ui.getByRole("button", { name: "Collapse sidebar" }))
    assert.equal(search.value, "")
    assert.ok(ui.container.querySelector(".nav-group[data-group='basics']"))

    // Collapsed tooltip sets CSS custom properties (--tip-x / --tip-y) for GPU transforms
    const generalLink = nav(ui, "General")
    assert.equal(generalLink.getAttribute("data-group"), "basics")
    generalLink.getBoundingClientRect = () =>
        ({
            top: 100,
            left: 0,
            right: 48,
            bottom: 132,
            width: 48,
            height: 32,
            x: 0,
            y: 100,
            toJSON: () => {},
        }) as DOMRect
    fireEvent.focus(generalLink)
    const tip = ui.container.querySelector(".sidebar-rail-tooltip") as HTMLElement | null
    assert.ok(tip)
    assert.equal(tip.style.getPropertyValue("--tip-x"), "58px")
    assert.equal(tip.style.getPropertyValue("--tip-y"), "116px")
    assert.equal(tip.style.top, "")
    assert.equal(tip.style.left, "")

    // M7 + clean rail a11y: .nav-rail-cat has no redundant title and focuses/scrolls the expanded group toggle
    const modRailCat = ui.getByRole("button", { name: "Expand Moderation section" })
    assert.equal(modRailCat.getAttribute("title"), null)
    const scrolled: HTMLElement[] = []
    const originalScroll = window.HTMLElement.prototype.scrollIntoView
    window.HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
        scrolled.push(this)
    }
    try {
        await act(async () => {
            fireEvent.click(modRailCat)
        })
        const modToggle = ui.container.querySelector('button[aria-controls="nav-group-moderation"]') as HTMLElement
        assert.ok(modToggle)
        assert.equal(modToggle.getAttribute("aria-expanded"), "true")
        assert.equal(document.activeElement, modToggle)
        assert.ok(scrolled.includes(modToggle))

        // Navigating to a section adds data-group onto section-stage
        await act(async () => {
            fireEvent.click(nav(ui, "Moderation and safety"))
        })
        const stage = ui.container.querySelector("header.section-stage")
        assert.equal(stage?.getAttribute("data-group"), "moderation")
    } finally {
        window.HTMLElement.prototype.scrollIntoView = originalScroll
    }
})

test("Escape closes CommandPalette without closing the mobile drawer, and CommandPalette groups categories with ServerIcon", async () => {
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
    const trigger = ui.container.querySelector(".section-menu") as HTMLButtonElement
    const content = ui.container.querySelector(".content") as HTMLElement
    await act(async () => {
        fireEvent.click(trigger)
    })
    assert.equal(trigger.getAttribute("aria-expanded"), "true")
    assert.equal(content.hasAttribute("inert"), true)

    // Open command palette while drawer is open
    await act(async () => {
        fireEvent.keyDown(window, { key: "k", ctrlKey: true })
    })
    const dialog = ui.getByRole("dialog", { name: "Command palette" })

    // Empty query groups sections by the 6 categories plus Overview with data-group attributes
    const groups = [...dialog.querySelectorAll(".palette-group")]
    const groupLabels = groups.map((node) => node.querySelector(".palette-group-label")?.textContent)
    assert.deepEqual(groupLabels, [
        "Overview",
        "Basics",
        "Moderation",
        "Roles",
        "Messaging",
        "Community",
        "Insights",
        "Servers",
    ])
    assert.equal(groups[1]?.getAttribute("data-group"), "basics")
    assert.equal(groups[2]?.getAttribute("data-group"), "moderation")

    // Servers use compact ServerIcon (no generic palette-server-mark) and avoid duplicate Current prefix
    assert.equal(dialog.querySelector(".palette-server-mark"), null)
    const serverGroup = groups.at(-1)!
    assert.ok(serverGroup.querySelector(".palette-server-icon"))
    const currentServerBtn = within(serverGroup as HTMLElement).getByRole("option", { name: /Alpha Guild/ })
    assert.equal(currentServerBtn.querySelector(".palette-badge.active")?.textContent, "Current")
    assert.equal(currentServerBtn.querySelector(".palette-item-meta")?.textContent, "Managed")

    // Searching preserves data-group on matching section rows
    const input = within(dialog).getByRole("searchbox", { name: "Jump to a section or server" })
    fireEvent.change(input, { target: { value: "audit" } })
    const auditOption = within(dialog).getByRole("option", { name: /Audit log/ })
    assert.equal(auditOption.getAttribute("data-group"), "insights")

    // L3: Escape closes only CommandPalette, keeping the mobile drawer open
    await act(async () => {
        fireEvent.keyDown(window, { key: "Escape" })
    })
    assert.equal(ui.queryByRole("dialog", { name: "Command palette" }), null)
    assert.equal(trigger.getAttribute("aria-expanded"), "true")
})

test("Fresh overview separates drafts from the catalog, links exact presets, and caps the rail at 100%", async () => {
    const trackedIds = DashboardOverviewSection.literals
    overviewSections = trackedIds.map((id) => ({ id, state: "off" }))
    const { ui } = harness("single", servers.slice(0, 1))
    // Starter card #3 avoids duplicate kicker/title and aligns manifests with presetsDomain
    const starterCards = [...ui.container.querySelectorAll(".starter-card")]
    assert.equal(starterCards[2]?.querySelector(".starter-card-kicker")?.textContent, "Help and tickets")
    assert.deepEqual(
        starterCards.map((card) => card.getAttribute("href")),
        ["/presets#preset-balanced", "/presets#preset-gaming", "/presets#preset-support"],
    )
    assert.equal(
        starterCards[0]?.querySelector(".starter-manifest")?.textContent,
        "AutoMod · Alt guard · Probation · Lockdown prep",
    )

    // Create a draft in General then return to Overview so drafts.size > 0
    await act(async () => {
        fireEvent.click(nav(ui, "General"))
    })
    fireEvent.change(prefix(ui), { target: { value: "$" } })
    await act(async () => {
        fireEvent.click(nav(ui, "Overview"))
    })
    // Pending changes are visible without expanding the full catalog
    assert.ok(ui.getByRole("heading", { name: "Pending changes" }))
    fireEvent.click(ui.getByRole("button", { name: /Browse all sections/ }))
    assert.ok(ui.getByRole("heading", { name: "All features and tools" }))
    const hideBtn = ui.getByRole("button", { name: "Hide feature catalog" })
    fireEvent.click(hideBtn)
    assert.equal(ui.queryByRole("heading", { name: "All features and tools" }), null)
    assert.ok(ui.getByRole("button", { name: "Browse all sections (53)" }))

    cleanup()

    // M1: rail width caps so onPercent + setupPercent never exceed 100%
    overviewSections = trackedIds.map((id, index) => ({ id, state: index === 0 ? "setup" : "on" }))
    const capped = harness("single", servers.slice(0, 1))
    const onBar = capped.ui.container.querySelector(".bench-rail-on") as HTMLElement
    const setupBar = capped.ui.container.querySelector(".bench-rail-setup") as HTMLElement
    assert.ok(onBar && setupBar)
    assert.ok(parseFloat(onBar.style.width) + parseFloat(setupBar.style.width) <= 100)
    fireEvent.click(capped.ui.getByRole("button", { name: /Browse all sections/ }))
    // Feature cards and category tabs carry data-group
    assert.equal(capped.ui.container.querySelector(".category-tab[data-group='basics']")?.textContent, "Basics")
    assert.ok(capped.ui.container.querySelector(".feature-card[data-group='basics']"))
})

test("Offline dashboard skips auto permission check, shows member offline banner with matching ServerIcon, and Overview handles errors cleanly", () => {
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
    assert.equal(ui.container.querySelector(".stage-eyebrow.is-error")?.textContent, "Unavailable")
    assert.ok(ui.getByText("Setup progress could not be loaded right now"))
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
    const headerIcon = memberUi.container.querySelector(".server-header .server-icon")
    assert.ok(headerIcon)
    assert.equal(headerIcon.classList.contains("large"), false)
})

test("DashboardTour hides Skip tour on the final step and uses primary button styling", async () => {
    const { ui } = harness("single", servers.slice(0, 1))
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Dashboard tour" }))
    })
    assert.ok(ui.getByRole("button", { name: "Skip tour" }))
    for (let step = 0; step < 4; step++) {
        await act(async () => {
            fireEvent.click(ui.getByRole("button", { name: "Next step" }))
        })
    }
    const finishBtn = ui.getByRole("button", { name: "Finish tour" })
    assert.equal(finishBtn.classList.contains("primary"), false)
    assert.equal(ui.queryByRole("button", { name: "Skip tour" }), null)
})

test("ServerDashboard renders shell without client, hides healthy connection badge while keeping 20x11 degraded states, shows draft-aware offline notice, and renders section skeletons", async () => {
    const managerSession: WebSession = {
        sessionToken: "synthetic-session",
        convexUrl: "https://synthetic.invalid",
        expiresAt: Date.now() + 5 * 60 * 1000,
        user: { id: "1", name: "Synthetic user" },
        mode: "single",
        servers: [servers[0]!],
    }

    // SSR / pre-mount without client paints full sidebar, header, Connecting… badge, compact Overview bench, permission dock, and grid skeleton
    const ssrUi = render(
        createElement(ServerDashboard, { session: managerSession, client: undefined, accessAvailable: true }),
    )
    assert.ok(ssrUi.getByRole("navigation", { name: "Configuration sections" }))
    assert.ok(ssrUi.getByRole("heading", { name: "Synthetic Alpha" }))
    assert.ok(ssrUi.getByText("Connecting…"))
    assert.ok(ssrUi.getByText("Loading setup progress…"))
    assert.equal(ssrUi.queryByText("Loading dashboard…"), null)
    assert.equal(ssrUi.queryByText(/Offline/), null)
    const ssrStage = ssrUi.container.querySelector(".command-stage")
    assert.ok(ssrStage?.querySelector(".command-stage-actions-skeleton"))
    assert.ok(ssrStage?.querySelector(".bench-stage-right .bench-telemetry.is-loading"))
    assert.ok(ssrStage?.querySelector(".bench-stage-right .mascot-stage.mascot-compact"))
    assert.equal(ssrStage?.querySelectorAll(".bench-metric-skeleton").length, 3)
    assert.ok(ssrStage?.querySelector(".bench-rail-skeleton"))
    const ssrDock = ssrStage?.querySelector(".command-stage-dock .health-strip") as HTMLElement | null
    assert.ok(ssrDock)
    assert.ok(within(ssrDock).getByText("Permission check"))
    assert.ok(within(ssrDock).getByText("Loading permission status…"))
    assert.ok(ssrDock.querySelector(".health-summary-bar"))
    assert.ok(ssrUi.container.querySelector(".overview-skeleton-section"))
    const connectingSvg = ssrUi.container.querySelector(".server-sync-wave")
    assert.equal(connectingSvg?.getAttribute("width"), "20")
    assert.equal(connectingSvg?.getAttribute("height"), "11")
    cleanup()

    // Non-overview fallback without client picks the matching SectionSkeleton variant for each section type
    for (const [sectionId, expectedClass, expectedLabel] of [
        ["moderation", ".section-skeleton.is-form", "Loading Moderation and safety…"],
        ["presets", ".section-skeleton.is-presets", "Loading Setup presets…"],
        ["analytics", ".section-skeleton.is-analytics", "Loading Analytics…"],
        ["structure", ".section-skeleton.is-structure", "Loading Server structure…"],
        ["audit", ".section-skeleton.is-table", "Loading Audit log…"],
        ["backup", ".section-skeleton.is-cards", "Loading Backup restore…"],
    ] as const) {
        const ssrSectionUi = render(
            createElement(ServerDashboard, {
                session: managerSession,
                client: undefined,
                accessAvailable: true,
                location: { section: sectionId },
                navigate: () => {},
            }),
        )
        assert.ok(ssrSectionUi.container.querySelector(expectedClass), `expected ${expectedClass} for ${sectionId}`)
        assert.ok(ssrSectionUi.getByText(expectedLabel))
        cleanup()
    }

    // Member view fallback without client uses matching SectionSkeleton variants
    const memberSkeletonSession: WebSession = {
        ...managerSession,
        servers: [],
        memberServers: [{ id: "5", name: "Member Guild", icon: null, features: ["rolepicker", "private", "profile"] }],
    }
    const ssrMemberUi = render(
        createElement(ServerDashboard, { session: memberSkeletonSession, client: undefined, accessAvailable: true }),
    )
    assert.ok(ssrMemberUi.container.querySelector(".section-skeleton.is-cards"))
    assert.ok(ssrMemberUi.getByText("Loading Choose your roles…"))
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
    const assertBadge = (label: string, cls: string) => {
        const badge = ui.container.querySelector(".server-sync")
        assert.ok(badge?.classList.contains(cls), `expected ${cls}`)
        assert.equal(badge?.querySelector(".server-sync-label")?.textContent, label)
        const svg = badge?.querySelector(".server-sync-wave")
        assert.equal(svg?.getAttribute("width"), "20")
        assert.equal(svg?.getAttribute("height"), "11")
    }

    // 1. Connecting: no offline banner
    assertBadge("Connecting…", "is-connecting")
    assert.equal(ui.container.querySelector(".notice-collapse"), null)

    // 2. Healthy live connection stays quiet (no misleading Live sync badge)
    await act(async () => {
        emit({ isWebSocketConnected: true, hasEverConnected: true, connectionRetries: 0 })
    })
    assert.equal(ui.container.querySelector(".server-sync"), null)
    assert.equal(ui.queryByText("Live sync"), null)
    assert.equal(ui.container.querySelector(".notice-collapse"), null)

    // 3. Reconnecting: no offline banner
    await act(async () => {
        emit({ isWebSocketConnected: false, hasEverConnected: true, connectionRetries: 1 })
    })
    assertBadge("Reconnecting…", "is-reconnecting")
    assert.equal(ui.container.querySelector(".notice-collapse"), null)

    // 4. Offline without drafts
    await act(async () => {
        emit({ isWebSocketConnected: false, hasEverConnected: true, connectionRetries: 2 })
    })
    assertBadge("Offline", "is-offline")
    assert.ok(ui.container.querySelector(".notice-collapse[data-state='open']"))
    assert.ok(ui.getByText("Offline. Reconnecting to NeonFlux… Saving is paused until the live connection returns"))

    // 5. Read only
    await act(async () => {
        emit({ isWebSocketConnected: true, hasEverConnected: true, connectionRetries: 0 })
    })
    ui.rerender(createElement(ServerDashboard, { session: managerSession, client, accessAvailable: false }))
    assertBadge("Read only", "is-readonly")
    assert.equal(ui.container.querySelector(".notice-collapse"), null)

    // Offline WITH an unsaved draft switches banner copy to reassure drafts are kept
    ui.rerender(createElement(ServerDashboard, { session: managerSession, client, accessAvailable: true }))
    await act(async () => {
        fireEvent.click(nav(ui, "General"))
    })
    fireEvent.change(prefix(ui), { target: { value: "$" } })
    await act(async () => {
        emit({ isWebSocketConnected: false, hasEverConnected: true, connectionRetries: 2 })
    })
    assert.ok(ui.getByText(/Offline.*Review unsaved changes/))

    // Unified .section-stage renders for Setup presets
    await act(async () => {
        fireEvent.click(nav(ui, "Setup presets"))
    })
    const presetsStage = ui.container.querySelector("header.section-stage")
    assert.ok(presetsStage)
    assert.equal(presetsStage.querySelector(".section-stage-title")?.textContent, "Setup presets")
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

test("Hydrating Dashboard with persisted sidebar state, unsaved drafts, and SSR bootstrap causes zero hydration mismatches", async () => {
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
    window.localStorage.setItem("neonflux:sidebar-collapsed", "1")
    window.localStorage.setItem("neonflux:sidebar-groups", JSON.stringify(["Moderation", "Insights"]))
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
        // Post-hydration effects restored persisted sidebar collapse, groups, motion, offline state, and draft bar
        assert.ok(container.querySelector(".layout.sidebar-collapsed"))
        assert.equal(
            container.querySelector('button[aria-controls="nav-group-moderation"]')?.getAttribute("aria-expanded"),
            "true",
        )
        assert.equal(
            container.querySelector('button[aria-controls="nav-group-insights"]')?.getAttribute("aria-expanded"),
            "true",
        )
        assert.ok(container.querySelector(".floating-draft-bar"))
        assert.equal(container.querySelector(".motion-toggle")?.getAttribute("aria-checked"), "false")
        assert.ok(container.querySelector(".server-sync.is-offline"))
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
        assert.ok(ui.getByText("Skew user"))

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
        assert.equal(ui.queryByText("Live sync"), null)
        assert.equal(ui.container.querySelector(".server-sync"), null)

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

test("Task results agree across sidebar, palette and Overview without unrelated subsequence matches", async () => {
    const { ui } = harness("single", servers.slice(0, 1))
    fireEvent.click(ui.getByRole("button", { name: /Browse all sections/ }))
    const sidebar = within(ui.getByRole("navigation", { name: "Configuration sections" }))
    const catalog = within(ui.getByRole("heading", { name: "All features and tools" }).closest("section")!)
    for (const [query, id, name] of [
        ["welcome", "greetings", "Greetings"],
        ["XP", "leveling", "Leveling"],
        ["token", "mcp", "MCP access"],
        ["birthday", "milestones", "Milestones"],
        ["!automod", "moderation", "Moderation and safety"],
    ] as const) {
        assert.equal(searchSections(query)[0], id)
        fireEvent.change(sidebar.getByRole("searchbox"), { target: { value: query } })
        fireEvent.change(catalog.getByRole("searchbox"), { target: { value: query } })
        const destination = "/" + id + (id === "moderation" ? "#form-automod-policy" : "")
        assert.equal(sidebar.getAllByRole("link")[0]?.getAttribute("href"), destination)
        assert.equal(catalog.getAllByRole("link")[0]?.getAttribute("href"), destination)
        fireEvent.keyDown(window, { key: "k", ctrlKey: true })
        const palette = within(ui.getByRole("dialog"))
        fireEvent.change(palette.getByRole("searchbox"), { target: { value: query } })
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

test("Review lists eight alert forms, opens folded controls and retains only failed and unsaved changes", async () => {
    const { ui } = harness("single", servers.slice(0, 1))
    fireEvent.click(navGroup(ui, "Moderation"))
    await act(async () => {
        fireEvent.click(nav(ui, "Security alerts"))
    })
    fireEvent.click(ui.getByText("Active defense"))
    const bar = within(ui.getByRole("complementary", { name: "Unsaved drafts" }))
    fireEvent.click(bar.getByRole("button", { name: "Review 8 changes" }))
    assert.equal(bar.getAllByText(/Off → On/).length, 8)
    fireEvent.click(bar.getByRole("button", { name: /^Unexpected bots/ }))
    const bots = ui.getByRole("region", { name: "Unexpected bots" })
    assert.equal(document.activeElement, bots)
    assert.equal(bots.closest("details")?.open, true)
    await act(async () => {
        fireEvent.submit(bots.querySelector("form")!)
    })
    assert.ok(within(bots).getByRole("alert"))
    const invites = ui.getByRole("region", { name: "Invite logs", hidden: true })
    await act(async () => {
        fireEvent.submit(invites.querySelector("form")!)
    })
    fireEvent.click(bar.getByRole("button", { name: "Review 7 changes" }))
    assert.ok(bar.getByRole("button", { name: /Unexpected bots.*Save failed/ }))
    assert.equal(bar.queryByRole("button", { name: /Invite logs/ }), null)
    fireEvent.click(within(bots).getByRole("checkbox"))
    assert.equal(bar.getAllByText(/Off → On/).length, 6)
})

test("A storage failure leaves edits reviewable and temporary until they fit again", async () => {
    const { ui } = harness("single", servers.slice(0, 1))
    await act(async () => {
        fireEvent.click(nav(ui, "General"))
    })
    const write = mock.method(window.Storage.prototype, "setItem", () => {
        throw new Error("Storage blocked")
    })
    try {
        fireEvent.change(prefix(ui), { target: { value: "%" } })
        assert.equal(hasTemporaryDraft(), true)
        const bar = ui.getByRole("complementary", { name: "Unsaved drafts" })
        assert.ok(within(bar).getByText(/lost on leaving/))
        assert.ok(!bar.textContent?.includes("%"))
        assert.equal(prefix(ui).value, "%")
    } finally {
        write.mock.restore()
    }
    fireEvent.change(prefix(ui), { target: { value: "$" } })
    assert.equal(hasTemporaryDraft(), false)
    await act(async () => {
        fireEvent.click(nav(ui, "Overview"))
    })
    assert.ok(ui.getByRole("heading", { name: "Pending changes" }))
    await act(async () => {
        fireEvent.click(nav(ui, "General"))
    })
    assert.equal(prefix(ui).value, "$")
})

test("Recent tasks stay with their server and account", async () => {
    const { ui, rerenderSession } = harness("multi")
    await act(async () => {
        fireEvent.click(ui.getByRole("link", { name: "Configure Synthetic Alpha" }))
    })
    await act(async () => {
        fireEvent.click(nav(ui, "General"))
    })
    await act(async () => {
        fireEvent.click(nav(ui, "Overview"))
    })
    const recent = ui.getByRole("heading", { name: "Recent tasks" }).parentElement!
    assert.equal(within(recent).getByRole("link", { name: "General" }).getAttribute("href"), "/servers/2/general")
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Switch server" }))
    })
    await act(async () => {
        fireEvent.click(ui.getByRole("link", { name: "Configure Synthetic beta" }))
    })
    assert.equal(ui.queryByRole("heading", { name: "Recent tasks" }), null)
    await act(async () => {
        fireEvent.click(nav(ui, "General"))
    })
    await act(async () => {
        fireEvent.click(nav(ui, "Overview"))
    })
    rerenderSession({ user: { id: "99", name: "Another account" } })
    assert.equal(ui.queryByRole("heading", { name: "Recent tasks" }), null)
})

test("Eviction retains an open form for review until it is stored again", async () => {
    const { ui } = harness("single", servers.slice(0, 1))
    await act(async () => {
        fireEvent.click(nav(ui, "General"))
    })
    let now = Date.now()
    const time = mock.method(Date, "now", () => ++now)
    try {
        fireEvent.change(prefix(ui), { target: { value: "%" } })
        act(() => {
            for (let index = 0; index < 50; index++)
                writeDraft({ userId: "1", serverId: "3", section: "custom" }, "form " + index, { index })
        })
        assert.equal(hasTemporaryDraft(), true)
        const review = within(ui.getByRole("complementary", { name: "Unsaved drafts" }))
        assert.ok(review.getByRole("button", { name: "Review 1 change" }))
        assert.ok(review.getByText(/lost on leaving/))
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
