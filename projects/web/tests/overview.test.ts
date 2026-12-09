import assert from "node:assert/strict"
import { afterEach, mock, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import { getFunctionName } from "convex/server"
import type { ConvexReactClient } from "convex/react"
import type { DashboardOverview, DashboardSetupCheck } from "@neonflux/backend/dashboard-contracts"
import type { ConnectionStatus } from "../src/live-client.ts"
import { OverviewSection } from "../src/overview.tsx"

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost:3000" })
for (const [name, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
}))
    Object.defineProperty(globalThis, name, { value, configurable: true })
const { render, fireEvent, cleanup, act, within } = await import("@testing-library/react")
afterEach(() => {
    cleanup()
    mock.restoreAll()
    window.sessionStorage.clear()
})

function mountOverview({
    overview,
    setupCheck,
    setupCheckThrows = false,
    connected = true,
    connectionStatus,
}: {
    overview?: DashboardOverview | undefined
    setupCheck?: DashboardSetupCheck | null | undefined
    setupCheckThrows?: boolean
    connected?: boolean
    connectionStatus?: ConnectionStatus | undefined
}) {
    const mutations: string[] = []
    const client = {
        watchQuery: (ref: unknown) => {
            const name = getFunctionName(ref as never)
            return {
                localQueryResult: () => {
                    if (name === "dashboardViews:overview") return overview
                    if (setupCheckThrows) throw new Error("setupCheck query failed")
                    return setupCheck
                },
                onUpdate: () => () => {},
            }
        },
        mutation: async (ref: unknown) => {
            mutations.push(getFunctionName(ref as never))
            return null
        },
    } as unknown as ConvexReactClient
    const ui = render(
        createElement(OverviewSection, {
            section: "overview",
            client,
            sessionToken: "synthetic-session",
            serverId: "2",
            userId: "1",
            connected,
            connectionStatus,
            catalogLoading: false,
            catalogError: false,
            refreshCatalog: () => {},
            sectionHref: (id) => `/servers/2/${id}`,
            openSection: () => {},
        }),
    )
    return { ui, mutations }
}

test("PermissionCheck separates loading, offline, initial queued check, and background refresh over prior results", () => {
    // 1. Connecting with check=undefined shows calm loading status without Offline or spinning refresh
    const connecting = mountOverview({ connected: false, connectionStatus: "connecting", setupCheck: undefined })
    const connectingDock = connecting.ui.container.querySelector(".command-stage-dock") as HTMLElement
    assert.ok(within(connectingDock).getByText("Loading permission status…"))
    assert.equal(within(connectingDock).queryByText(/Offline/), null)
    assert.equal(within(connectingDock).queryByText(/Asking NeonFlux/), null)
    const connectingBtn = within(connectingDock).getByRole("button", { name: "Check again" }) as HTMLButtonElement
    assert.equal(connectingBtn.disabled, true)
    assert.equal(connectingBtn.getAttribute("data-refreshing"), null)
    assert.equal(connectingBtn.getAttribute("data-connecting"), "true")
    cleanup()

    // 2. Offline with check=undefined shows Offline notice without data-connecting
    const offline = mountOverview({ connected: false, connectionStatus: "offline", setupCheck: undefined })
    const offlineDock = offline.ui.container.querySelector(".command-stage-dock") as HTMLElement
    assert.ok(within(offlineDock).getByText("Offline. Waiting to check permissions…"))
    const offlineBtn = within(offlineDock).getByRole("button", { name: "Check again" }) as HTMLButtonElement
    assert.equal(offlineBtn.disabled, true)
    assert.equal(offlineBtn.getAttribute("data-connecting"), null)
    cleanup()

    // 3. Initial queued check with no prior checkedAt shows Asking NeonFlux…
    const initialQueued = mountOverview({
        connected: true,
        connectionStatus: "live",
        setupCheck: { serverId: "2", state: "queued", requestedAt: 100, problems: [] },
    })
    const queuedDock = initialQueued.ui.container.querySelector(".command-stage-dock") as HTMLElement
    assert.ok(within(queuedDock).getByText("Asking NeonFlux to check its permissions…"))
    assert.equal(
        within(queuedDock).getByRole("button", { name: "Check again" }).getAttribute("data-refreshing"),
        "true",
    )
    cleanup()

    // 4. Queued check with prior checkedAt preserves prior warn status, problems list, and appends Refreshing…
    const refreshingWarn = mountOverview({
        connected: true,
        connectionStatus: "live",
        setupCheck: {
            serverId: "2",
            state: "queued",
            requestedAt: 200,
            checkedAt: 100,
            problems: [{ kind: "permissions", feature: "moderation", permissions: ["KickMembers"] }],
        },
    })
    const warnStrip = refreshingWarn.ui.container.querySelector(".health-strip") as HTMLElement
    assert.ok(warnStrip.classList.contains("is-warn"))
    assert.ok(within(warnStrip).getByText(/1 item needs attention/))
    assert.ok(within(warnStrip).getByText(/Refreshing…/))
    assert.ok(within(warnStrip).getByText("Moderation and safety: Grant Kick members to the NeonFlux role"))
    assert.equal(within(warnStrip).queryByText(/Asking NeonFlux/), null)
    assert.equal(within(warnStrip).getByRole("button", { name: "Check again" }).getAttribute("data-refreshing"), "true")
    cleanup()

    // 5. Queued check with prior healthy checkedAt preserves is-ok and summary with Refreshing…
    const refreshingOk = mountOverview({
        connected: true,
        connectionStatus: "live",
        setupCheck: { serverId: "2", state: "queued", requestedAt: 200, checkedAt: 100, problems: [] },
    })
    const okStrip = refreshingOk.ui.container.querySelector(".health-strip") as HTMLElement
    assert.ok(okStrip.classList.contains("is-ok"))
    assert.ok(within(okStrip).getByText(/No problems found/))
    assert.ok(within(okStrip).getByText(/Refreshing…/))
})

test("Overview loading reserves compact bench geometry by default, honors fresh hint, and scopes catalog collapse animation to fresh servers", () => {
    // Loading without hint renders compact bench telemetry skeleton + compact mascot + skeleton action pills
    const loadingActive = mountOverview({ overview: undefined, setupCheck: null })
    const stage = loadingActive.ui.container.querySelector(".command-stage") as HTMLElement
    assert.ok(stage.querySelector(".bench-stage-right .bench-telemetry.is-loading"))
    assert.ok(stage.querySelector(".bench-stage-right .mascot-stage.mascot-compact"))
    assert.deepEqual(
        [...stage.querySelectorAll(".bench-metric-value")].map((node) => node.textContent),
        ["--", "--", "--"],
    )
    assert.equal(stage.querySelectorAll(".command-cta-skeleton").length, 2)
    assert.equal(within(stage).queryByRole("link", { name: "Setup presets" }), null)
    cleanup()

    // Fresh server persists mode hint, so subsequent cold loading paints hero mascot directly
    const freshData: DashboardOverview = {
        serverId: "2",
        configured: false,
        sections: [{ id: "moderation", state: "off" }],
    }
    mountOverview({ overview: freshData, setupCheck: null })
    assert.equal(window.sessionStorage.getItem("neonflux.overview.mode:2"), "fresh")
    cleanup()

    const loadingFresh = mountOverview({ overview: undefined, setupCheck: null })
    assert.ok(loadingFresh.ui.container.querySelector(".command-stage-main > .mascot-stage.mascot-hero"))
    assert.equal(loadingFresh.ui.container.querySelector(".bench-telemetry"), null)
    cleanup()

    // Active server clears fresh hint and omits data-interactive on overview-catalog-collapse
    const activeData: DashboardOverview = {
        serverId: "2",
        configured: true,
        sections: [{ id: "moderation", state: "on" }],
    }
    const active = mountOverview({ overview: activeData, setupCheck: null })
    assert.equal(window.sessionStorage.getItem("neonflux.overview.mode:2"), null)
    const collapse = active.ui.container.querySelector(".overview-catalog-collapse")
    assert.ok(collapse)
    assert.equal(collapse.getAttribute("data-interactive"), null)
})

test("PermissionCheck handles query errors, disables Check again while loading, and respects cooldown on recent failed checks", async () => {
    // 1. Live query error with check=undefined renders unavailable error instead of hanging on Loading
    const errored = mountOverview({ connected: true, connectionStatus: "live", setupCheckThrows: true })
    const erroredDock = errored.ui.container.querySelector(".command-stage-dock") as HTMLElement
    const erroredStrip = erroredDock.querySelector(".health-strip") as HTMLElement
    assert.ok(erroredStrip.classList.contains("is-error"))
    assert.equal(within(erroredDock).getByRole("alert").textContent, "Permission check is unavailable right now")
    assert.equal(within(erroredDock).queryByText(/Loading permission status/), null)
    const erroredBtn = within(erroredDock).getByRole("button", { name: "Check again" }) as HTMLButtonElement
    assert.equal(erroredBtn.disabled, true)
    assert.equal(erroredBtn.getAttribute("data-connecting"), null)
    cleanup()

    // 2. Live connection while initial record is still loading disables Check again with data-connecting="true"
    const loadingLive = mountOverview({ connected: true, connectionStatus: "live", setupCheck: undefined })
    const loadingDock = loadingLive.ui.container.querySelector(".command-stage-dock") as HTMLElement
    const loadingBtn = within(loadingDock).getByRole("button", { name: "Check again" }) as HTMLButtonElement
    assert.equal(loadingBtn.disabled, true)
    assert.equal(loadingBtn.getAttribute("data-connecting"), "true")
    fireEvent.click(loadingBtn)
    assert.deepEqual(loadingLive.mutations, [])
    cleanup()

    // 3. Recent failed check skips automatic retry within 60s, while manual Check again still runs
    const now = 500_000
    mock.method(Date, "now", () => now)
    const recentFailed = mountOverview({
        connected: true,
        connectionStatus: "live",
        setupCheck: { serverId: "2", state: "failed", requestedAt: now - 15_000, problems: [] },
    })
    await act(async () => {})
    assert.deepEqual(recentFailed.mutations, [])
    await act(async () => {
        fireEvent.click(
            within(recentFailed.ui.container.querySelector(".command-stage-dock") as HTMLElement).getByRole("button", {
                name: "Check again",
            }),
        )
    })
    assert.deepEqual(recentFailed.mutations, ["setupCheck:request"])
    cleanup()

    // 4. Stale failed check (>= 60s old) automatically requests a fresh check
    const staleFailed = mountOverview({
        connected: true,
        connectionStatus: "live",
        setupCheck: { serverId: "2", state: "failed", requestedAt: now - 65_000, problems: [] },
    })
    await act(async () => {})
    assert.deepEqual(staleFailed.mutations, ["setupCheck:request"])
})
