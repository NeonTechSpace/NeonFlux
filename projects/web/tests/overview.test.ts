import assert from "node:assert/strict"
import { afterEach, mock, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import { getFunctionName } from "convex/server"
import type { ConvexReactClient } from "convex/react"
import type { DashboardOverview, DashboardSetupCheck } from "@neonflux/backend/dashboard-contracts"
import type { ConnectionStatus } from "../src/live-client.ts"
import { OverviewSection } from "../src/overview.tsx"
import { OverviewLoadingShell } from "../src/section-skeleton.tsx"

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
    onMutation,
}: {
    overview?: DashboardOverview | undefined
    setupCheck?: DashboardSetupCheck | null | undefined
    setupCheckThrows?: boolean
    connected?: boolean
    connectionStatus?: ConnectionStatus | undefined
    onMutation?: ((name: string) => Promise<unknown>) | undefined
}) {
    const mutations: string[] = []
    let currentSetupCheck = setupCheck
    const setupListeners = new Set<() => void>()
    const client = {
        watchQuery: (ref: unknown) => {
            const name = getFunctionName(ref as never)
            return {
                localQueryResult: () => {
                    if (name === "dashboardViews:overview") return overview
                    if (setupCheckThrows) throw new Error("setupCheck query failed")
                    return currentSetupCheck
                },
                onUpdate: (listener: () => void) => {
                    if (name !== "dashboardViews:overview") {
                        setupListeners.add(listener)
                        return () => {
                            setupListeners.delete(listener)
                        }
                    }
                    return () => {}
                },
            }
        },
        mutation: async (ref: unknown) => {
            const name = getFunctionName(ref as never)
            mutations.push(name)
            return onMutation ? onMutation(name) : null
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
    const setSetupCheck = (next: DashboardSetupCheck | null | undefined) => {
        currentSetupCheck = next
        for (const listener of [...setupListeners]) listener()
    }
    return { ui, mutations, setSetupCheck }
}

test("PermissionCheck separates loading, offline, initial queued check, and background refresh over prior results", () => {
    // 1. Connecting with check=undefined shows skeleton loading status without Offline or spinning refresh
    const connecting = mountOverview({ connected: false, connectionStatus: "connecting", setupCheck: undefined })
    const connectingDock = connecting.ui.container.querySelector(".command-stage-dock") as HTMLElement
    assert.ok(within(connectingDock).getByText("Loading permission status…"))
    assert.ok(connectingDock.querySelector(".health-summary-bar"))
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

    // 3. Initial queued check with no prior checkedAt shows Asking NeonFlux… and disabled Checking… button
    const initialQueued = mountOverview({
        connected: true,
        connectionStatus: "live",
        setupCheck: { serverId: "2", state: "queued", requestedAt: 100, problems: [] },
    })
    const queuedDock = initialQueued.ui.container.querySelector(".command-stage-dock") as HTMLElement
    assert.ok(within(queuedDock).getByText("Asking NeonFlux to check its permissions…"))
    const queuedBtn = within(queuedDock).getByRole("button", { name: "Checking…" }) as HTMLButtonElement
    assert.equal(queuedBtn.disabled, true)
    assert.equal(queuedBtn.getAttribute("data-refreshing"), "true")
    cleanup()

    // 4. Queued check with prior checkedAt preserves prior warn status, problems list, and appends Checking…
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
    const warnSummary = warnStrip.querySelector(".health-summary") as HTMLElement
    assert.match(warnSummary.textContent ?? "", /1 item needs attention/)
    assert.match(warnSummary.textContent ?? "", /Checking…/)
    assert.ok(within(warnStrip).getByText("Moderation and safety: Grant Kick members to the NeonFlux role"))
    assert.equal(within(warnStrip).queryByText(/Asking NeonFlux/), null)
    const warnBtn = within(warnStrip).getByRole("button", { name: "Checking…" }) as HTMLButtonElement
    assert.equal(warnBtn.disabled, true)
    assert.equal(warnBtn.getAttribute("data-refreshing"), "true")
    cleanup()

    // 5. Queued check with prior healthy checkedAt preserves is-ok and summary with Checking…
    const refreshingOk = mountOverview({
        connected: true,
        connectionStatus: "live",
        setupCheck: { serverId: "2", state: "queued", requestedAt: 200, checkedAt: 100, problems: [] },
    })
    const okStrip = refreshingOk.ui.container.querySelector(".health-strip") as HTMLElement
    assert.ok(okStrip.classList.contains("is-ok"))
    const okSummary = okStrip.querySelector(".health-summary") as HTMLElement
    assert.match(okSummary.textContent ?? "", /No problems found/)
    assert.match(okSummary.textContent ?? "", /Checking…/)
    const okBtn = within(okStrip).getByRole("button", { name: "Checking…" }) as HTMLButtonElement
    assert.equal(okBtn.disabled, true)
    assert.equal(okBtn.getAttribute("data-refreshing"), "true")
})

test("Overview loading reserves compact bench geometry by default, honors fresh hint, and scopes catalog collapse animation to fresh servers", () => {
    // Loading without hint renders compact bench telemetry skeleton + compact mascot + skeleton action pills + grid skeleton
    const loadingActive = mountOverview({ overview: undefined, setupCheck: null })
    const stage = loadingActive.ui.container.querySelector(".command-stage") as HTMLElement
    assert.ok(stage.querySelector(".bench-stage-right .bench-telemetry.is-loading"))
    assert.ok(stage.querySelector(".bench-stage-right .mascot-stage.mascot-compact"))
    assert.equal(stage.querySelectorAll(".bench-metric-skeleton").length, 3)
    assert.ok(stage.querySelector(".bench-rail-skeleton"))
    assert.equal(stage.querySelectorAll(".command-cta-skeleton").length, 2)
    assert.equal(within(stage).queryByRole("link", { name: "Setup presets" }), null)
    assert.ok(loadingActive.ui.container.querySelector(".overview-skeleton-section"))
    cleanup()

    // Fresh server persists mode hint, so subsequent cold loading paints hero mascot directly with grid skeleton below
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
    assert.ok(loadingFresh.ui.container.querySelector(".overview-skeleton-section"))
    cleanup()

    // Active server clears fresh hint and omits data-interactive on overview-catalog-collapse
    const activeData: DashboardOverview = {
        serverId: "2",
        configured: true,
        sections: [{ id: "moderation", state: "on" }],
    }
    const active = mountOverview({ overview: activeData, setupCheck: null })
    assert.equal(window.sessionStorage.getItem("neonflux.overview.mode:2"), null)
    assert.equal(active.ui.container.querySelector(".overview-skeleton-section"), null)
    fireEvent.click(active.ui.getByRole("button", { name: /Browse all sections/ }))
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

test("PermissionCheck gives synchronous Frame-0 optimistic feedback before setupCheck:request resolves, blocks double clicks, and handles errors", async () => {
    const now = 500_000
    mock.method(Date, "now", () => now)
    let resolveRequest: ((value: unknown) => void) | undefined
    let rejectRequest: ((reason?: unknown) => void) | undefined
    const pending = mountOverview({
        connected: true,
        connectionStatus: "live",
        setupCheck: { serverId: "2", state: "done", requestedAt: now - 20_000, checkedAt: now - 20_000, problems: [] },
        onMutation: () =>
            new Promise((resolve, reject) => {
                resolveRequest = resolve
                rejectRequest = reject
            }),
    })
    const dock = pending.ui.container.querySelector(".command-stage-dock") as HTMLElement
    const btn = within(dock).getByRole("button", { name: "Check again" }) as HTMLButtonElement
    assert.equal(btn.disabled, false)
    assert.deepEqual(pending.mutations, [])

    // Click synchronously updates button and summary BEFORE the mutation promise resolves
    fireEvent.click(btn)
    const checkingBtn = within(dock).getByRole("button", { name: "Checking…" }) as HTMLButtonElement
    assert.equal(checkingBtn.disabled, true)
    assert.equal(checkingBtn.getAttribute("data-refreshing"), "true")
    assert.match(dock.querySelector(".health-summary")?.textContent ?? "", /No problems found.*Checking…/)
    assert.deepEqual(pending.mutations, ["setupCheck:request"])

    // Clicking again while in flight does not send a duplicate request
    fireEvent.click(checkingBtn)
    assert.deepEqual(pending.mutations, ["setupCheck:request"])

    // Resolving as queued keeps Checking… until live query delivers queued and then done with newer checkedAt
    await act(async () => {
        resolveRequest?.({ status: "queued" })
    })
    assert.equal(
        (within(dock).getByRole("button", { name: "Checking…" }) as HTMLButtonElement).getAttribute("data-refreshing"),
        "true",
    )

    await act(async () => {
        pending.setSetupCheck({
            serverId: "2",
            state: "queued",
            requestedAt: now + 50,
            checkedAt: now - 20_000,
            problems: [],
        })
    })
    assert.equal(
        (within(dock).getByRole("button", { name: "Checking…" }) as HTMLButtonElement).getAttribute("data-refreshing"),
        "true",
    )

    await act(async () => {
        pending.setSetupCheck({
            serverId: "2",
            state: "done",
            requestedAt: now + 50,
            checkedAt: now + 300,
            problems: [],
        })
    })
    const doneBtn = within(dock).getByRole("button", { name: "Check again" }) as HTMLButtonElement
    assert.equal(doneBtn.disabled, false)
    assert.equal(doneBtn.getAttribute("data-refreshing"), null)

    // Mutation rejection clears requesting, restores Check again, and shows an alert notice
    fireEvent.click(doneBtn)
    assert.equal(within(dock).getByRole("button", { name: "Checking…" }).getAttribute("data-refreshing"), "true")
    await act(async () => {
        rejectRequest?.(new Error("network down"))
    })
    const retryBtn = within(dock).getByRole("button", { name: "Check again" }) as HTMLButtonElement
    assert.equal(retryBtn.disabled, false)
    assert.equal(retryBtn.getAttribute("data-refreshing"), null)
    assert.equal(
        within(dock).getByRole("alert").textContent,
        "Could not request a permission check right now. Try again",
    )
    cleanup()

    // Clicking Check again on a failed check immediately switches summary to Asking NeonFlux… before resolve
    const failedPending = mountOverview({
        connected: true,
        connectionStatus: "live",
        setupCheck: { serverId: "2", state: "failed", requestedAt: now - 15_000, problems: [] },
        onMutation: () => new Promise(() => {}),
    })
    const failedDock = failedPending.ui.container.querySelector(".command-stage-dock") as HTMLElement
    fireEvent.click(within(failedDock).getByRole("button", { name: "Check again" }))
    assert.ok(within(failedDock).getByText("Asking NeonFlux to check its permissions…"))
    assert.equal(within(failedDock).getByRole("button", { name: "Checking…" }).getAttribute("data-refreshing"), "true")
})

test("PermissionCheck clears requesting, disables Check again during cooldown, and re-enables once retryAfterMs elapses", async (context) => {
    const now = 500_000
    context.mock.timers.enable({ apis: ["setTimeout", "Date"], now })
    let resolveRequest: ((value: unknown) => void) | undefined
    const cooled = mountOverview({
        connected: true,
        connectionStatus: "live",
        setupCheck: { serverId: "2", state: "done", requestedAt: now - 3_500, checkedAt: now - 3_500, problems: [] },
        onMutation: () =>
            new Promise((resolve) => {
                resolveRequest = resolve
            }),
    })
    const dock = cooled.ui.container.querySelector(".command-stage-dock") as HTMLElement
    fireEvent.click(within(dock).getByRole("button", { name: "Check again" }))
    assert.equal(within(dock).getByRole("button", { name: "Checking…" }).getAttribute("data-refreshing"), "true")

    await act(async () => {
        resolveRequest?.({ status: "cooldown", retryAfterMs: 6500 })
    })
    const btn = within(dock).getByRole("button", { name: "Check again" }) as HTMLButtonElement
    assert.equal(btn.disabled, true)
    assert.equal(btn.getAttribute("data-refreshing"), null)
    assert.match(dock.querySelector(".health-summary")?.textContent ?? "", /Checked just now · available in 7s/)
    // Spam-clicking during cooldown does not fire another mutation
    fireEvent.click(btn)
    assert.equal(cooled.mutations.length, 1)

    // Advancing past retryAfterMs re-enables Check again and clears the cooldown note
    await act(async () => {
        context.mock.timers.tick(6500)
    })
    assert.equal(btn.disabled, false)
    assert.equal((dock.querySelector(".health-summary")?.textContent ?? "").includes("Checked just now"), false)

    // Sub-second / 1-second remaining cooldown shows concise Checked just now without a countdown and re-enables on expiry
    fireEvent.click(btn)
    assert.equal(cooled.mutations.length, 2)
    await act(async () => {
        resolveRequest?.({ status: "cooldown", retryAfterMs: 800 })
    })
    assert.equal(btn.disabled, true)
    const summaryText = dock.querySelector(".health-summary")?.textContent ?? ""
    assert.match(summaryText, /Checked just now/)
    assert.equal(summaryText.includes("available in"), false)
    await act(async () => {
        context.mock.timers.tick(800)
    })
    assert.equal(btn.disabled, false)
})

test("SSR OverviewLoadingShell renders the overview skeleton grid below the dock and hydrates into OverviewSection with zero mismatches", async () => {
    const { renderToString } = await import("react-dom/server")
    const { hydrateRoot } = await import("react-dom/client")
    const ssrHtml = renderToString(createElement(OverviewLoadingShell))
    const container = document.createElement("div")
    document.body.appendChild(container)
    container.innerHTML = ssrHtml
    // Strip React 19 SSR image preload links hoisted into the fragment before hydrating into a div container
    for (const link of [...container.querySelectorAll('link[rel="preload"]')]) link.remove()

    assert.ok(container.querySelector(".command-stage"))
    assert.ok(container.querySelector(".command-stage-dock .health-strip .health-summary-bar"))
    assert.equal(container.querySelectorAll(".overview-skeleton-section .feature-card.is-skeleton").length, 6)

    const client = {
        watchQuery: () => ({
            localQueryResult: () => undefined,
            onUpdate: () => () => {},
        }),
        mutation: async () => null,
    } as unknown as ConvexReactClient
    const recoverableErrors: unknown[] = []
    let root: ReturnType<typeof hydrateRoot> | undefined
    try {
        await act(async () => {
            root = hydrateRoot(
                container,
                createElement(OverviewSection, {
                    section: "overview",
                    client,
                    sessionToken: "synthetic-session",
                    serverId: "2",
                    userId: "1",
                    connected: false,
                    connectionStatus: "connecting",
                    catalogLoading: false,
                    catalogError: false,
                    refreshCatalog: () => {},
                    sectionHref: (id) => `/servers/2/${id}`,
                    openSection: () => {},
                }),
                {
                    onRecoverableError: (error) => {
                        recoverableErrors.push(error)
                    },
                },
            )
        })
        assert.deepEqual(
            recoverableErrors,
            [],
            "OverviewSection hydrates over SSR OverviewLoadingShell with zero errors",
        )
        assert.ok(container.querySelector(".command-stage"))
        assert.ok(container.querySelector(".command-stage-dock .health-strip .health-summary-bar"))
        assert.equal(container.querySelectorAll(".overview-skeleton-section .feature-card.is-skeleton").length, 6)
    } finally {
        await act(async () => {
            root?.unmount()
        })
        container.remove()
    }
})
