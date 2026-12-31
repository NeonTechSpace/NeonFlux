import assert from "node:assert/strict"
import { afterEach, test, type TestContext } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import type { WebSession } from "../src/dashboard-api.ts"
import type { VerificationRide, VerificationView } from "@neonflux/backend/verification-contracts"
import { encodeMotionFrames, MOTION_CAPTCHA_VERSION } from "@neonflux/contracts/motion-captcha"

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
const { notifyManager, defaultScheduler } = await import("@tanstack/react-query")
const { VerificationChallenge, VerificationPage } = await import("../src/verification-page.tsx")
afterEach(() => {
    cleanup()
    window.sessionStorage.clear()
    window.history.replaceState(null, "", "/")
    delete window.turnstile
    notifyManager.setScheduler(defaultScheduler)
})
async function until(check: () => boolean) {
    for (let turn = 0; turn < 200 && !check(); turn++) await act(() => new Promise((resolve) => setImmediate(resolve)))
    assert(check())
}
// Animation frames run only when the test calls them
function motionCanvas(context: TestContext) {
    const callbacks = new Map<number, FrameRequestCallback>()
    let handles = 0
    for (const [name, value] of Object.entries({
        requestAnimationFrame: (callback: FrameRequestCallback) => {
            callbacks.set(++handles, callback)
            return handles
        },
        cancelAnimationFrame: (handle: number) => {
            callbacks.delete(handle)
        },
    }))
        Object.defineProperty(window, name, { value, configurable: true, writable: true })
    context.after(() => {
        Reflect.deleteProperty(window, "requestAnimationFrame")
        Reflect.deleteProperty(window, "cancelAnimationFrame")
    })
    const surface = new Proxy<Record<string, unknown>>(
        { createRadialGradient: () => ({ addColorStop: () => {} }) },
        { get: (known, name) => known[String(name)] ?? (() => {}), set: () => true },
    )
    context.mock.method(window.HTMLCanvasElement.prototype, "getContext", () => surface)
    return {
        pending: () => callbacks.size,
        frame: (time: number) => {
            const due = [...callbacks.values()]
            callbacks.clear()
            for (const callback of due) callback(time)
        },
    }
}
const frames = (count: number) => encodeMotionFrames(Array.from({ length: count }, () => [{ x: 9, y: 9, color: 0 }]))
/** Takes the spark with an arrow key and plays on for some milliseconds, at twenty pictures a second */
async function rideFor(
    ui: { getByRole: (role: string) => HTMLElement },
    motion: { frame: (time: number) => void },
    ms: number,
) {
    await act(async () => motion.frame(0))
    await act(async () => motion.frame(16))
    fireEvent.keyDown(ui.getByRole("application"), { key: "ArrowRight" })
    for (let time = 66; time <= ms; time += 50) await act(async () => motion.frame(time))
}

test("Start waits for Turnstile, clears expired tokens and resets after a failed submission", async (context) => {
    context.mock.method(Date, "now", () => 100000)
    let callbacks: Parameters<NonNullable<Window["turnstile"]>["render"]>[1] | undefined
    const renderedOptions: Array<Parameters<NonNullable<Window["turnstile"]>["render"]>[1]> = []
    let resets = 0,
        removals = 0
    window.turnstile = {
        ready: () => {
            throw new Error(
                "[Cloudflare Turnstile] Remove async/defer from the Turnstile api.js script tag before using turnstile.ready()",
            )
        },
        render: (_container, options) => {
            callbacks = options
            renderedOptions.push(options)
            return "synthetic-widget"
        },
        reset: () => {
            resets++
        },
        remove: () => {
            removals++
        },
    }
    const requests: Array<Record<string, unknown>> = []
    context.mock.method(globalThis, "fetch", async (_: unknown, init: RequestInit) => {
        const data = JSON.parse(String(init.body)) as Record<string, unknown>
        requests.push(data)
        if (data.operation === "start") return Response.json({ error: "Synthetic provider failure" }, { status: 503 })
        return Response.json({
            challengeId: "test",
            panelName: "Verify",
            serverId: "2",
            status: "issued",
            linkExpiresAt: 700000,
            expiresAt: 700000,
            attemptsRemaining: 2,
            turnstile: true,
            turnstileSiteKey: "synthetic-public-key",
        })
    })
    let ui!: ReturnType<typeof render>
    await act(async () => {
        ui = render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test user" }))
    })
    const start = ui.getByRole("button", { name: "Start" }) as HTMLButtonElement
    assert.equal(start.disabled, true)
    assert.equal(callbacks?.action, "verification_start")
    assert.equal(callbacks?.theme, "dark")
    assert.equal(callbacks?.size, "flexible")
    await act(async () => {
        callbacks?.callback("synthetic-first-token")
    })
    assert.equal(start.disabled, false)
    await act(async () => {
        callbacks?.["expired-callback"]()
    })
    assert.equal(start.disabled, true)
    await act(async () => {
        callbacks?.callback("synthetic-next-token")
    })
    await act(async () => {
        fireEvent.click(start)
    })
    assert.deepEqual(requests[1], {
        operation: "start",
        version: MOTION_CAPTCHA_VERSION,
        linkToken: "a".repeat(32),
        turnstileToken: "synthetic-next-token",
    })
    assert.equal(resets, 1)
    assert.equal(start.disabled, true)
    await act(async () => {
        callbacks?.callback("synthetic-retry-token")
    })
    assert.equal(start.disabled, false)
    ui.unmount()
    assert.equal(removals, 1)

    // Narrow rendered container (0 < clientWidth < 300) selects compact Turnstile size
    const originalClientWidth = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, "clientWidth")
    Object.defineProperty(window.HTMLElement.prototype, "clientWidth", {
        configurable: true,
        get: () => 260,
    })
    try {
        let narrowUi!: ReturnType<typeof render>
        await act(async () => {
            narrowUi = render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test user" }))
        })
        assert.equal(renderedOptions.length, 2)
        assert.equal(renderedOptions[1]?.size, "compact")
        narrowUi.unmount()
    } finally {
        if (originalClientWidth) Object.defineProperty(window.HTMLElement.prototype, "clientWidth", originalClientWidth)
        else Reflect.deleteProperty(window.HTMLElement.prototype, "clientWidth")
    }
})

test("Without Cloudflare the check starts at once, loads nothing of it and does not name it", async (context) => {
    context.mock.method(Date, "now", () => 100000)
    motionCanvas(context)
    const requests: Array<Record<string, unknown>> = [],
        { motion: _motion, ...base } = activeView(),
        issued: VerificationView = { ...base, status: "issued", expiresAt: 700000 }
    context.mock.method(globalThis, "fetch", async (_: unknown, init: RequestInit) => {
        const data = JSON.parse(String(init.body)) as Record<string, unknown>
        requests.push(data)
        return Response.json(data.operation === "start" ? activeView() : issued)
    })
    let ui!: ReturnType<typeof render>
    await act(async () => {
        ui = render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test user" }))
    })
    assert.equal(ui.container.querySelector(".turnstile-slot"), null)
    assert.equal(document.querySelector('script[src*="cloudflare"]'), null)
    assert.doesNotMatch(ui.container.textContent ?? "", /Cloudflare/)
    assert.match(ui.getByLabelText("Verification privacy notice").textContent ?? "", /!mydata/)
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Start" }))
    })
    assert.deepEqual(requests[1], {
        operation: "start",
        linkToken: "a".repeat(32),
        version: MOTION_CAPTCHA_VERSION,
    })
    assert.ok(ui.getByRole("application"))
})

test("A server that asks Cloudflare on a website without its key says so instead of failing on Start", async (context) => {
    context.mock.method(Date, "now", () => 100000)
    const { motion: _motion, ...base } = activeView()
    context.mock.method(globalThis, "fetch", async () =>
        Response.json({ ...base, status: "issued", expiresAt: 700000, turnstile: true }),
    )
    let ui!: ReturnType<typeof render>
    await act(async () => {
        ui = render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test user" }))
    })
    assert.equal((ui.getByRole("button", { name: "Start" }) as HTMLButtonElement).disabled, true)
    assert.match(ui.getByRole("alert").textContent ?? "", /Cloudflare's part of this check is missing here/)
})

test("A page read before the server turned Cloudflare on shows its check after the refusal", async (context) => {
    context.mock.method(Date, "now", () => 100000)
    let rendered = 0
    window.turnstile = {
        ready: () => {},
        render: () => {
            rendered++
            return "synthetic-widget"
        },
        reset: () => {},
        remove: () => {},
    }
    const { motion: _motion, ...base } = activeView()
    context.mock.method(globalThis, "fetch", async (_: unknown, init: RequestInit) =>
        JSON.parse(String(init.body)).operation === "start"
            ? Response.json(
                  {
                      error: "Cloudflare did not accept this browser. Try its check again",
                      turnstileSiteKey: "synthetic-public-key",
                  },
                  { status: 400 },
              )
            : Response.json({ ...base, status: "issued", expiresAt: 700000 }),
    )
    let ui!: ReturnType<typeof render>
    await act(async () => {
        ui = render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test user" }))
    })
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Start" }))
    })
    assert.equal(rendered, 1)
    assert.equal((ui.getByRole("button", { name: "Start" }) as HTMLButtonElement).disabled, true)
})

test("A final rejection shows its message without a retry that cannot succeed", async (context) => {
    let calls = 0
    context.mock.method(globalThis, "fetch", async () => {
        calls++
        return Response.json(
            {
                error: "This verification link can no longer be used. Return to the server and react to the verification panel for a new link",
                final: true,
            },
            { status: 403 },
        )
    })
    let ui!: ReturnType<typeof render>
    await act(async () => {
        ui = render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test user" }))
    })
    assert.match(ui.getByRole("alert").textContent ?? "", /can no longer be used/)
    assert.ok(ui.queryByRole("button", { name: "Try again" }) === null)
    assert.ok(ui.queryByRole("status") === null)
    assert.equal(calls, 1)
})

const activeView = (): VerificationView => ({
    challengeId: "spark1",
    panelName: "internal_lowercase_name",
    serverId: "2",
    status: "started",
    linkExpiresAt: 700000,
    expiresAt: 190000,
    attemptsRemaining: 2,
    motion: frames(120),
})

/** A backend that answers a beginning with motion and each check with what the test gives */
function rideBackend(context: TestContext, check: (body: Record<string, unknown>) => VerificationRide | Response) {
    const requests: Array<Record<string, unknown>> = [],
        urls: string[] = []
    context.mock.method(globalThis, "fetch", async (url: unknown, init: RequestInit) => {
        const data = JSON.parse(String(init.body)) as Record<string, unknown>
        requests.push(data)
        urls.push(String(url))
        if (data.operation !== "ride") return Response.json(activeView())
        if (data.from !== undefined) return Response.json({ ride: 7, light: 0.25, motion: frames(46) })
        const answer = check(data)
        return answer instanceof Response ? answer : Response.json(answer)
    })
    return { requests, urls }
}
const ended = (status: VerificationView["status"], attemptsRemaining: number): VerificationView => {
    const { motion: _motion, ...rest } = activeView()
    return { ...rest, status, attemptsRemaining }
}

test("A won ride ends the check and waits for the role", async (context) => {
    context.mock.method(Date, "now", () => 100000)
    const motion = motionCanvas(context),
        { requests, urls } = rideBackend(context, () => ({ light: 1, view: ended("solved", 1) }))
    let ui!: ReturnType<typeof render>
    await act(async () => {
        ui = render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test user" }))
    })
    assert.ok(ui.getByRole("heading", { name: "Keep the spark inside the moving dots" }))
    assert.ok(ui.queryByText("internal_lowercase_name") === null)
    assert.ok(ui.getByRole("timer", { name: "90 seconds remaining" }))
    await rideFor(ui, motion, 2500)
    assert.deepEqual(urls.slice(0, 3), ["/api/verification", "/api/verification?ride", "/api/verification?ride"])
    assert.equal(requests[1]!.challengeId, "spark1")
    assert.equal(typeof requests[1]!.from, "number")
    assert.deepEqual(Object.keys(requests[2]!).sort(), ["challengeId", "frames", "operation", "path", "ride"])
    assert.equal(ui.queryByText("You are in"), null)
    assert.ok(ui.getByRole("heading", { name: "You passed" }))
    assert.ok(ui.queryByRole("application") === null)
})

test("A lost ride counts the tries down and keeps the field, and the last one ends the check", async (context) => {
    context.mock.method(Date, "now", () => 100000)
    const motion = motionCanvas(context)
    let left = 2
    rideBackend(context, () => {
        left--
        return { light: 0, whirl: { x: 60, y: 60 }, view: ended(left ? "started" : "failed", left) }
    })
    let ui!: ReturnType<typeof render>
    await act(async () => {
        ui = render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test user" }))
    })
    assert.ok(ui.getByText("2 tries left"))
    await rideFor(ui, motion, 3500)
    assert.ok(ui.getByText("1 try left"))
    assert.ok(ui.getByText("The spark went out. Take it again"))
    assert.ok(ui.getByRole("application"))
    fireEvent.keyDown(ui.getByRole("application"), { key: "ArrowRight" })
    await act(async () => motion.frame(3550))
    assert.equal(ui.queryByText("The spark went out. Take it again"), null)
    for (let time = 3600; time < 7000; time += 50) await act(async () => motion.frame(time))
    assert.ok(ui.getByRole("heading", { name: "No tries left" }))
})

test("After the last try the page counts down to the next link and then says how to get it", async (context) => {
    let time = 100000,
        tick: (() => void) | undefined
    context.mock.method(Date, "now", () => time)
    context.mock.method(window, "setInterval", (callback: () => void) => {
        tick = callback
        return 1
    })
    context.mock.method(window, "clearInterval", () => {})
    motionCanvas(context)
    context.mock.method(globalThis, "fetch", async () => Response.json({ ...ended("failed", 0), retryAt: 225000 }))
    let ui!: ReturnType<typeof render>
    await act(async () => {
        ui = render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test user" }))
    })
    assert.ok(ui.getByRole("heading", { name: "No tries left" }))
    assert.ok(ui.getByText("2:05"))
    time = 216000
    await act(async () => tick?.())
    assert.ok(ui.getByText("0:09"))
    assert.equal(ui.queryByText(/new link/), null)
    time = 225000
    await act(async () => tick?.())
    assert.ok(ui.getByText(/new link.*reaction off the rules message/))
})

test("Staff assistance pauses the canvas and expiry shows how to get a new link", async (context) => {
    let time = 100000,
        tick: (() => void) | undefined
    context.mock.method(Date, "now", () => time)
    context.mock.method(window, "setInterval", (callback: () => void) => {
        tick = callback
        return 1
    })
    context.mock.method(window, "clearInterval", () => {})
    const motion = motionCanvas(context)
    context.mock.method(globalThis, "fetch", async () => Response.json(activeView()))
    let ui!: ReturnType<typeof render>
    await act(async () => {
        ui = render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test user" }))
    })
    motion.frame(0)
    motion.frame(16)
    const details = ui.container.querySelector("details")!
    await act(async () => {
        details.open = true
        fireEvent(details, new window.Event("toggle"))
    })
    assert.equal(motion.pending(), 0)
    await act(async () => {
        details.open = false
        fireEvent(details, new window.Event("toggle"))
    })
    assert.equal(motion.pending(), 1)
    time = 190000
    await act(async () => {
        tick?.()
    })
    assert.ok(ui.getByRole("heading", { name: "Time is up" }))
    assert.ok(ui.getByText(/new link.*reaction off the rules message/))
    assert.ok(ui.queryByRole("application") === null)
    assert.equal(motion.pending(), 0)
})

test("A device whose clock is minutes off counts down the real time that is left", async (context) => {
    // The check ends at 190000, and this device is four minutes ahead of the website
    context.mock.method(Date, "now", () => 340000)
    motionCanvas(context)
    context.mock.method(globalThis, "fetch", async () => Response.json({ ...activeView(), now: 100000 }))
    let ui!: ReturnType<typeof render>
    await act(async () => {
        ui = render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test user" }))
    })
    assert.equal(ui.queryByRole("heading", { name: "Time is up" }), null)
    assert.ok(ui.getByRole("application"))
})

test("The assistance block gives the request reference until the request is solved", async (context) => {
    context.mock.method(Date, "now", () => 100000)
    motionCanvas(context)
    let view = { ...activeView(), prefix: "??" }
    context.mock.method(globalThis, "fetch", async () => Response.json(view))
    let ui!: ReturnType<typeof render>
    await act(async () => {
        ui = render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test user" }))
    })
    const assistance = ui.container.querySelector(".gate-help")!
    assert.deepEqual(
        [...assistance.querySelectorAll("code")].map((code) => code.textContent),
        ["??verify review spark1"],
    )
    assert.ok(!assistance.textContent?.includes("a".repeat(32)))
    view = { ...view, status: "solved" }
    await act(async () => {
        ui.unmount()
        ui = render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test user" }))
    })
    assert.equal(ui.container.querySelectorAll(".gate-help code").length, 0)
})

test("A final error shows no request reference", async (context) => {
    context.mock.method(globalThis, "fetch", async () =>
        Response.json({ error: "This verification link can no longer be used", final: true }, { status: 403 }),
    )
    let ui!: ReturnType<typeof render>
    await act(async () => {
        ui = render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test user" }))
    })
    assert.equal(ui.container.querySelectorAll("code").length, 0)
})

test("A refused ride stops play with the reason", async (context) => {
    context.mock.method(Date, "now", () => 100000)
    const motion = motionCanvas(context)
    rideBackend(context, () =>
        Response.json({ final: true, error: "This verification link can no longer be used" }, { status: 409 }),
    )
    let ui!: ReturnType<typeof render>
    await act(async () => {
        ui = render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test user" }))
    })
    await rideFor(ui, motion, 1200)
    assert.ok(ui.getByText("This verification link can no longer be used"))
    assert.ok(ui.queryByRole("application") === null)
    assert.equal(motion.pending(), 0)
})

test("A lost connection says so, and the spark can be taken again when it is back", async (context) => {
    context.mock.method(Date, "now", () => 100000)
    // The canvas waits a little longer before each repeat
    context.mock.method(window, "setTimeout", (callback: () => void) => {
        queueMicrotask(callback)
        return 0
    })
    const motion = motionCanvas(context)
    let fail = true
    rideBackend(context, () => {
        if (fail) throw new Error("Synthetic connection failure")
        return { light: 0.3, motion: frames(12) }
    })
    let ui!: ReturnType<typeof render>
    await act(async () => {
        ui = render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test user" }))
    })
    await rideFor(ui, motion, 1200)
    await until(() => ui.queryByRole("alert") !== null)
    assert.match(ui.getByRole("alert").textContent ?? "", /connection was lost/)
    fail = false
    fireEvent.keyUp(ui.getByRole("application"), { key: "ArrowRight" })
    fireEvent.keyDown(ui.getByRole("application"), { key: "ArrowRight" })
    for (let time = 1250; time < 2500; time += 50) await act(async () => motion.frame(time))
    assert.equal(ui.queryByRole("alert"), null)
})

test("Role delivery failure shows a warning state instead of a green completion, failed shows an error mark, and Copy copies the reference", async (context) => {
    context.mock.method(Date, "now", () => 100000)
    motionCanvas(context)
    const copied: string[] = []
    Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
            writeText: async (text: string) => {
                copied.push(text)
            },
        },
    })
    const { motion: _motion, ...baseView } = activeView()
    let view: VerificationView = { ...baseView, status: "solved", deliveryOutcome: "failed" }
    context.mock.method(globalThis, "fetch", async () => Response.json(view))
    let ui!: ReturnType<typeof render>
    await act(async () => {
        ui = render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test user" }))
    })
    const warning = ui.getByRole("alert")
    assert.equal(warning.dataset.tone, "problem")
    assert.ok(ui.getByRole("heading", { name: "You passed, but the role is missing" }))
    assert.equal(ui.queryByText("You are in"), null)
    cleanup()
    view = { ...baseView, status: "failed", attemptsRemaining: 0 }
    await act(async () => {
        ui = render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test user" }))
    })
    const failed = ui.getByRole("alert")
    assert.equal(failed.dataset.tone, "problem")
    assert.ok(ui.getByRole("heading", { name: "No tries left" }))
    const copyRef = ui.getByRole("button", { name: "Copy review command" })
    await act(async () => {
        fireEvent.click(copyRef)
    })
    assert.deepEqual(copied, ["!verify review spark1"])
    assert.equal(copyRef.textContent, "Copied")
})

test("CopyButton shows Select to copy when clipboard write fails or is unavailable", async (context) => {
    context.mock.method(Date, "now", () => 100000)
    motionCanvas(context)
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard")
    context.after(() => {
        if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard)
        else Reflect.deleteProperty(navigator, "clipboard")
    })
    const { motion: _motion, ...baseView } = activeView()
    const failedView: VerificationView = { ...baseView, status: "failed", attemptsRemaining: 0 }
    context.mock.method(globalThis, "fetch", async () => Response.json(failedView))

    // Rejecting clipboard.writeText switches button to Select to copy with is-failed state
    Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
            writeText: async () => {
                throw new Error("Permission denied")
            },
        },
    })
    let ui!: ReturnType<typeof render>
    await act(async () => {
        ui = render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test user" }))
    })
    const copyRef = ui.getByRole("button", { name: "Copy review command" })
    await act(async () => {
        fireEvent.click(copyRef)
    })
    assert.equal(copyRef.textContent, "Select to copy")
    assert.equal(copyRef.getAttribute("aria-label"), "Select review command to copy")
    assert.equal(copyRef.classList.contains("is-failed"), true)
    cleanup()

    // Missing navigator.clipboard also gives immediate Select to copy feedback
    Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: undefined,
    })
    await act(async () => {
        ui = render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test user" }))
    })
    const copyCmd = ui.getByRole("button", { name: "Copy review command" })
    await act(async () => {
        fireEvent.click(copyCmd)
    })
    assert.equal(copyCmd.textContent, "Select to copy")
    assert.equal(copyCmd.getAttribute("aria-label"), "Select review command to copy")
    assert.equal(copyCmd.classList.contains("is-failed"), true)
})

test("Verification countdown interval stops once the challenge is solved or expired", async (context) => {
    let intervals = 0,
        clears = 0
    const nativeSetInterval = window.setInterval.bind(window),
        nativeClearInterval = window.clearInterval.bind(window)
    context.mock.method(window, "setInterval", (...args: Parameters<typeof window.setInterval>) => {
        intervals++
        return nativeSetInterval(...args)
    })
    context.mock.method(window, "clearInterval", (id: number) => {
        clears++
        nativeClearInterval(id)
    })
    context.mock.method(Date, "now", () => 100000)
    const { motion: _motion, ...baseView } = activeView()
    const solvedView: VerificationView = { ...baseView, status: "solved" }
    context.mock.method(globalThis, "fetch", async () => Response.json(solvedView))
    await act(async () => {
        render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test user" }))
    })
    assert.equal(intervals, 0)
    cleanup()
    const expiredView: VerificationView = { ...baseView, status: "expired" }
    context.mock.method(globalThis, "fetch", async () => Response.json(expiredView))
    await act(async () => {
        render(createElement(VerificationChallenge, { token: "b".repeat(32), userName: "Test user" }))
    })
    assert.equal(intervals, 0)
    cleanup()
    const issuedView: VerificationView = { ...baseView, status: "issued", linkExpiresAt: 700000 }
    context.mock.method(globalThis, "fetch", async () => Response.json(issuedView))
    await act(async () => {
        render(createElement(VerificationChallenge, { token: "c".repeat(32), userName: "Test user" }))
    })
    assert.equal(intervals, 1)
    cleanup()
    assert.equal(clears, 1)
})

test("Verification page shows upfront Art. 13 privacy disclosure with Cloudflare policy link and !mydata, and offers a person's decision", async (context) => {
    context.mock.method(Date, "now", () => 100000)
    const { motion: _motion, ...baseView } = activeView()
    const issuedView = { ...baseView, status: "issued" as const, linkExpiresAt: 700000, turnstile: true }
    context.mock.method(globalThis, "fetch", async () => Response.json(issuedView))
    let ui!: ReturnType<typeof render>
    await act(async () => {
        ui = render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test user" }))
    })
    const privacy = ui.getByLabelText("Verification privacy notice")
    const link = privacy.querySelector(
        'a[href="https://www.cloudflare.com/privacypolicy/"]',
    ) as HTMLAnchorElement | null
    assert.ok(link)
    assert.equal(link.textContent, "Cloudflare Turnstile")
    assert.equal(link.target, "_blank")
    assert.equal(link.rel, "noreferrer")
    assert.match(privacy.textContent ?? "", /does not save your IP/i)
    assert.match(privacy.textContent ?? "", /track you across servers/i)
    assert.match(privacy.textContent ?? "", /!mydata/)
    // What to do, and by what, is said while no time runs
    assert.ok(ui.getByText(/take the glowing spark with your mouse, a finger or the arrow keys/))
    const staff = ui.getByText("Let the staff decide instead").closest("details")!
    assert.match(staff.textContent ?? "", /!verify review spark1/)
})

test("Verification page surfaces a 429 velocity error directing the member to !verify review", async (context) => {
    context.mock.method(Date, "now", () => 100000)
    let callbacks: Parameters<NonNullable<Window["turnstile"]>["render"]>[1] | undefined
    window.turnstile = {
        ready: () => {},
        render: (_container, options) => {
            callbacks = options
            return "synthetic-widget"
        },
        reset: () => {},
        remove: () => {},
    }
    const { motion: _motion, ...baseView } = activeView()
    const issuedView = {
        ...baseView,
        status: "issued" as const,
        linkExpiresAt: 700000,
        turnstile: true,
        turnstileSiteKey: "synthetic-public-key",
    }
    context.mock.method(globalThis, "fetch", async (_: unknown, init: RequestInit) => {
        const data = JSON.parse(String(init.body)) as Record<string, unknown>
        if (data.operation === "start")
            return Response.json(
                {
                    error: "Too many verification starts from this connection for this server. Ask server staff for manual verification with !verify review",
                },
                { status: 429 },
            )
        return Response.json(issuedView)
    })
    let ui!: ReturnType<typeof render>
    await act(async () => {
        ui = render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test user" }))
    })
    await act(async () => {
        callbacks?.callback("synthetic-token")
    })
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Start" }))
    })
    assert.match(ui.getByRole("alert").textContent ?? "", /!verify review/)
    assert.equal(ui.queryByRole("button", { name: "Try again" }), null)
})

test("4xx Turnstile rejection surfaces server error message without offering a broken Try again button", async (context) => {
    context.mock.method(Date, "now", () => 100000)
    let callbacks: Parameters<NonNullable<Window["turnstile"]>["render"]>[1] | undefined
    window.turnstile = {
        ready: () => {},
        render: (_container, options) => {
            callbacks = options
            return "synthetic-widget"
        },
        reset: () => {},
        remove: () => {},
    }
    const { motion: _motion, ...baseView } = activeView()
    const issuedView = {
        ...baseView,
        status: "issued" as const,
        linkExpiresAt: 700000,
        turnstile: true,
        turnstileSiteKey: "synthetic-public-key",
    }
    context.mock.method(globalThis, "fetch", async (_: unknown, init: RequestInit) => {
        const data = JSON.parse(String(init.body)) as Record<string, unknown>
        if (data.operation === "start")
            return Response.json(
                { error: "Cloudflare did not accept this browser. Try its check again" },
                { status: 403 },
            )
        return Response.json(issuedView)
    })
    let ui!: ReturnType<typeof render>
    await act(async () => {
        ui = render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test user" }))
    })
    await act(async () => {
        callbacks?.callback("synthetic-token")
    })
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Start" }))
    })
    assert.match(ui.getByRole("alert").textContent ?? "", /Cloudflare did not accept this browser/)
    assert.equal(ui.queryByRole("button", { name: "Try again" }), null)
})

test("VerificationPage lets signed-in users sign out in place without losing the token and preserves authError on SignIn", async (context) => {
    context.mock.timers.enable({ apis: ["setInterval", "setTimeout"] })
    notifyManager.setScheduler(queueMicrotask)
    const token = "c".repeat(32)
    const activeSession: WebSession = {
        sessionToken: "synthetic-session",
        convexUrl: "https://synthetic.invalid",
        expiresAt: 1,
        user: { id: "1", name: "Wrong account" },
        mode: "single",
        servers: [],
    }
    window.sessionStorage.setItem('neonflux.draft.v1:["1","2","general","form"]', '{"values":{}}')
    window.sessionStorage.setItem("neonflux.catalog.v1:hash:2", '{"serverId":"2"}')
    let signedIn = true
    let deleteCalls = 0
    context.mock.method(globalThis, "fetch", async (url: unknown, init?: RequestInit) => {
        const href = String(url)
        if (href === "/api/session" && init?.method === "DELETE") {
            deleteCalls++
            signedIn = false
            return Response.json({ signedOut: true })
        }
        if (href === "/api/session") {
            return signedIn ? Response.json(activeSession) : Response.json({ user: null }, { status: 401 })
        }
        return Response.json(
            {
                error: "This link was sent to a different Fluxer account. Sign out, then sign in as the account that received the link",
                final: true,
            },
            { status: 403 },
        )
    })
    const ui = render(createElement(VerificationPage, { token }))
    await until(() => ui.container.textContent?.includes("Signed in as Wrong account") ?? false)
    // Beside the account's name, so someone signed in as the wrong one finds it without opening a menu
    const signOutBtn = ui.getByRole("button", { name: "Sign out" })
    await act(async () => {
        fireEvent.click(signOutBtn)
    })
    await until(() => ui.container.textContent?.includes("Sign in to get in") ?? false)
    assert.equal(deleteCalls, 1)
    assert.equal(window.sessionStorage.length, 0)
    const signInLink = ui.getByRole("link", { name: /Sign in with Fluxer/ })
    assert.equal(
        signInLink.getAttribute("href"),
        `/auth/fluxer?returnTo=${encodeURIComponent(`/verify?token=${token}`)}`,
    )
    assert.equal(ui.queryByRole("button", { name: "Sign out" }), null)
    cleanup()

    // Validated authError is passed into SignIn on /verify
    const errUi = render(createElement(VerificationPage, { token, authError: "denied" }))
    await until(() => errUi.container.textContent?.includes("Sign in to get in") ?? false)
    assert.match(errUi.getByRole("alert").textContent ?? "", /Sign-in was cancelled/)
})

test("VerificationPage refetches session and shows SignIn when /api/verification returns HTTP 401", async (context) => {
    context.mock.timers.enable({ apis: ["setInterval", "setTimeout"] })
    notifyManager.setScheduler(queueMicrotask)
    const token = "d".repeat(32)
    const activeSession: WebSession = {
        sessionToken: "synthetic-session",
        convexUrl: "https://synthetic.invalid",
        expiresAt: 1,
        user: { id: "1", name: "Expired account" },
        mode: "single",
        servers: [],
    }
    let sessionCalls = 0
    context.mock.method(globalThis, "fetch", async (url: unknown) => {
        if (String(url) === "/api/session") {
            sessionCalls++
            return sessionCalls === 1 ? Response.json(activeSession) : Response.json({ user: null }, { status: 401 })
        }
        return Response.json(
            { error: "Your sign-in expired. Sign in again, then reopen the verification link", final: true },
            { status: 401 },
        )
    })
    const ui = render(createElement(VerificationPage, { token }))
    await until(() => ui.container.textContent?.includes("Sign in to get in") ?? false)
    assert.equal(sessionCalls, 2)
    assert.equal(ui.queryByRole("button", { name: "Account: Expired account" }), null)
    const signInLink = ui.getByRole("link", { name: /Sign in with Fluxer/ })
    assert.equal(
        signInLink.getAttribute("href"),
        `/auth/fluxer?returnTo=${encodeURIComponent(`/verify?token=${token}`)}`,
    )
})

test("VerificationPage omits duplicate AmbientLava, and keeps a steady heading and button while loading sign-in", async (context) => {
    context.mock.timers.enable({ apis: ["setInterval", "setTimeout"] })
    notifyManager.setScheduler(queueMicrotask)
    context.mock.method(Date, "now", () => 100000)
    window.turnstile = {
        ready: () => {},
        render: () => "synthetic-widget",
        reset: () => {},
        remove: () => {},
    }
    let resolveSession: ((response: Response) => void) | undefined
    context.mock.method(globalThis, "fetch", async (url: unknown) => {
        if (String(url) === "/api/session") {
            return new Promise<Response>((resolve) => {
                resolveSession = resolve
            })
        }
        return Response.json({
            challengeId: "test",
            panelName: "Verify",
            serverId: "2",
            status: "issued",
            linkExpiresAt: 700000,
            expiresAt: 700000,
            attemptsRemaining: 2,
            turnstile: true,
            turnstileSiteKey: "synthetic-public-key",
        })
    })
    const ui = render(createElement(VerificationPage, { token: "e".repeat(32) }))
    // No duplicate AmbientLava canvas (lifted to __root.tsx), MotionToggle stays, and heading is already steady
    assert.equal(ui.container.querySelector("canvas.ambient-lava"), null)
    assert.ok(ui.container.querySelector("button.motion-toggle"))
    assert.ok(ui.getByText("Checking sign-in…"))
    assert.equal((ui.getByRole("button", { name: "Start" }) as HTMLButtonElement).disabled, true)
    const steady = ui.getByRole("heading", { level: 1 }).textContent

    await act(async () => {
        resolveSession?.(
            Response.json({
                sessionToken: "synthetic-session",
                convexUrl: "https://synthetic.invalid",
                expiresAt: 1,
                user: { id: "1", name: "Member" },
                mode: "single",
                servers: [],
            } satisfies WebSession),
        )
    })
    await until(() => ui.container.querySelector(".turnstile-slot .turnstile-widget") !== null)
    assert.ok(ui.container.querySelector(".turnstile-slot .turnstile-widget"))
    assert.equal(ui.getByRole("heading", { level: 1 }).textContent, steady)
})

test("VerificationPage seeds SessionProvider from initialBootstrap without flashing Checking sign-in", async (context) => {
    context.mock.timers.enable({ apis: ["setInterval", "setTimeout"] })
    notifyManager.setScheduler(queueMicrotask)
    const token = "f".repeat(32)
    let sessionFetches = 0
    context.mock.method(globalThis, "fetch", async (url: unknown) => {
        if (String(url) === "/api/session") {
            sessionFetches++
            return Response.json({ user: null }, { status: 401 })
        }
        return Response.json({
            challengeId: "boot1",
            panelName: "Verify",
            serverId: "2",
            status: "issued",
            linkExpiresAt: Date.now() + 600_000,
            expiresAt: Date.now() + 600_000,
            attemptsRemaining: 2,
        })
    })

    // Unauthenticated bootstrap renders SignIn immediately without Checking sign-in or /api/session fetch
    const unauth = render(createElement(VerificationPage, { token, initialBootstrap: { status: "unauthenticated" } }))
    assert.ok(unauth.getByText("Sign in to get in"))
    assert.equal(unauth.queryByText("Checking sign-in…"), null)
    assert.equal(sessionFetches, 0)
    unauth.unmount()

    // Authenticated bootstrap renders VerificationChallenge immediately without Checking sign-in
    const session: WebSession = {
        sessionToken: "synthetic-session",
        convexUrl: "https://synthetic.invalid",
        expiresAt: Date.now() + 10 * 60 * 1000,
        user: { id: "1", name: "Bootstrapped Member" },
        mode: "single",
        servers: [],
    }
    const auth = render(
        createElement(VerificationPage, { token, initialBootstrap: { status: "authenticated", session } }),
    )
    assert.ok(auth.getByRole("button", { name: "Account: Bootstrapped Member" }))
    assert.equal(auth.queryByText("Checking sign-in…"), null)
    await until(() => auth.container.querySelector(".gate-privacy") !== null)
})

test("Pending delivery backs off only while visible, preserves manual checks and stops on confirmation", async (context) => {
    let hidden = true,
        calls = 0,
        handle = 0
    const timers = new Map<number, { run: () => void; delay: number }>()
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden })
    context.after(() => {
        Reflect.deleteProperty(document, "hidden")
    })
    context.mock.method(window, "setTimeout", (run: () => void, delay: number) => {
        timers.set(++handle, { run, delay })
        return handle
    })
    context.mock.method(window, "clearTimeout", (id: number) => timers.delete(id))
    context.mock.method(globalThis, "fetch", async (_: unknown, init: RequestInit) => {
        assert.equal(JSON.parse(String(init.body)).operation, "inspect")
        calls++
        return Response.json({
            ...activeView(),
            status: "redeemed",
            ...(calls === 3 ? { deliveryOutcome: "succeeded" } : {}),
        })
    })
    let ui!: ReturnType<typeof render>
    await act(async () => {
        ui = render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test" }))
    })
    assert.equal(timers.size, 0)
    assert.equal(ui.queryByText("You are in"), null)
    const visibility = (value: boolean) => {
        hidden = value
        document.dispatchEvent(new window.Event("visibilitychange"))
    }
    visibility(false)
    assert.equal(timers.get(handle)?.delay, 2000)
    await act(async () => {
        timers.get(handle)!.run()
    })
    assert.equal(timers.get(handle)?.delay, 2000)
    visibility(true)
    assert.equal(timers.size, 0)
    visibility(false)
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Check again" }))
    })
    assert.ok(ui.getByRole("heading", { name: "You are in" }))
    assert.equal(timers.size, 0)
    assert.equal(calls, 3)
})

test("The page asks for the role every two seconds for twenty seconds, and then ever less", async (context) => {
    const delays: number[] = []
    let next = () => {}
    Object.defineProperty(document, "hidden", { configurable: true, value: false })
    context.after(() => {
        Reflect.deleteProperty(document, "hidden")
    })
    context.mock.method(window, "setTimeout", (run: () => void, delay: number) => {
        delays.push(delay)
        next = run
        return delays.length
    })
    context.mock.method(window, "clearTimeout", () => {})
    context.mock.method(globalThis, "fetch", async () => Response.json({ ...activeView(), status: "solved" }))
    await act(async () => {
        render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test" }))
    })
    for (let asked = 0; asked < 14; asked++) {
        const run = next
        await act(async () => run())
    }
    assert.deepEqual(delays, [...Array.from({ length: 10 }, () => 2000), 4000, 8000, 16000, 30000, 30000])
})

test("A staff review is available before starting and a timed out role grant points to the server status", async (context) => {
    context.mock.method(Date, "now", () => 100000)
    const received: string[] = []
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard")
    Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
            writeText: async (value: string) => {
                received.push(value)
            },
        },
    })
    context.after(() => {
        if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard)
        else Reflect.deleteProperty(navigator, "clipboard")
    })
    let checked = false
    context.mock.method(globalThis, "fetch", async (_: unknown, init: RequestInit) => {
        assert.equal(JSON.parse(String(init.body)).operation, "inspect")
        return Response.json({
            ...activeView(),
            prefix: "$$",
            status: checked ? "expired" : "issued",
            deliveryExpired: checked,
        })
    })
    let ui!: ReturnType<typeof render>
    await act(async () => {
        ui = render(createElement(VerificationChallenge, { token: "a".repeat(32), userName: "Test" }))
    })
    const details = ui.container.querySelector("details")!
    assert.ok(
        details.compareDocumentPosition(ui.getByRole("button", { name: "Start" })) &
            window.Node.DOCUMENT_POSITION_FOLLOWING,
    )
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Copy review command" }))
    })
    assert.deepEqual(received, ["$$verify review spark1"])
    checked = true
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Check again" }))
    })
    assert.match(ui.getByRole("alert").textContent!, /Send \$\$verify in the server/)
    assert.equal(ui.queryByRole("button", { name: "Copy review command" }), null)
})
