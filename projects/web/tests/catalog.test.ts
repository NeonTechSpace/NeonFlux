import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement, StrictMode } from "react"
import { getFunctionName } from "convex/server"
import type { ConvexReactClient } from "convex/react"
import type { DashboardCatalog } from "@neonflux/backend/dashboard-contracts"
import {
    CATALOG_CACHE_PREFIX,
    CATALOG_FRESH_MS,
    CATALOG_REFRESH_MS,
    CATALOG_WAIT_MS,
    CatalogRefreshProvider,
    clearCatalogCache,
    useCatalog,
    useInviteReturn,
} from "../src/catalog.tsx"
import type { CatalogClock } from "../src/catalog.tsx"
import { SearchPicker } from "../src/search-picker.tsx"

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost:3000" })
for (const [name, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
}))
    Object.defineProperty(globalThis, name, { value, configurable: true })
const { render, fireEvent, cleanup, act } = await import("@testing-library/react")
afterEach(() => {
    cleanup()
    window.sessionStorage.clear()
})

// A clock the test moves by hand, so the wait between catalog calls never depends on real time
function manualClock() {
    let now = 0,
        next = 0
    const timers = new Map<number, { at: number; run: () => void }>()
    const clock: CatalogClock = {
        now: () => now,
        setTimeout: (run, ms) => {
            timers.set(++next, { at: now + ms, run })
            return next
        },
        clearTimeout: (id) => {
            timers.delete(id as number)
        },
    }
    return {
        clock,
        pending: () => timers.size,
        advance: async (ms: number) => {
            now += ms
            for (const [id, timer] of [...timers])
                if (timer.at <= now) {
                    timers.delete(id)
                    await act(async () => {
                        timer.run()
                    })
                }
        },
    }
}
// Every catalog call stays open until the test answers it
function catalogClient() {
    const calls: Array<{ serverId: string; resolve: (value: DashboardCatalog) => void }> = [],
        views = new Map<string, unknown>(),
        listeners = new Set<() => void>()
    // Every answer is an old one to the backend's clock, so only the page's own copy can be fresh
    let clock = -1e12
    const client = {
        watchQuery: (_ref: unknown, { serverId }: { serverId: string }) => ({
            localQueryResult: () => views.get(serverId) ?? null,
            onUpdate: (listener: () => void) => {
                listeners.add(listener)
                return () => listeners.delete(listener)
            },
        }),
        mutation: async (ref: unknown, { serverId }: { serverId: string }) => {
            assert.equal(getFunctionName(ref as never), "dashboardCatalog:request")
            const requestedAt = ++clock
            calls.push({
                serverId,
                resolve: (catalog) => {
                    views.set(serverId, { serverId, state: "done", requestedAt, checkedAt: requestedAt, catalog })
                    listeners.forEach((listener) => listener())
                },
            })
            return { status: "queued", requestedAt, expiresAt: requestedAt + 120000, remainingMs: 120000 }
        },
    } as unknown as ConvexReactClient
    return {
        client,
        calls,
        answer: async (index: number, roles: string[]) => {
            await act(async () => {
                calls[index]!.resolve({
                    serverId: calls[index]!.serverId,
                    channels: [],
                    roles: roles.map((name, position) => ({ id: String(40 + position), name, position })),
                })
            })
        },
    }
}
function Harness({
    client,
    clock,
    serverId = "2",
}: {
    client: ConvexReactClient
    clock: CatalogClock
    serverId?: string
}) {
    const state = useCatalog(client, "synthetic-session", serverId, true, clock)
    return createElement(
        CatalogRefreshProvider,
        { value: state },
        createElement(SearchPicker, {
            catalog: true,
            label: "Reward role",
            options: (state.catalog?.roles ?? []).map((role) => ({ id: role.id, name: role.name })),
            value: [],
            loading: state.loading,
            onChange: () => {},
        }),
        createElement(SearchPicker, {
            label: "Timezone",
            options: [{ id: "UTC", name: "UTC" }],
            value: [],
            onChange: () => {},
        }),
        createElement("p", { role: "status" }, state.refreshed ? "Channel and role lists refreshed" : ""),
    )
}
// The list is loaded again from the end of the opened choices
const refreshButton = (ui: ReturnType<typeof render>) => {
    fireEvent.click(ui.getByRole("combobox", { name: "Reward role" }))
    return ui.getByRole("button", { name: "Refresh channels and roles for Reward role" }) as HTMLButtonElement
}

test("The catalog loads once per server and a refresh makes one call while keeping the loaded lists usable", async () => {
    const time = manualClock(),
        live = catalogClient()
    const ui = render(createElement(Harness, { client: live.client, clock: time.clock }))
    assert.equal(live.calls.length, 1)
    assert.ok(ui.queryByRole("button", { name: /Timezone/ }) === null, "only channel and role pickers offer a refresh")
    await live.answer(0, ["Red"])
    await time.advance(CATALOG_REFRESH_MS)
    fireEvent.click(refreshButton(ui))
    assert.equal(live.calls.length, 2)
    assert.equal(refreshButton(ui).disabled, true)
    assert.equal(refreshButton(ui).textContent, "Loading again…")
    // The old list stays searchable while the refresh runs
    assert.equal((ui.getByRole("combobox", { name: "Reward role" }) as HTMLInputElement).disabled, false)
    await live.answer(1, ["Red", "Blue"])
    fireEvent.change(ui.getByRole("combobox", { name: "Reward role" }), { target: { value: "blu" } })
    assert.ok(ui.getByRole("option", { name: "Blue" }))
    assert.equal(ui.getByRole("status").textContent, "Channel and role lists refreshed")
    // Nothing polls: Time passing makes no further calls
    await time.advance(10 * CATALOG_REFRESH_MS)
    assert.equal(live.calls.length, 2)
    assert.equal(time.pending(), 0)
})

test("A refresh soon after the previous call waits and then makes exactly one call", async () => {
    const time = manualClock(),
        live = catalogClient()
    const ui = render(createElement(Harness, { client: live.client, clock: time.clock }))
    await live.answer(0, ["Red"])
    await time.advance(1000)
    fireEvent.click(refreshButton(ui))
    assert.equal(live.calls.length, 1, "the wait after the first call is not over")
    assert.equal(refreshButton(ui).disabled, true)
    fireEvent.click(refreshButton(ui))
    await time.advance(CATALOG_REFRESH_MS - 1001)
    assert.equal(live.calls.length, 1)
    await time.advance(1)
    assert.equal(live.calls.length, 2)
    await live.answer(1, ["Red"])
    assert.equal(refreshButton(ui).disabled, false)
})

test("Switching servers drops a pending refresh and loads the new server once", async () => {
    const time = manualClock(),
        live = catalogClient()
    const ui = render(createElement(Harness, { client: live.client, clock: time.clock }))
    await live.answer(0, ["Red"])
    fireEvent.click(refreshButton(ui))
    ui.rerender(createElement(Harness, { client: live.client, clock: time.clock, serverId: "3" }))
    assert.deepEqual(
        live.calls.map((call) => call.serverId),
        ["2", "3"],
    )
    await time.advance(CATALOG_REFRESH_MS)
    assert.deepEqual(
        live.calls.map((call) => call.serverId),
        ["2", "3"],
    )
})

test("Coming back from the bot invitation refreshes once, and a later return without an invitation does nothing", async () => {
    let returns = 0
    function Invite() {
        const mark = useInviteReturn(() => {
            returns++
        })
        return createElement(
            "a",
            {
                href: "#invite",
                onClick: (event: { preventDefault: () => void }) => {
                    event.preventDefault()
                    mark()
                },
            },
            "Add NeonFlux to a server",
        )
    }
    const ui = render(createElement(Invite))
    fireEvent(window, new window.Event("focus"))
    assert.equal(returns, 0)
    fireEvent.click(ui.getByRole("link", { name: "Add NeonFlux to a server" }))
    fireEvent(window, new window.Event("focus"))
    fireEvent(document, new window.Event("visibilitychange"))
    assert.equal(returns, 1)
})

test("Catalog uses short-TTL sessionStorage cache, revalidates when stale, bypasses on refresh, and clears on sign-out", async () => {
    const time = manualClock(),
        live = catalogClient()
    const first = render(createElement(Harness, { client: live.client, clock: time.clock }))
    assert.equal(live.calls.length, 1)
    await live.answer(0, ["Crimson"])
    first.unmount()
    // Reopening within fresh TTL paints immediately from sessionStorage with zero Convex calls
    await time.advance(CATALOG_REFRESH_MS)
    const warm = render(createElement(Harness, { client: live.client, clock: time.clock }))
    assert.equal(live.calls.length, 1)
    fireEvent.change(warm.getByRole("combobox", { name: "Reward role" }), { target: { value: "cri" } })
    assert.ok(warm.getByRole("option", { name: "Crimson" }))
    // Manual refresh explicitly bypasses the fresh cache
    fireEvent.click(refreshButton(warm))
    assert.equal(live.calls.length, 2)
    await live.answer(1, ["Crimson", "Violet"])
    warm.unmount()
    // After the fresh window ends, reopening shows cached data immediately and revalidates once in the background
    await time.advance(CATALOG_FRESH_MS + 1)
    const stale = render(createElement(Harness, { client: live.client, clock: time.clock }))
    assert.equal(live.calls.length, 3)
    fireEvent.change(stale.getByRole("combobox", { name: "Reward role" }), { target: { value: "vio" } })
    assert.ok(stale.getByRole("option", { name: "Violet" }))
    await live.answer(2, ["Cyan"])
    fireEvent.change(stale.getByRole("combobox", { name: "Reward role" }), { target: { value: "cya" } })
    assert.ok(stale.getByRole("option", { name: "Cyan" }))
    stale.unmount()
    // Sign-out clears cached catalogs while leaving unrelated sessionStorage keys intact
    window.sessionStorage.setItem("other.key", "keep")
    clearCatalogCache()
    assert.equal(window.sessionStorage.getItem("other.key"), "keep")
    const afterClear = render(createElement(Harness, { client: live.client, clock: time.clock }))
    assert.equal(live.calls.length, 4)
    // Clearing cache while a request is in flight prevents the late response from repopulating sessionStorage
    clearCatalogCache()
    await live.answer(3, ["Leaked"])
    assert.equal(
        Array.from({ length: window.sessionStorage.length }, (_, i) => window.sessionStorage.key(i)).some((key) =>
            key?.startsWith(CATALOG_CACHE_PREFIX),
        ),
        false,
    )
    afterClear.unmount()
})

test("Catalog immediately hides previous account data on sessionToken change and loads the new account", async () => {
    const time = manualClock(),
        live = catalogClient()
    function Probe({ sessionToken }: { sessionToken: string }) {
        const result = useCatalog(live.client, sessionToken, "1", true, time.clock)
        return createElement(
            "div",
            null,
            createElement("p", { "data-testid": "cat" }, result.catalog?.roles.map((r) => r.name).join(",") ?? "none"),
            createElement("p", { "data-testid": "loading" }, String(result.loading)),
            createElement("button", { type: "button", onClick: result.refresh }, "Retry"),
        )
    }
    const ui = render(createElement(Probe, { sessionToken: "session-a" }))
    await live.answer(0, ["SecretRole"])
    assert.equal(ui.getByTestId("cat").textContent, "SecretRole")
    ui.rerender(createElement(Probe, { sessionToken: "session-b" }))
    assert.equal(ui.getByTestId("cat").textContent, "none")
    assert.equal(live.calls.length, 2)
    await live.answer(1, ["AccountBRole"])
    assert.equal(ui.getByTestId("cat").textContent, "AccountBRole")
    assert.equal(ui.getByTestId("loading").textContent, "false")
    // A cache clear mid-flight must reset loading and let a subsequent manual refresh complete
    await time.advance(CATALOG_REFRESH_MS)
    fireEvent.click(ui.getByRole("button", { name: "Retry" }))
    assert.equal(live.calls.length, 3)
    clearCatalogCache()
    await live.answer(2, ["DiscardedRole"])
    assert.equal(ui.getByTestId("cat").textContent, "AccountBRole")
    assert.equal(ui.getByTestId("loading").textContent, "false")
    await time.advance(CATALOG_REFRESH_MS)
    fireEvent.click(ui.getByRole("button", { name: "Retry" }))
    assert.equal(live.calls.length, 4)
    await live.answer(3, ["FreshRole"])
    assert.equal(ui.getByTestId("cat").textContent, "FreshRole")
    ui.unmount()
})

test("Bot-supplied catalog reuses fresh Convex snapshots with zero mutations, wakes bot on stale/force, and unsubscribes on answer", async () => {
    const time = manualClock()
    let activeWatches = 0
    const requests: Array<{ serverId: string; force?: boolean }> = []
    let currentView: {
        serverId: string
        state: "queued" | "done" | "failed"
        requestedAt: number
        expiresAt: number
        checkedAt?: number
        catalog: DashboardCatalog | null
    } | null = {
        serverId: "9",
        state: "done",
        requestedAt: 0,
        expiresAt: 120000,
        checkedAt: 0,
        catalog: {
            serverId: "9",
            channels: [{ id: "150", name: "support-forum", type: 15 }],
            roles: [{ id: "40", name: "Helper", position: 1 }],
        },
    }
    const listeners = new Set<() => void>()
    const emit = () => {
        for (const listener of [...listeners]) listener()
    }
    const client = {
        watchQuery: (ref: unknown) => {
            assert.equal(getFunctionName(ref as never), "dashboardCatalog:view")
            return {
                localQueryResult: () => currentView,
                onUpdate: (listener: () => void) => {
                    activeWatches += 1
                    listeners.add(listener)
                    return () => {
                        activeWatches -= 1
                        listeners.delete(listener)
                    }
                },
            }
        },
        mutation: async (ref: unknown, args: { serverId: string; force?: boolean }) => {
            assert.equal(getFunctionName(ref as never), "dashboardCatalog:request")
            requests.push({ serverId: args.serverId, ...(args.force ? { force: true } : {}) })
            const requestedAt = time.clock.now()
            currentView = {
                serverId: args.serverId,
                state: "queued",
                requestedAt,
                expiresAt: requestedAt + 120000,
                ...(currentView?.checkedAt !== undefined ? { checkedAt: currentView.checkedAt } : {}),
                catalog: currentView?.catalog ?? null,
            }
            emit()
            return { status: "queued", requestedAt, expiresAt: requestedAt + 120000 }
        },
    } as unknown as ConvexReactClient

    const ui = render(createElement(Harness, { client, clock: time.clock, serverId: "9" }))
    await act(async () => {})
    // Fresh Convex snapshot resolves immediately with 0 mutations and 0 lingering watches
    assert.equal(requests.length, 0)
    assert.equal(activeWatches, 0)
    fireEvent.change(ui.getByRole("combobox", { name: "Reward role" }), { target: { value: "hel" } })
    assert.ok(ui.getByRole("option", { name: "Helper" }))

    // Manual refresh forces a bot catalog request and unsubscribes as soon as the bot answers
    await time.advance(CATALOG_REFRESH_MS)
    await act(async () => {
        fireEvent.click(refreshButton(ui))
    })
    assert.deepEqual(requests, [{ serverId: "9", force: true }])
    const requestedAt = time.clock.now()
    await time.advance(90_000)
    assert.equal(activeWatches, 1, "The bot can answer after socket reconnect and fallback dispatch")
    assert.equal(requests.length, 1)
    await act(async () => {
        currentView = {
            serverId: "9",
            state: "done",
            requestedAt,
            expiresAt: requestedAt + 120000,
            checkedAt: time.clock.now(),
            catalog: {
                serverId: "9",
                channels: [{ id: "150", name: "support-forum", type: 15 }],
                roles: [{ id: "41", name: "Moderator", position: 2 }],
            },
        }
        emit()
    })
    assert.equal(activeWatches, 0)
    fireEvent.change(ui.getByRole("combobox", { name: "Reward role" }), { target: { value: "mod" } })
    assert.ok(ui.getByRole("option", { name: "Moderator" }))
    ui.unmount()
})

test("Warm sessionStorage catalog stays SSR-safe on render 1 and hydrates pre-paint across rotating token windows with zero Convex calls", async () => {
    const time = manualClock(),
        live = catalogClient()
    const renderSnapshots: Array<{ roles: string[]; loading: boolean }> = []
    function Probe({ token, serverId = "2" }: { token: string; serverId?: string }) {
        const state = useCatalog(live.client, token, serverId, true, time.clock)
        renderSnapshots.push({
            roles: state.catalog?.roles.map((r) => r.name) ?? [],
            loading: state.loading,
        })
        return createElement(
            "p",
            { "data-testid": "roles" },
            state.catalog?.roles.map((r) => r.name).join(",") ?? "none",
        )
    }
    const warmUp = render(createElement(Probe, { token: "sess-sync.100.aaa" }))
    await live.answer(0, ["Announcements", "Moderators"])
    warmUp.unmount()

    // Remounting with a rotated token window stays SSR-safe on render 1 and hydrates pre-paint via layout effect
    renderSnapshots.length = 0
    const mounted = render(createElement(Probe, { token: "sess-sync.101.bbb" }))
    assert.deepEqual(renderSnapshots[0], { roles: [], loading: true })
    assert.deepEqual(renderSnapshots.at(-1), { roles: ["Announcements", "Moderators"], loading: false })
    assert.equal(mounted.getByTestId("roles").textContent, "Announcements,Moderators")
    assert.equal(live.calls.length, 1, "fresh warm hit triggers zero Convex calls")
    mounted.unmount()

    // Another session never reads the first session's warm catalog
    renderSnapshots.length = 0
    const other = render(createElement(Probe, { token: "sess-other.101.ccc" }))
    assert.deepEqual(renderSnapshots[0], { roles: [], loading: true })
    assert.equal(other.getByTestId("roles").textContent, "none")
    other.unmount()
})

test("useCatalog cancels bot watches and wait timeouts on unmount, client replacement, and StrictMode double-mount", async () => {
    const time = manualClock()
    const makeBotClient = () => {
        let activeWatches = 0
        let view: {
            serverId: string
            state: "queued" | "done" | "failed"
            requestedAt: number
            expiresAt: number
            checkedAt?: number
            catalog: DashboardCatalog | null
        } | null = null
        const listeners = new Set<() => void>()
        const client = {
            watchQuery: () => ({
                localQueryResult: () => view,
                onUpdate: (listener: () => void) => {
                    activeWatches += 1
                    listeners.add(listener)
                    return () => {
                        activeWatches -= 1
                        listeners.delete(listener)
                    }
                },
            }),
            mutation: async (_ref: unknown, args: { serverId: string }) => {
                const requestedAt = time.clock.now()
                view = {
                    serverId: args.serverId,
                    state: "queued",
                    requestedAt,
                    expiresAt: requestedAt + CATALOG_WAIT_MS,
                    catalog: null,
                }
                return { status: "queued", requestedAt, expiresAt: requestedAt + CATALOG_WAIT_MS }
            },
        } as unknown as ConvexReactClient
        return {
            client,
            activeWatches: () => activeWatches,
            deliver: (serverId: string, roleName: string) => {
                const now = time.clock.now()
                view = {
                    serverId,
                    state: "done",
                    requestedAt: now,
                    expiresAt: now + CATALOG_WAIT_MS,
                    checkedAt: now,
                    catalog: {
                        serverId,
                        channels: [],
                        roles: [{ id: "40", name: roleName, position: 1 }],
                    },
                }
                for (const listener of [...listeners]) listener()
            },
        }
    }

    function Probe({ client, serverId = "8" }: { client: ConvexReactClient; serverId?: string }) {
        const state = useCatalog(client, "cancel-session", serverId, true, time.clock)
        return createElement(
            "p",
            { "data-testid": "state" },
            `${state.loading}:${state.catalog?.roles.map((r) => r.name).join(",") ?? "none"}`,
        )
    }

    // 1. Unmount while in-flight cancels watch and 30s timeout immediately
    const c1 = makeBotClient()
    const ui1 = render(createElement(Probe, { client: c1.client }))
    assert.equal(c1.activeWatches(), 1)
    assert.equal(time.pending(), 1)
    ui1.unmount()
    assert.equal(c1.activeWatches(), 0)
    assert.equal(time.pending(), 0)

    // 2. Client replacement tears down old client's watch/timer and completes on the new client
    const c2 = makeBotClient()
    const c3 = makeBotClient()
    const ui2 = render(createElement(Probe, { client: c2.client }))
    assert.equal(c2.activeWatches(), 1)
    ui2.rerender(createElement(Probe, { client: c3.client }))
    assert.equal(c2.activeWatches(), 0)
    assert.equal(c3.activeWatches(), 1)
    assert.equal(time.pending(), 1)
    await act(async () => {
        c3.deliver("8", "ReplacedClientRole")
    })
    assert.equal(ui2.getByTestId("state").textContent, "false:ReplacedClientRole")
    assert.equal(c3.activeWatches(), 0)
    assert.equal(time.pending(), 0)
    ui2.unmount()
    window.sessionStorage.clear()

    // 3. StrictMode double-mount tears down first watch/timer and resolves cleanly on the second mount
    const c4 = makeBotClient()
    const ui3 = render(createElement(StrictMode, null, createElement(Probe, { client: c4.client, serverId: "9" })))
    assert.equal(c4.activeWatches(), 1)
    assert.equal(time.pending(), 1)
    await act(async () => {
        c4.deliver("9", "StrictRole")
    })
    assert.equal(ui3.getByTestId("state").textContent, "false:StrictRole")
    assert.equal(c4.activeWatches(), 0)
    assert.equal(time.pending(), 0)
    ui3.unmount()
})

test("Starting offline times out bot-supplied catalog requests cleanly after CATALOG_WAIT_MS instead of hanging", async () => {
    const time = manualClock()
    let activeWatches = 0
    let mutationCalls = 0
    const offlineClient = {
        watchQuery: () => ({
            localQueryResult: () => undefined,
            onUpdate: () => {
                activeWatches += 1
                return () => {
                    activeWatches -= 1
                }
            },
        }),
        mutation: async () => {
            mutationCalls += 1
            return null
        },
    } as unknown as ConvexReactClient
    function Probe() {
        const state = useCatalog(offlineClient, "offline-session", "7", true, time.clock)
        return createElement("p", { "data-testid": "state" }, `${state.loading}:${state.error}`)
    }
    const ui = render(createElement(Probe))
    assert.equal(ui.getByTestId("state").textContent, "true:false")
    assert.equal(activeWatches, 1)
    assert.equal(mutationCalls, 0)
    await time.advance(CATALOG_WAIT_MS - 1)
    assert.equal(ui.getByTestId("state").textContent, "true:false")
    await time.advance(1)
    assert.equal(ui.getByTestId("state").textContent, "false:true")
    assert.equal(activeWatches, 0, "timed-out watch unsubscribes cleanly")
    ui.unmount()
})

test("Joining a queued catalog waits only for the remaining bot deadline, whatever this computer's clock says, and releases its watch on timeout", async () => {
    const time = manualClock()
    // Ten minutes ahead of the backend, whose clock says 45 seconds
    await time.advance(645000)
    let watches = 0
    const queued = { requestedAt: 0, expiresAt: 120000 }
    const client = {
        watchQuery: () => ({
            localQueryResult: () => ({ ...queued, serverId: "7", state: "queued", catalog: null }),
            onUpdate: () => {
                watches++
                return () => {
                    watches--
                }
            },
        }),
        mutation: async () => ({ ...queued, remainingMs: 75000, status: "queued" }),
    } as unknown as ConvexReactClient
    function Probe() {
        const state = useCatalog(client, "joining-session", "7", true, time.clock)
        return createElement("p", { "data-testid": "state" }, `${state.loading}:${state.error}`)
    }
    const ui = render(createElement(Probe))
    await act(async () => {})
    await time.advance(74999)
    assert.equal(ui.getByTestId("state").textContent, "true:false")
    assert.equal(watches, 1)
    await time.advance(1)
    assert.equal(ui.getByTestId("state").textContent, "false:true")
    assert.equal(watches, 0)
    assert.equal(time.pending(), 0)
})
