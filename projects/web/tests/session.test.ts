import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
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
// The query library decides once at load whether it runs in a browser, so it loads after the window exists
const { render, fireEvent, cleanup, act } = await import("@testing-library/react")
const { focusManager, notifyManager, defaultScheduler } = await import("@tanstack/react-query")
const { SessionProvider, SignIn, useSession } = await import("../src/session.tsx")
const { Dashboard } = await import("../src/dashboard.tsx")
afterEach(() => {
    cleanup()
    window.history.replaceState(null, "", "/")
    focusManager.setFocused(undefined)
    notifyManager.setScheduler(defaultScheduler)
})

function Probe() {
    const session = useSession()
    return createElement("p", null, `${session.data?.user.name ?? "none"}${session.isError ? " error" : ""}`)
}
// Event loop turns let fetches and React settle, bounded so a missing refresh fails instead of hanging
async function until(check: () => boolean) {
    for (let turn = 0; turn < 200 && !check(); turn++) await act(() => new Promise((resolve) => setImmediate(resolve)))
    assert(check())
}
test("a hidden tab pauses background sign-in refreshes, re-verifies on focus and recovers from transient failures", async (context) => {
    // Timers and Date are controlled, including the cache cleanup and staleTime, and query updates are delivered as microtasks
    context.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] })
    notifyManager.setScheduler(queueMicrotask)
    const session = {
        sessionToken: "synthetic-session",
        convexUrl: "https://synthetic.invalid",
        expiresAt: 1,
        user: { id: "1", name: "Synthetic user" },
        mode: "single",
        servers: [],
    } satisfies WebSession
    const responses = [
        Response.json(session),
        Response.json({ error: "Session refresh unavailable. Try again" }, { status: 503 }),
        Response.json(session),
    ]
    let calls = 0
    context.mock.method(globalThis, "fetch", async () => responses[calls++]!)
    focusManager.setFocused(false)
    const ui = render(createElement(SessionProvider, null, createElement(Probe)))
    const text = () => ui.container.textContent
    await until(() => text() === "Synthetic user")
    // Hidden tabs do not burn Convex actions or invalidate live queries every 3 minutes
    context.mock.timers.tick(9 * 60 * 1000)
    await act(() => new Promise((resolve) => setImmediate(resolve)))
    assert.equal(calls, 1)
    // Returning focus refreshes immediately, and transient failures recover on the next visible interval
    focusManager.setFocused(true)
    await until(() => text() === "Synthetic user error")
    assert.equal(calls, 2)
    context.mock.timers.tick(3 * 60 * 1000)
    await until(() => text() === "Synthetic user")
    assert.equal(calls, 3)
})

test("expired sign-in never renders stale server data and shows the sign-in screen", async (context) => {
    context.mock.timers.enable({ apis: ["setInterval", "setTimeout"] })
    notifyManager.setScheduler(queueMicrotask)
    const active = {
        sessionToken: "synthetic-session",
        convexUrl: "https://synthetic.invalid",
        expiresAt: 1,
        user: { id: "1", name: "Synthetic manager" },
        mode: "single",
        servers: [],
    } satisfies WebSession
    const responses = [Response.json(active), Response.json({ user: null }, { status: 401 })]
    let calls = 0
    context.mock.method(globalThis, "fetch", async () => responses[calls++]!)
    const ui = render(createElement(Dashboard))
    await until(() => ui.container.textContent?.includes("Synthetic manager") ?? false)
    context.mock.timers.tick(3 * 60 * 1000)
    await until(() => ui.container.textContent?.includes("Sign in to continue") ?? false)
    assert.equal(ui.container.textContent?.includes("Synthetic manager"), false)
    assert.ok(ui.container.textContent?.includes("Your sign-in expired"))
})

test("a 503 with Retry-After retries across a multi-second token rotation without surfacing an error", async (context) => {
    context.mock.timers.enable({ apis: ["setInterval", "setTimeout"] })
    notifyManager.setScheduler(queueMicrotask)
    const active = {
        sessionToken: "synthetic-session",
        convexUrl: "https://synthetic.invalid",
        expiresAt: 1,
        user: { id: "1", name: "Recovered user" },
        mode: "single",
        servers: [],
    } satisfies WebSession
    const conflict = () =>
        Response.json({ error: "Sign-in is refreshing. Try again" }, { status: 503, headers: { "Retry-After": "1" } })
    const responses = [conflict(), conflict(), conflict(), Response.json(active)]
    let calls = 0
    context.mock.method(globalThis, "fetch", async () => responses[calls++]!)
    const ui = render(createElement(SessionProvider, null, createElement(Probe)))
    const text = () => ui.container.textContent
    await until(() => calls === 1)
    assert.equal(text(), "none")
    // Progressive backoff: 1s, 2s, 3s (6s total elapsed) recovers seamlessly with no error banner
    context.mock.timers.tick(1000)
    await until(() => calls === 2)
    context.mock.timers.tick(2000)
    await until(() => calls === 3)
    context.mock.timers.tick(3000)
    await until(() => text() === "Recovered user")
    assert.equal(calls, 4)
})

test("SignIn shows the clean !mydata note without session cookie jargon", () => {
    const ui = render(createElement(SignIn, { returnTo: "/" }))
    const text = ui.container.textContent ?? ""
    assert.match(text, /DM !mydata to NeonFlux to export or delete your data/)
    assert.doesNotMatch(text, /strictly necessary/i)
    assert.doesNotMatch(text, /OAuth session cookie/i)
    assert.doesNotMatch(text, /30-day idle/)
    assert.doesNotMatch(text, /90-day maximum/)
})

test("SignIn validates authError, differentiates each error notice, and ignores empty or unknown values", () => {
    window.history.replaceState(null, "", "/?authError=")
    let ui = render(createElement(SignIn, { returnTo: "/" }))
    assert.equal(ui.queryByRole("alert"), null)
    cleanup()

    window.history.replaceState(null, "", "/?authError=garbage")
    ui = render(createElement(SignIn, { returnTo: "/" }))
    assert.equal(ui.queryByRole("alert"), null)
    cleanup()

    window.history.replaceState(null, "", "/?authError=configuration")
    ui = render(createElement(SignIn, { returnTo: "/" }))
    assert.equal(
        ui.getByRole("alert").textContent,
        "Sign-in is not set up right on this site. Check the server log for the missing setting",
    )
    cleanup()

    // Explicit authError={null} suppresses window.location.search fallback
    ui = render(createElement(SignIn, { returnTo: "/", authError: null }))
    assert.equal(ui.queryByRole("alert"), null)
    cleanup()

    ui = render(createElement(SignIn, { returnTo: "/", authError: "denied" }))
    assert.equal(ui.getByRole("alert").textContent, "Sign-in was cancelled. Try signing in again")
    cleanup()

    ui = render(createElement(SignIn, { returnTo: "/", authError: "state" }))
    assert.equal(ui.getByRole("alert").textContent, "Your sign-in link expired. Try signing in again")
    cleanup()

    ui = render(createElement(SignIn, { returnTo: "/", authError: "unavailable" }))
    assert.equal(ui.getByRole("alert").textContent, "Could not finish signing in with Fluxer. Try again shortly")
})

test("Dashboard clears stale authError with replace once signed in so it never reappears on later expiry", async (context) => {
    context.mock.timers.enable({ apis: ["setInterval", "setTimeout"] })
    notifyManager.setScheduler(queueMicrotask)
    const active = {
        sessionToken: "synthetic-session",
        convexUrl: "https://synthetic.invalid",
        expiresAt: 1,
        user: { id: "1", name: "Synthetic manager" },
        mode: "single",
        servers: [{ id: "2", name: "Synthetic Alpha", icon: null }],
    } satisfies WebSession
    const fakeClient = {
        connectionState: () => ({ isWebSocketConnected: true }),
        subscribeToConnectionState: () => () => {},
        close: async () => {},
        action: async () => ({ serverId: "2", channels: [], roles: [] }),
        mutation: async () => null,
        watchQuery: () => ({ localQueryResult: () => undefined, onUpdate: () => () => {} }),
    }
    const clientFactory = () => fakeClient as never
    const responses = [Response.json(active), Response.json({ user: null }, { status: 401 })]
    let calls = 0
    context.mock.method(globalThis, "fetch", async () => responses[calls++]!)
    const moves: Array<{ location: unknown; options: unknown }> = []
    const recordMove = (location: unknown, options: unknown) => {
        moves.push({ location, options })
    }
    let ui = render(
        createElement(Dashboard, {
            clientFactory,
            location: { section: "logs" },
            authError: "unavailable",
            navigate: recordMove,
        }),
    )
    await until(() => ui.container.textContent?.includes("Synthetic manager") ?? false)
    assert.deepEqual([...moves], [{ location: { section: "logs" }, options: { replace: true } }])
    ui.rerender(
        createElement(Dashboard, {
            clientFactory,
            location: { section: "logs" },
            authError: undefined,
            navigate: recordMove,
        }),
    )
    context.mock.timers.tick(3 * 60 * 1000)
    await until(() => ui.container.textContent?.includes("Sign in to continue") ?? false)
    assert.equal(ui.queryByRole("alert"), null)
    cleanup()

    // Standalone Dashboard without router also strips ?authError= via history.replaceState
    window.history.replaceState(null, "", "/?authError=denied")
    calls = 0
    const standaloneResponses = [Response.json(active), Response.json({ user: null }, { status: 401 })]
    context.mock.method(globalThis, "fetch", async () => standaloneResponses[calls++]!)
    ui = render(createElement(Dashboard, { clientFactory }))
    await until(() => ui.container.textContent?.includes("Synthetic manager") ?? false)
    assert.equal(window.location.search, "")
    context.mock.timers.tick(3 * 60 * 1000)
    await until(() => ui.container.textContent?.includes("Sign in to continue") ?? false)
    assert.equal(ui.queryByRole("alert"), null)
})

test("Sign out disables while in flight and navigates with location.replace", async (context) => {
    context.mock.timers.enable({ apis: ["setInterval", "setTimeout"] })
    notifyManager.setScheduler(queueMicrotask)
    const active = {
        sessionToken: "synthetic-session",
        convexUrl: "https://synthetic.invalid",
        expiresAt: 1,
        user: { id: "1", name: "Synthetic manager" },
        mode: "single",
        servers: [],
    } satisfies WebSession
    const fakeClient = {
        connectionState: () => ({ isWebSocketConnected: true }),
        subscribeToConnectionState: () => () => {},
        close: async () => {},
        action: async () => ({ serverId: "2", channels: [], roles: [] }),
        mutation: async () => null,
        watchQuery: () => ({ localQueryResult: () => undefined, onUpdate: () => () => {} }),
    }
    let resolveLogout!: (response: Response) => void
    let deleteCalls = 0
    context.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
        if (init?.method === "DELETE") {
            deleteCalls++
            return new Promise<Response>((resolve) => {
                resolveLogout = resolve
            })
        }
        return Response.json(active)
    })
    const replaced: string[] = []
    const originalWindow = globalThis.window
    const mockLocation = {
        search: "",
        href: "http://localhost:3000/",
        origin: "http://localhost:3000",
        pathname: "/",
        hash: "",
        replace: (target: string) => {
            replaced.push(target)
        },
        assign: () => {
            throw new Error("Expected location.replace instead of location.assign")
        },
    }
    const ui = render(createElement(Dashboard, { clientFactory: () => fakeClient as never }))
    await until(() => ui.container.textContent?.includes("Synthetic manager") ?? false)
    const button = ui.getByRole("button", { name: "Sign out" }) as HTMLButtonElement
    assert.equal(button.disabled, false)
    Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: new Proxy(originalWindow, {
            get(target, prop) {
                if (prop === "location") return mockLocation
                const value = Reflect.get(target, prop)
                return typeof value === "function" ? value.bind(target) : value
            },
        }),
    })
    try {
        await act(async () => {
            fireEvent.click(button)
        })
        assert.equal(deleteCalls, 1)
        assert.equal(button.disabled, true)
        assert.equal(button.textContent, "Signing out…")
        // Clicking again while in flight does not send a second DELETE
        await act(async () => {
            fireEvent.click(button)
        })
        assert.equal(deleteCalls, 1)
        await act(async () => {
            resolveLogout(Response.json({ signedOut: true }))
        })
        assert.deepEqual(replaced, ["/"])
    } finally {
        Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow })
    }
})
