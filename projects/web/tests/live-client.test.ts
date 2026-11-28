import assert from "node:assert/strict"
import { test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement, StrictMode } from "react"
import type { ConvexReactClient } from "convex/react"
import { useLiveClient } from "../src/live-client.ts"
import { sessionIdentity } from "../src/dashboard-api.ts"
import { useLiveQuery } from "../src/live-query.ts"

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost:3000" })
for (const [name, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
}))
    Object.defineProperty(globalThis, name, { value, configurable: true })
const { render, cleanup } = await import("@testing-library/react")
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
