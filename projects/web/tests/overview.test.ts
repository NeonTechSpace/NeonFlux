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

const region = (ui: ReturnType<typeof render>) => within(ui.getByRole("region", { name: "Needs you" }))
const again = (ui: ReturnType<typeof render>) => region(ui).getByRole("button", { name: /^Check/ }) as HTMLButtonElement
const line = (ui: ReturnType<typeof render>) =>
    (region(ui).queryByRole("alert") ?? region(ui).getByRole("status")).textContent ?? ""

test("The permission check tells loading, offline, a first check and a repeated one apart, and keeps earlier results", () => {
    const connecting = mountOverview({ connected: false, connectionStatus: "connecting", setupCheck: undefined })
    assert.equal(line(connecting.ui), "Loading permission status…")
    assert.equal(again(connecting.ui).disabled, true)
    assert.equal(again(connecting.ui).textContent, "Check again")
    cleanup()

    const offline = mountOverview({ connected: false, connectionStatus: "offline", setupCheck: undefined })
    assert.equal(line(offline.ui), "Offline. Waiting to check permissions…")
    assert.equal(again(offline.ui).disabled, true)
    cleanup()

    const first = mountOverview({
        connected: true,
        connectionStatus: "live",
        setupCheck: { serverId: "2", state: "queued", requestedAt: 100, problems: [] },
    })
    assert.equal(line(first.ui), "Asking NeonFlux to check its permissions…")
    assert.equal(again(first.ui).disabled, true)
    assert.equal(again(first.ui).textContent, "Checking…")
    cleanup()

    // While it checks again, what it found before stays
    const repeated = mountOverview({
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
    assert.equal(line(repeated.ui), "Checking again…")
    assert.ok(region(repeated.ui).getByText("Grant Kick members to the NeonFlux role"))
    assert.equal(again(repeated.ui).disabled, true)
    cleanup()

    const clear = mountOverview({
        connected: true,
        connectionStatus: "live",
        setupCheck: { serverId: "2", state: "done", requestedAt: 200, checkedAt: Date.now(), problems: [] },
    })
    assert.equal(line(clear.ui), "Permissions and role order are fine")
})

test("Home remembers that a server is new, so it opens the right way before its data arrives", () => {
    const loading = mountOverview({ overview: undefined, setupCheck: null })
    assert.equal(loading.ui.queryByRole("region", { name: "Ready-made sets" }), null)
    cleanup()
    mountOverview({
        overview: { serverId: "2", configured: false, sections: [{ id: "moderation", state: "off" }] },
        setupCheck: null,
    })
    assert.equal(window.sessionStorage.getItem("neonflux.overview.mode:2"), "fresh")
    cleanup()
    const known = mountOverview({ overview: undefined, setupCheck: null })
    assert.ok(known.ui.getByRole("region", { name: "Ready-made sets" }))
    cleanup()
    const active = mountOverview({
        overview: { serverId: "2", configured: true, sections: [{ id: "moderation", state: "on" }] },
        setupCheck: null,
    })
    assert.equal(window.sessionStorage.getItem("neonflux.overview.mode:2"), null)
    assert.equal(active.ui.queryByRole("region", { name: "Ready-made sets" }), null)
})

test("PermissionCheck handles query errors, disables Check again while loading, and respects cooldown on recent failed checks", async () => {
    // 1. Live query error with check=undefined renders unavailable error instead of hanging on Loading
    const errored = mountOverview({ connected: true, connectionStatus: "live", setupCheckThrows: true })
    assert.equal(line(errored.ui), "Permission check is unavailable right now")
    assert.equal(again(errored.ui).disabled, true)
    cleanup()

    // 2. Live connection while initial record is still loading disables Check again with data-connecting="true"
    const loadingLive = mountOverview({ connected: true, connectionStatus: "live", setupCheck: undefined })
    assert.equal(again(loadingLive.ui).disabled, true)
    fireEvent.click(again(loadingLive.ui))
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
        fireEvent.click(again(recentFailed.ui))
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
    const button = () => again(pending.ui)
    assert.equal(button().disabled, false)
    assert.deepEqual(pending.mutations, [])

    // Click synchronously updates button and summary BEFORE the mutation promise resolves
    fireEvent.click(button())
    const checking = () => {
        assert.equal(button().textContent, "Checking…")
        assert.equal(button().disabled, true)
    }
    checking()
    assert.equal(line(pending.ui), "Checking again…")
    assert.deepEqual(pending.mutations, ["setupCheck:request"])

    // Clicking again while in flight does not send a duplicate request
    fireEvent.click(button())
    assert.deepEqual(pending.mutations, ["setupCheck:request"])

    // Resolving as queued keeps Checking… until live query delivers queued and then done with newer checkedAt
    await act(async () => {
        resolveRequest?.({ status: "queued" })
    })
    checking()

    await act(async () => {
        pending.setSetupCheck({
            serverId: "2",
            state: "queued",
            requestedAt: now + 50,
            checkedAt: now - 20_000,
            problems: [],
        })
    })
    checking()

    await act(async () => {
        pending.setSetupCheck({
            serverId: "2",
            state: "done",
            requestedAt: now + 50,
            checkedAt: now + 300,
            problems: [],
        })
    })
    assert.equal(button().textContent, "Check again")
    assert.equal(button().disabled, false)

    // Mutation rejection clears requesting, restores Check again, and shows an alert notice
    fireEvent.click(button())
    checking()
    await act(async () => {
        rejectRequest?.(new Error("network down"))
    })
    assert.equal(button().textContent, "Check again")
    assert.equal(button().disabled, false)
    assert.equal(
        region(pending.ui).getByRole("alert").textContent,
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
    fireEvent.click(again(failedPending.ui))
    assert.equal(line(failedPending.ui), "Asking NeonFlux to check its permissions…")
    assert.equal(again(failedPending.ui).textContent, "Checking…")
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
    fireEvent.click(again(cooled.ui))
    assert.equal(again(cooled.ui).textContent, "Checking…")

    await act(async () => {
        resolveRequest?.({ status: "cooldown", retryAfterMs: 6500 })
    })
    const btn = again(cooled.ui)
    assert.equal(btn.disabled, true)
    assert.match(line(cooled.ui), /Checked just now · available in 7s/)
    // Spam-clicking during cooldown does not fire another mutation
    fireEvent.click(btn)
    assert.equal(cooled.mutations.length, 1)

    // Advancing past retryAfterMs re-enables Check again and clears the cooldown note
    await act(async () => {
        context.mock.timers.tick(6500)
    })
    assert.equal(btn.disabled, false)
    assert.equal(line(cooled.ui).includes("Checked just now"), false)

    // Sub-second / 1-second remaining cooldown shows concise Checked just now without a countdown and re-enables on expiry
    fireEvent.click(btn)
    assert.equal(cooled.mutations.length, 2)
    await act(async () => {
        resolveRequest?.({ status: "cooldown", retryAfterMs: 800 })
    })
    assert.equal(btn.disabled, true)
    const summaryText = line(cooled.ui)
    assert.match(summaryText, /Checked just now/)
    assert.equal(summaryText.includes("available in"), false)
    await act(async () => {
        context.mock.timers.tick(800)
    })
    assert.equal(btn.disabled, false)
})
