import assert from "node:assert/strict"
import { afterEach, mock, test } from "node:test"
import { JSDOM } from "jsdom"
import { Component, createElement, StrictMode, type ReactNode } from "react"
import type { ConvexReactClient } from "convex/react"
import { INITIAL_CONNECT_GRACE_MS, RECONNECT_GRACE_MS, useConnectionStatus, useLiveClient } from "../src/live-client.ts"
import { dashboardApi, sessionIdentity } from "../src/dashboard-api.ts"
import { clearLiveQueryCache, registerLiveCacheCleaner, useLiveQuery } from "../src/live-query.ts"

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost:3000" })
for (const [name, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
}))
    Object.defineProperty(globalThis, name, { value, configurable: true })
const { render, cleanup, act, fireEvent } = await import("@testing-library/react")
afterEach(() => {
    cleanup()
    mock.restoreAll()
})
test("StrictMode cleanup never leaves the mounted dashboard with a closed live client", () => {
    const clients: Array<{ closed: boolean; closes: number }> = []
    const factory = () => {
        const state = { closed: false, closes: 0 }
        clients.push(state)
        return {
            connectionState: () => {
                if (state.closed) throw new Error("Client already closed")
                return { isWebSocketConnected: true }
            },
            close: async () => {
                state.closed = true
                state.closes++
            },
        } as unknown as ConvexReactClient
    }
    function Probe() {
        const client = useLiveClient("https://synthetic.convex.cloud", factory)
        return createElement("p", {}, client?.connectionState().isWebSocketConnected ? "Connected" : "Connecting")
    }
    const ui = render(createElement(StrictMode, {}, createElement(Probe)))
    assert.ok(ui.getByText("Connected"))
    assert.equal(clients.length, 2)
    assert.equal(clients[0]?.closed, true)
    assert.equal(clients[1]?.closed, false)
    cleanup()
    assert.deepEqual(
        clients.map((client) => client.closes),
        [1, 1],
    )
})

test("useLiveClient creates its client only inside useEffect, ignores inline factory changes, and leaks zero clients if render throws", () => {
    const created: Array<{ url: string; closed: number }> = []
    const seenOnRender: Array<boolean> = []
    function Probe({ tick }: { tick: number }) {
        const client = useLiveClient("https://synthetic.convex.cloud", (url) => {
            const record = { url, closed: 0 }
            created.push(record)
            return {
                connectionState: () => ({ isWebSocketConnected: true }),
                close: async () => {
                    record.closed++
                },
            } as unknown as ConvexReactClient
        })
        seenOnRender.push(Boolean(client))
        return createElement("p", {}, `${tick}:${client ? "ready" : "empty"}`)
    }
    const ui = render(createElement(Probe, { tick: 1 }))
    assert.equal(seenOnRender[0], false, "initial render returns undefined to match SSR")
    assert.equal(ui.container.textContent, "1:ready")
    assert.equal(created.length, 1)
    assert.equal(created[0]?.closed, 0)
    // Passing a brand-new inline factory closure on rerender never closes or recreates the WebSocket
    ui.rerender(createElement(Probe, { tick: 2 }))
    assert.equal(ui.container.textContent, "2:ready")
    assert.equal(created.length, 1)
    assert.equal(created[0]?.closed, 0)
    cleanup()
    assert.equal(created[0]?.closed, 1)

    // Throwing during render before commit creates zero ConvexReactClients (zero zombie WebSockets)
    const abortedCreated: string[] = []
    class Boundary extends Component<{ children: ReactNode }, { caught: boolean }> {
        override state = { caught: false }
        static getDerivedStateFromError() {
            return { caught: true }
        }
        override render() {
            return this.state.caught ? createElement("p", {}, "caught") : this.props.children
        }
    }
    function ThrowingProbe(): ReactNode {
        useLiveClient("https://synthetic.convex.cloud", (url) => {
            abortedCreated.push(url)
            return {
                connectionState: () => ({ isWebSocketConnected: true }),
                close: async () => {},
            } as unknown as ConvexReactClient
        })
        throw new Error("render boom")
    }
    const originalError = console.error
    console.error = () => {}
    try {
        const crashed = render(createElement(Boundary, null, createElement(ThrowingProbe)))
        assert.equal(crashed.container.textContent, "caught")
        assert.equal(abortedCreated.length, 0)
        crashed.unmount()
    } finally {
        console.error = originalError
    }
})

test("useConnectionStatus initializes browserOnline to true on render 1 for SSR hydration and syncs navigator.onLine in useEffect", () => {
    const originalOnLine = Object.getOwnPropertyDescriptor(dom.window.navigator, "onLine")
    Object.defineProperty(dom.window.navigator, "onLine", { configurable: true, get: () => false })
    const fakeClient = {
        connectionState: () => ({ isWebSocketConnected: true, hasEverConnected: true, connectionRetries: 0 }),
        subscribeToConnectionState: () => () => {},
    } as unknown as ConvexReactClient
    const seen: string[] = []
    function Probe() {
        const status = useConnectionStatus(fakeClient, true)
        seen.push(status)
        return createElement("p", { "data-testid": "status" }, status)
    }
    try {
        const ui = render(createElement(Probe))
        assert.equal(seen[0], "live", "render 1 uses SSR-safe browserOnline=true")
        assert.equal(ui.getByTestId("status").textContent, "offline", "effect syncs navigator.onLine=false")
        ui.unmount()
    } finally {
        if (originalOnLine) Object.defineProperty(dom.window.navigator, "onLine", originalOnLine)
        else delete (dom.window.navigator as { onLine?: unknown }).onLine
    }
})

test("useConnectionStatus implements the 5-state machine with grace timers, retry escalation, missed-edge resync, offline events, and partial mocks", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] })
    let state: {
        isWebSocketConnected: boolean
        hasEverConnected?: boolean
        connectionRetries?: number
    } = {
        isWebSocketConnected: false,
        hasEverConnected: false,
        connectionRetries: 0,
    }
    const listeners = new Set<(next: typeof state) => void>()
    const emit = (next: typeof state) => {
        state = next
        for (const listener of [...listeners]) listener(state)
    }
    const fakeClient = {
        connectionState: () => state,
        subscribeToConnectionState: (listener: (next: typeof state) => void) => {
            listeners.add(listener)
            return () => {
                listeners.delete(listener)
            }
        },
    } as unknown as ConvexReactClient

    function Probe({
        client,
        accessAvailable = true,
    }: {
        client: ConvexReactClient | undefined
        accessAvailable?: boolean
    }) {
        return createElement("p", { "data-testid": "status" }, useConnectionStatus(client, accessAvailable))
    }

    // Undefined client (SSR / pre-mount) reports connecting
    const ui = render(createElement(Probe, { client: undefined }))
    assert.equal(ui.getByTestId("status").textContent, "connecting")

    // Initial connect stays connecting during 3000ms grace, then escalates to offline
    ui.rerender(createElement(Probe, { client: fakeClient }))
    assert.equal(ui.getByTestId("status").textContent, "connecting")
    await act(async () => {
        context.mock.timers.tick(INITIAL_CONNECT_GRACE_MS - 1)
    })
    assert.equal(ui.getByTestId("status").textContent, "connecting")
    await act(async () => {
        context.mock.timers.tick(1)
    })
    assert.equal(ui.getByTestId("status").textContent, "offline")

    // Connecting resets grace and enters live / readonly
    await act(async () => {
        emit({ isWebSocketConnected: true, hasEverConnected: true, connectionRetries: 0 })
    })
    assert.equal(ui.getByTestId("status").textContent, "live")
    ui.rerender(createElement(Probe, { client: fakeClient, accessAvailable: false }))
    assert.equal(ui.getByTestId("status").textContent, "readonly")
    ui.rerender(createElement(Probe, { client: fakeClient, accessAvailable: true }))
    assert.equal(ui.getByTestId("status").textContent, "live")

    // Mid-session drop with connectionRetries=1 stays reconnecting for 2000ms grace
    await act(async () => {
        emit({ isWebSocketConnected: false, hasEverConnected: true, connectionRetries: 1 })
    })
    assert.equal(ui.getByTestId("status").textContent, "reconnecting")
    await act(async () => {
        context.mock.timers.tick(RECONNECT_GRACE_MS - 1)
    })
    assert.equal(ui.getByTestId("status").textContent, "reconnecting")
    await act(async () => {
        context.mock.timers.tick(1)
    })
    assert.equal(ui.getByTestId("status").textContent, "offline")

    // Recovering resets grace; retry escalation (connectionRetries >= 2) goes offline immediately
    await act(async () => {
        emit({ isWebSocketConnected: true, hasEverConnected: true, connectionRetries: 0 })
    })
    assert.equal(ui.getByTestId("status").textContent, "live")
    await act(async () => {
        emit({ isWebSocketConnected: false, hasEverConnected: true, connectionRetries: 1 })
    })
    assert.equal(ui.getByTestId("status").textContent, "reconnecting")
    await act(async () => {
        emit({ isWebSocketConnected: false, hasEverConnected: true, connectionRetries: 2 })
    })
    assert.equal(ui.getByTestId("status").textContent, "offline")

    // Browser offline/online events escalate and recover cleanly
    await act(async () => {
        emit({ isWebSocketConnected: true, hasEverConnected: true, connectionRetries: 0 })
    })
    assert.equal(ui.getByTestId("status").textContent, "live")
    await act(async () => {
        fireEvent(window, new window.Event("offline"))
    })
    assert.equal(ui.getByTestId("status").textContent, "offline")
    await act(async () => {
        fireEvent(window, new window.Event("online"))
    })
    assert.equal(ui.getByTestId("status").textContent, "live")

    // Initial connect retry >= 1 escalates immediately without waiting 3s
    let initialRetryState = { isWebSocketConnected: false, hasEverConnected: false, connectionRetries: 1 }
    const retryClient = {
        connectionState: () => initialRetryState,
        subscribeToConnectionState: () => () => {},
    } as unknown as ConvexReactClient
    ui.rerender(createElement(Probe, { client: retryClient }))
    assert.equal(ui.getByTestId("status").textContent, "offline")

    // Missed-edge resync: if connectionState flips before effect subscribes, effect resyncs immediately
    let reads = 0
    const missedEdgeClient = {
        connectionState: () => {
            reads += 1
            return reads === 1
                ? { isWebSocketConnected: false, hasEverConnected: false, connectionRetries: 0 }
                : { isWebSocketConnected: true, hasEverConnected: true, connectionRetries: 0 }
        },
        subscribeToConnectionState: () => () => {},
    } as unknown as ConvexReactClient
    ui.rerender(createElement(Probe, { client: missedEdgeClient }))
    assert.equal(ui.getByTestId("status").textContent, "live")

    // Partial mock compatibility (hasEverConnected undefined) reports offline immediately
    const partialMock = {
        connectionState: () => ({ isWebSocketConnected: false }),
        subscribeToConnectionState: () => () => {},
    } as unknown as ConvexReactClient
    ui.rerender(createElement(Probe, { client: partialMock }))
    assert.equal(ui.getByTestId("status").textContent, "offline")
    cleanup()
})

test("Rotating clientToken windows keep sessionIdentity and live query data stable while distinct sessions reset", () => {
    assert.equal(sessionIdentity("sess123.100.aaaa"), "sess123")
    assert.equal(sessionIdentity("sess123.101.bbbb"), "sess123")
    assert.equal(sessionIdentity("sess999.101.cccc"), "sess999")
    assert.equal(sessionIdentity("opaque-token"), "opaque-token")

    const values = new Map<string, string>([
        ["sess123.100.aaaa", "server-data-v1"],
        ["sess123.101.bbbb", "server-data-v1"],
    ])
    const fakeClient = {
        watchQuery: (_query: unknown, args: { sessionToken: string }) => ({
            localQueryResult: () => values.get(args.sessionToken),
            onUpdate: () => () => {},
        }),
    } as unknown as ConvexReactClient
    const fakeQuery = { _symbol: "query" } as never
    function View({ token }: { token: string }) {
        const { data } = useLiveQuery(fakeClient, fakeQuery, { sessionToken: token } as never)
        return createElement("p", {}, String(data ?? "loading"))
    }
    const ui = render(createElement(View, { token: "sess123.100.aaaa" }))
    assert.equal(ui.container.textContent, "server-data-v1")
    // Rotating window within the same session never flashes loading
    values.delete("sess123.101.bbbb")
    ui.rerender(createElement(View, { token: "sess123.101.bbbb" }))
    assert.equal(ui.container.textContent, "server-data-v1")
    // Switching to another session drops previous data immediately
    ui.rerender(createElement(View, { token: "sess999.101.cccc" }))
    assert.equal(ui.container.textContent, "loading")
    cleanup()
})

test("useLiveQuery preserves fresh=true across 15-min token rotations even after cache TTL expiry and invokes registered cleaners", () => {
    let now = 1_700_000_000_000
    mock.method(Date, "now", () => now)
    const values = new Map<string, { serverId: string; prefix: string }>([
        ["sess123.100.aaaa:2", { serverId: "2", prefix: "!" }],
    ])
    const fakeClient = {
        watchQuery: (_query: unknown, args: { sessionToken: string; serverId: string }) => ({
            localQueryResult: () => values.get(`${args.sessionToken}:${args.serverId}`),
            onUpdate: () => () => {},
        }),
    } as unknown as ConvexReactClient
    const seenFresh: boolean[] = []
    function View({ token, serverId }: { token: string; serverId: string }) {
        const result = useLiveQuery(fakeClient, dashboardApi.general, { sessionToken: token, serverId })
        seenFresh.push(result.fresh)
        return createElement(
            "p",
            { "data-testid": "state" },
            `${result.fresh}:${result.current}:${result.data?.prefix ?? "none"}`,
        )
    }
    const ui = render(createElement(View, { token: "sess123.100.aaaa", serverId: "2" }))
    assert.equal(ui.getByTestId("state").textContent, "true:true:!")

    // 15 minutes later (past the 2-min SWR cache TTL), rotating capability token keeps fresh=true with zero drop
    now += 15 * 60 * 1000
    seenFresh.length = 0
    ui.rerender(createElement(View, { token: "sess123.101.bbbb", serverId: "2" }))
    assert.equal(ui.getByTestId("state").textContent, "true:true:!")
    assert.equal(seenFresh.includes(false), false, "token rotation never drops fresh to false mid-edit")

    // Switching serverId still marks fresh=false and current=false until the new server delivers
    ui.rerender(createElement(View, { token: "sess123.101.bbbb", serverId: "3" }))
    assert.equal(ui.getByTestId("state").textContent, "false:false:!")

    // Registered cache cleaners are invoked on clearLiveQueryCache and respect unregistration
    const cleaned: ConvexReactClient[] = []
    const unregister = registerLiveCacheCleaner((client) => cleaned.push(client))
    clearLiveQueryCache(fakeClient)
    assert.deepEqual(cleaned, [fakeClient])
    unregister()
    clearLiveQueryCache(fakeClient)
    assert.equal(cleaned.length, 1)
    cleanup()
})
