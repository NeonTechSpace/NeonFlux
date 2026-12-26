import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import type { ConvexReactClient } from "convex/react"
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
const { SessionProvider, SignIn, sessionBootstrapUpdatedAt, useSession } = await import("../src/session.tsx")
const { Dashboard } = await import("../src/dashboard.tsx")
await (await import("../src/dashboard-sections.tsx")).preloadMemberViews()
// Node shares real locks between threads, which answer at their own time. Only the test about two tabs needs them, and it brings its own
const withLocks = (locks: unknown) =>
    Object.defineProperty(globalThis.navigator, "locks", { value: locks, configurable: true })
withLocks(undefined)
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
    const outage = () => Response.json({ error: "Session refresh unavailable. Try again" }, { status: 503 })
    const responses = [Response.json(session), ...Array.from({ length: 4 }, outage), Response.json(session)]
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
    // Returning focus refreshes immediately. An outage of some seconds shows nothing, and a longer one is checked again soon
    focusManager.setFocused(true)
    await until(() => calls === 2)
    for (const [index, wait] of [2000, 3000, 5000].entries()) {
        await act(() => new Promise((resolve) => setImmediate(resolve)))
        assert.equal(text(), "Synthetic user")
        context.mock.timers.tick(wait)
        await until(() => calls === index + 3)
    }
    await until(() => text() === "Synthetic user error")
    context.mock.timers.tick(30_000)
    await until(() => text() === "Synthetic user")
    assert.equal(calls, 6)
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
    await until(() => ui.queryByRole("button", { name: "Account: Synthetic manager" }) !== null)
    context.mock.timers.tick(3 * 60 * 1000)
    await until(() => ui.queryByRole("heading", { name: "Sign in to NeonFlux" }) !== null)
    assert.equal(ui.container.textContent?.includes("Synthetic manager"), false)
    assert.ok(ui.container.textContent?.includes("Your sign-in expired"))
})

test("coming back after a while covers the page until the sign-in is checked, and only a valid one uncovers it as it was", async (context) => {
    context.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] })
    notifyManager.setScheduler(queueMicrotask)
    let visibility = "visible",
        calls = 0
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility })
    context.after(() => Reflect.deleteProperty(document, "visibilityState"))
    const active = {
        sessionToken: "synthetic-session",
        convexUrl: "https://synthetic.invalid",
        expiresAt: 1,
        user: { id: "1", name: "Synthetic manager" },
        mode: "single",
        servers: [],
    } satisfies WebSession
    let answer: (response: Response) => void = () => {}
    context.mock.method(globalThis, "fetch", () =>
        calls++
            ? new Promise<Response>((resolve) => {
                  answer = resolve
              })
            : Promise.resolve(Response.json(active)),
    )
    const ui = render(createElement(Dashboard))
    const account = () => ui.queryByRole("button", { name: "Account: Synthetic manager" }),
        checking = () => ui.queryByText("Checking your sign-in…") !== null
    await until(() => account() !== null)
    const before = account()!
    before.focus()
    const comeBack = () =>
        act(async () => {
            focusManager.setFocused(false)
            visibility = "hidden"
            fireEvent(document, new window.Event("visibilitychange"))
            context.mock.timers.tick(6 * 60 * 1000)
            visibility = "visible"
            fireEvent(document, new window.Event("visibilitychange"))
        })
    await comeBack()
    assert.equal(checking(), true)
    assert.equal(before.closest("[inert]") !== null, true)
    // A browser takes the focus from an inert page
    before.blur()
    answer(Response.json(active))
    await until(() => !checking())
    assert.equal(account() === before, true, "the page is the same one, with all that was typed in it")
    assert.equal(before.closest("[inert]") === null, true)
    assert.equal(document.activeElement === before, true)
    await comeBack()
    assert.equal(checking(), true)
    // Someone else signed in in another tab meanwhile, who gets a page of their own
    answer(Response.json({ ...active, sessionToken: "other-session", user: { id: "2", name: "Another person" } }))
    await until(() => ui.queryByRole("button", { name: "Account: Another person" }) !== null)
    assert.deepEqual([before.isConnected, ui.container.innerHTML.includes("Synthetic manager")], [false, false])
    await comeBack()
    answer(Response.json({ user: null }, { status: 401 }))
    await until(() => ui.queryByRole("heading", { name: "Sign in to NeonFlux" }) !== null)
    assert.equal(ui.container.textContent?.includes("Another person"), false)
})

test("a computer that slept with a private case open shows nothing of it on waking, not even when the sign-in check never answers", async (context) => {
    context.mock.timers.enable({ apis: ["setInterval", "setTimeout"] })
    notifyManager.setScheduler(queueMicrotask)
    let now = 1_700_000_000_000,
        calls = 0,
        status = "ok"
    context.mock.method(Date, "now", () => now)
    const active = {
        sessionToken: "synthetic-session",
        convexUrl: "https://synthetic.invalid",
        expiresAt: now + 300_000,
        leaseRemainingMs: 300_000,
        user: { id: "1", name: "Synthetic member" },
        mode: "single",
        servers: [],
        memberServers: [{ id: "5", name: "Member server", icon: null, features: ["private"] }],
    } satisfies WebSession
    let answer: (response: Response) => void = () => {}
    context.mock.method(globalThis, "fetch", () =>
        calls++
            ? new Promise<Response>((resolve) => {
                  answer = resolve
              })
            : Promise.resolve(Response.json(active)),
    )
    const access = {
        serverId: "5",
        roleConfigured: true,
        check: { state: "passed", requestedAt: now, checkedAt: now, validUntil: now + 120_000 },
    }
    let views = 0
    const client = {
        connectionState: () => ({ isWebSocketConnected: true, hasEverConnected: true, connectionRetries: 0 }),
        subscribeToConnectionState: () => () => {},
        close: async () => {},
        watchQuery: () => ({ localQueryResult: () => access, onUpdate: () => () => {} }),
        mutation: async () => {
            views++
            const appeal = { appealNo: 3, caseNo: 7, userId: "21", text: "Private words", createdAt: 1 }
            return status === "ok"
                ? { status, data: { type: "appeals", appeals: [{ ...appeal, status: "open", erased: false }] } }
                : { status }
        },
    } as unknown as ConvexReactClient
    const ui = render(
        createElement(Dashboard, {
            clientFactory: () => client,
            location: { section: "private" },
            navigate: () => {},
        }),
    )
    const shown = () => ui.queryByText("Private words") !== null,
        covered = () => ui.queryByText("Checking your sign-in…") !== null
    await until(shown)
    // The clock went on while no timer ran and the tab heard of nothing. The first timer to run finds out
    now += 60 * 60 * 1000
    await act(async () => context.mock.timers.tick(1000))
    assert.deepEqual([shown(), covered(), calls, views], [false, true, 2, 1])
    await act(async () => context.mock.timers.tick(60_000))
    assert.deepEqual([shown(), covered(), views], [false, true, 1])
    status = "checking"
    answer(Response.json(active))
    await until(() => !covered())
    await act(async () => {})
    assert.deepEqual([shown(), views], [false, 2])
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
    await until(() => ui.queryByRole("button", { name: "Account: Synthetic manager" }) !== null)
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
    await until(() => ui.queryByRole("heading", { name: "Sign in to NeonFlux" }) !== null)
    assert.equal(ui.queryByRole("alert"), null)
    cleanup()

    // Standalone Dashboard without router also strips ?authError= via history.replaceState
    window.history.replaceState(null, "", "/?authError=denied")
    calls = 0
    const standaloneResponses = [Response.json(active), Response.json({ user: null }, { status: 401 })]
    context.mock.method(globalThis, "fetch", async () => standaloneResponses[calls++]!)
    ui = render(createElement(Dashboard, { clientFactory }))
    await until(() => ui.queryByRole("button", { name: "Account: Synthetic manager" }) !== null)
    assert.equal(window.location.search, "")
    context.mock.timers.tick(3 * 60 * 1000)
    await until(() => ui.queryByRole("heading", { name: "Sign in to NeonFlux" }) !== null)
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
    await until(() => ui.queryByRole("button", { name: "Account: Synthetic manager" }) !== null)
    fireEvent.click(ui.getByRole("button", { name: "Account: Synthetic manager" }))
    // What a person's account offers sits in one menu: Their data, help and the way out
    assert.match(ui.getByRole("link", { name: "Your data" }).getAttribute("href") ?? "", /\/your-data\/$/)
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

test("Dashboard hydrates initialBootstrap synchronously with zero Checking your sign-in or Loading dashboard flash", (context) => {
    context.mock.timers.enable({ apis: ["setInterval", "setTimeout"] })
    const fetchMock = context.mock.method(globalThis, "fetch", async () => {
        throw new Error("unexpected immediate fetch during fresh bootstrap")
    })
    const active = {
        sessionToken: "bootstrap-session",
        convexUrl: "https://synthetic.invalid",
        expiresAt: Date.now() + 5 * 60 * 1000,
        user: { id: "1", name: "Bootstrapped manager" },
        mode: "single",
        servers: [{ id: "2", name: "Synthetic Alpha", icon: null }],
    } satisfies WebSession
    const fakeClient = {
        connectionState: () => ({ isWebSocketConnected: false, hasEverConnected: false, connectionRetries: 0 }),
        subscribeToConnectionState: () => () => {},
        close: async () => {},
        action: async () => ({ serverId: "2", channels: [], roles: [] }),
        mutation: async () => null,
        watchQuery: () => ({ localQueryResult: () => undefined, onUpdate: () => () => {} }),
    }
    const authUi = render(
        createElement(Dashboard, {
            initialBootstrap: { status: "authenticated", session: active },
            clientFactory: () => fakeClient as never,
        }),
    )
    assert.ok(authUi.getByRole("button", { name: "Account: Bootstrapped manager" }))
    assert.ok(authUi.getByRole("heading", { name: "Synthetic Alpha" }))
    assert.equal(authUi.queryByText("Checking your sign-in…"), null)
    assert.equal(authUi.queryByText("Loading dashboard…"), null)
    assert.ok(authUi.getByText("Connecting…"))
    assert.equal(authUi.queryByText(/Offline/), null)
    assert.equal(fetchMock.mock.callCount(), 0)
    cleanup()

    const unauthUi = render(
        createElement(Dashboard, {
            initialBootstrap: { status: "unauthenticated" },
            clientFactory: () => fakeClient as never,
        }),
    )
    assert.ok(unauthUi.getByRole("heading", { name: "Sign in to NeonFlux" }))
    assert.equal(unauthUi.queryByText("Checking your sign-in…"), null)
    assert.equal(fetchMock.mock.callCount(), 0)
})

test("sessionBootstrapUpdatedAt is immune to server-client clock skew and useSession avoids redundant mount and signed-out focus fetches", async (context) => {
    const clientNow = 1_000_000
    context.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: clientNow })
    notifyManager.setScheduler(queueMicrotask)
    // 4 minutes left on a 5-minute lease -> updatedAt is clientNow - 60s regardless of skewed expiresAt
    assert.equal(sessionBootstrapUpdatedAt(4 * 60 * 1000, clientNow, clientNow + 99_999_999), clientNow - 60_000)
    assert.equal(sessionBootstrapUpdatedAt(4 * 60 * 1000, clientNow, 1), clientNow - 60_000)
    // Fallback to expiresAt when leaseRemainingMs is absent
    assert.equal(sessionBootstrapUpdatedAt(undefined, clientNow, clientNow + 4 * 60 * 1000), clientNow - 60_000)

    const freshSession = {
        sessionToken: "bootstrap-fresh",
        convexUrl: "https://synthetic.invalid",
        expiresAt: 1,
        leaseRemainingMs: 4 * 60 * 1000,
        user: { id: "1", name: "Skew-proof user" },
        mode: "single",
        servers: [],
    } satisfies WebSession
    let calls = 0
    context.mock.method(globalThis, "fetch", async () => {
        calls++
        return Response.json(freshSession)
    })

    // Reload with 4 minutes left (age 60s < 2m staleTime) makes zero immediate POST /api/session calls
    const freshUi = render(
        createElement(SessionProvider, {
            initialBootstrap: { status: "authenticated", session: freshSession, leaseRemainingMs: 4 * 60 * 1000 },
            children: createElement(Probe),
        }),
    )
    await act(() => new Promise((resolve) => setImmediate(resolve)))
    assert.equal(freshUi.container.textContent, "Skew-proof user")
    assert.equal(calls, 0)
    cleanup()

    // Reload with 90s left (age 3.5m > 2m staleTime) refreshes immediately in the background
    const agingSession = { ...freshSession, leaseRemainingMs: 90 * 1000 }
    const agingUi = render(
        createElement(SessionProvider, {
            initialBootstrap: { status: "authenticated", session: agingSession, leaseRemainingMs: 90 * 1000 },
            children: createElement(Probe),
        }),
    )
    await until(() => calls === 1)
    assert.equal(agingUi.container.textContent, "Skew-proof user")
    cleanup()

    // Signed-out visitor never fires wasted 401 POST /api/session calls on mount or window focus
    calls = 0
    focusManager.setFocused(false)
    render(
        createElement(SessionProvider, {
            initialBootstrap: { status: "unauthenticated" },
            children: createElement(Probe),
        }),
    )
    await act(() => new Promise((resolve) => setImmediate(resolve)))
    assert.equal(calls, 0)
    context.mock.timers.tick(10 * 60 * 1000)
    focusManager.setFocused(true)
    await act(() => new Promise((resolve) => setImmediate(resolve)))
    assert.equal(calls, 0)
})

test("Two tabs renew the sign-in one after the other, and a tab that hangs keeps the other waiting only for a moment", async (context) => {
    context.mock.timers.enable({ apis: ["setInterval", "setTimeout"] })
    notifyManager.setScheduler(queueMicrotask)
    // The browser's locks, which every tab of a site shares
    let last: Promise<unknown> = Promise.resolve()
    const request = (_name: string, options: { signal: AbortSignal }, work: () => Promise<unknown>) => {
        const turn = last.then(() => {
            if (options.signal.aborted) throw new DOMException("Aborted", "AbortError")
            return work()
        })
        last = turn.catch(() => undefined)
        return Promise.race([
            turn,
            new Promise((_, reject) =>
                options.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))),
            ),
        ])
    }
    withLocks({ request })
    context.after(() => withLocks(undefined))
    const answers: (() => void)[] = []
    context.mock.method(
        globalThis,
        "fetch",
        () =>
            new Promise<Response>((resolve) =>
                answers.push(() =>
                    resolve(
                        Response.json({
                            sessionToken: "synthetic-session",
                            convexUrl: "https://synthetic.invalid",
                            expiresAt: 1,
                            user: { id: "1", name: "Synthetic user" },
                            mode: "single",
                            servers: [],
                        } satisfies WebSession),
                    ),
                ),
            ),
    )
    const tab = () => render(createElement(SessionProvider, null, createElement(Probe)))
    const first = tab(),
        second = tab()
    await until(() => answers.length === 1)
    answers[0]!()
    await until(() => first.container.textContent === "Synthetic user" && answers.length === 2)
    // The second tab's answer never comes, and a third one goes on without it
    const third = tab()
    await act(() => new Promise((resolve) => setImmediate(resolve)))
    assert.equal(answers.length, 2)
    context.mock.timers.tick(10000)
    await until(() => answers.length === 3)
    answers[2]!()
    await until(() => third.container.textContent === "Synthetic user")
    assert.equal(second.container.textContent, "none")
})
