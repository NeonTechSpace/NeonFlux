import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { getFunctionName } from "convex/server"
import type { ConvexReactClient } from "convex/react"
import { createElement } from "react"
import type { WebSession } from "../src/dashboard-api"

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost:3000" })
for (const [name, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
}))
    Object.defineProperty(globalThis, name, { value, configurable: true })
Object.defineProperty(globalThis.navigator, "locks", { value: undefined, configurable: true })
const { render, fireEvent, cleanup, act } = await import("@testing-library/react")
const { notifyManager, defaultScheduler } = await import("@tanstack/react-query")
const { Dashboard } = await import("../src/dashboard.tsx")
const { lazyComponents, preloadSections } = await import("../src/dashboard-sections.tsx")
await preloadSections()
afterEach(() => {
    cleanup()
    window.sessionStorage.clear()
    notifyManager.setScheduler(defaultScheduler)
})
async function until(check: () => boolean) {
    for (let turn = 0; turn < 200 && !check(); turn++) await act(() => new Promise((resolve) => setImmediate(resolve)))
    assert.ok(check())
}

test("A page whose code a release removed reloads the tab once, and only while the website answers", async (context) => {
    let online = false,
        reloads = 0
    context.mock.method(globalThis, "fetch", async () => {
        if (!online) throw new TypeError("fetch failed")
        return new Response()
    })
    const real = globalThis.window
    Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: new Proxy(real, {
            get(target, name) {
                if (name === "location") return { reload: () => reloads++ }
                const value = Reflect.get(target, name)
                return typeof value === "function" ? value.bind(target) : value
            },
        }),
    })
    try {
        const open = async () => {
            const gone = lazyComponents<"page", () => null>({ page: () => Promise.reject(new Error("404")) })
            function Page() {
                const { failed, retry } = gone.use("page")
                return createElement("button", { onClick: retry }, failed ? "failed" : "loading")
            }
            const ui = render(createElement(Page))
            await act(() => new Promise((resolve) => setImmediate(resolve)))
            return ui
        }
        const offline = await open()
        await until(() => offline.container.textContent === "failed")
        assert.equal(reloads, 0)
        // The next try finds the website again, so the file is really gone
        online = true
        await act(async () => {
            fireEvent.click(offline.getByRole("button"))
        })
        await until(() => reloads === 1)
        assert.equal(offline.container.textContent, "loading")
        cleanup()
        // A tab that just reloaded and still misses it says so instead of reloading on and on
        const again = await open()
        await until(() => again.container.textContent === "failed")
        assert.equal(reloads, 1)
    } finally {
        Object.defineProperty(globalThis, "window", { configurable: true, value: real })
    }
})

const session = {
    sessionToken: "synthetic-session",
    convexUrl: "https://synthetic.invalid",
    expiresAt: 1,
    user: { id: "1", name: "Synthetic manager" },
    mode: "single",
    servers: [{ id: "2", name: "Synthetic server", icon: null }],
} satisfies WebSession
function client() {
    const state = { failing: true, subscriptions: 0 }
    return {
        state,
        client: {
            connectionState: () => ({ isWebSocketConnected: true }),
            subscribeToConnectionState: () => () => {},
            close: async () => {},
            mutation: async () => null,
            watchQuery: (ref: unknown) => ({
                localQueryResult: () => {
                    if (getFunctionName(ref as never) !== "dashboardViews:overview") return null
                    if (state.failing) throw new Error("Synthetic expired sign-in")
                    return { serverId: "2", sections: [] }
                },
                onUpdate: () => {
                    state.subscriptions++
                    return () => {}
                },
            }),
        } as unknown as ConvexReactClient,
    }
}

test("Try again on something that did not load checks the sign-in and loads it again", async (context) => {
    context.mock.timers.enable({ apis: ["setInterval", "setTimeout"] })
    notifyManager.setScheduler(queueMicrotask)
    let checks = 0
    context.mock.method(globalThis, "fetch", async () => {
        checks++
        return Response.json(session)
    })
    const live = client(),
        ui = render(createElement(Dashboard, { clientFactory: () => live.client }))
    const problem = () => ui.queryByRole("alert")?.textContent ?? ""
    await until(() => /could not be loaded/.test(problem()))
    const before = live.state.subscriptions
    live.state.failing = false
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Try again" }))
    })
    await until(() => problem() === "")
    assert.equal(checks, 2)
    assert.ok(live.state.subscriptions > before)
    // Tabs, bookmarks and the history name the page and the server
    assert.equal(document.title, "Synthetic server · NeonFlux")
    fireEvent.click(ui.getAllByRole("link", { name: "Protect" })[0]!)
    assert.equal(document.title, "Protect · Synthetic server · NeonFlux")
})

test("Sign out everywhere asks for every device, and Sign out for this one", async (context) => {
    context.mock.timers.enable({ apis: ["setInterval", "setTimeout"] })
    notifyManager.setScheduler(queueMicrotask)
    const asked: string[] = []
    context.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
        if (init?.method !== "DELETE") return Response.json(session)
        asked.push(url)
        return Response.json({}, { status: 503 })
    })
    const ui = render(createElement(Dashboard, { clientFactory: () => client().client }))
    await until(() => ui.queryByRole("button", { name: "Account: Synthetic manager" }) !== null)
    fireEvent.click(ui.getByRole("button", { name: "Account: Synthetic manager" }))
    for (const name of ["Sign out everywhere", "Sign out"])
        await act(async () => {
            fireEvent.click(ui.getByRole("button", { name }))
        })
    assert.deepEqual(asked, ["/api/session?everywhere=1", "/api/session"])
})

test("A check of the sign-in that fails keeps saving open until the last confirmed one runs out", async (context) => {
    context.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] })
    notifyManager.setScheduler(queueMicrotask)
    let checks = 0
    context.mock.method(globalThis, "fetch", async () =>
        checks++ ? Response.json({}, { status: 503 }) : Response.json({ ...session, leaseRemainingMs: 300_000 }),
    )
    const live = client()
    live.state.failing = false
    const ui = render(createElement(Dashboard, { clientFactory: () => live.client }))
    const pass = async (ms: number) => {
        context.mock.timers.tick(ms)
        for (let turn = 0; turn < 5; turn++) await act(() => new Promise((resolve) => setImmediate(resolve)))
    }
    await until(() => ui.queryByRole("button", { name: "Account: Synthetic manager" }) !== null)
    await pass(180_000)
    for (const pause of [2000, 3000, 5000]) await pass(pause)
    assert.equal(checks, 5)
    assert.ok(!ui.queryByText("Read only") && !ui.queryByText(/could not be checked/))
    // Well past the five minutes, with every check since still failing
    for (let step = 0; step < 24; step++) await pass(5000)
    assert.ok(ui.getByText(/could not be checked/))
})
