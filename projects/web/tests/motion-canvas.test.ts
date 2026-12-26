import assert from "node:assert/strict"
import { afterEach, test, type TestContext } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import {
    encodeMotionFrames,
    isSparkPath,
    MOTION_CAPTCHA_LOOP,
    SPARK_KEY_SPEED,
    SPARK_MAX_SPEED,
    type MotionPoint,
    type SparkSample,
} from "@neonflux/contracts/motion-captcha"
import type { VerificationRide, VerificationView } from "@neonflux/backend/verification-contracts"
import { MotionCanvas, type SendRide } from "../src/motion-canvas.tsx"

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost:3000" })
for (const [name, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
}))
    Object.defineProperty(globalThis, name, { value, configurable: true })
const { render, cleanup, act } = await import("@testing-library/react")
afterEach(() => cleanup())

/** Frames with one dot each, which name themselves by its place: Frame 5 has its dot at 5, 0 */
const strip = (from: number, count: number, y = 0): MotionPoint[][] =>
    Array.from({ length: count }, (_, index) => [{ x: from + index, y, color: 0 }])
const LOOP = encodeMotionFrames(strip(0, MOTION_CAPTCHA_LOOP))
const view = (status: VerificationView["status"], attemptsRemaining = 1): VerificationView => ({
    challengeId: "spark1",
    serverId: "2",
    panelName: "rules",
    status,
    linkExpiresAt: 700000,
    expiresAt: 190000,
    attemptsRemaining,
})

// Frames run only when the test calls them, with explicit timestamps. The field is 320 pixels wide at 0, 0
function stage(context: TestContext, { ratio = 1, reducedMotion = false, finger = false } = {}) {
    const callbacks = new Map<number, FrameRequestCallback>(),
        draws: Array<[string, number, number, number, number]> = [],
        circles: Array<[x: number, y: number, radius: number, alpha: number]> = []
    let handles = 0
    const media = new Map<string, Set<() => void>>(),
        listeners = (query: string) => media.get(query) ?? media.set(query, new Set()).get(query)!
    const stubs: Record<string, unknown> = {
        requestAnimationFrame: (callback: FrameRequestCallback) => {
            callbacks.set(++handles, callback)
            return handles
        },
        cancelAnimationFrame: (handle: number) => callbacks.delete(handle),
        devicePixelRatio: ratio,
        matchMedia: (query: string) => ({
            matches: query.includes("reduced-motion") ? reducedMotion : query.includes("coarse") ? finger : true,
            addEventListener: (_: string, listener: () => void) => listeners(query).add(listener),
            removeEventListener: (_: string, listener: () => void) => listeners(query).delete(listener),
        }),
    }
    const original = Object.getOwnPropertyDescriptor(window, "devicePixelRatio")
    for (const [name, value] of Object.entries(stubs))
        Object.defineProperty(window, name, { value, configurable: true, writable: true })
    context.after(() => {
        for (const name of Object.keys(stubs)) Reflect.deleteProperty(window, name)
        if (original) Object.defineProperty(window, "devicePixelRatio", original)
    })
    const surface = {
        fillStyle: "" as unknown,
        strokeStyle: "" as unknown,
        globalAlpha: 1,
        lineWidth: 1,
        lineCap: "",
        fillRect: (x: number, y: number, width: number, height: number) =>
            draws.push([String(surface.fillStyle), x, y, width, height]),
        arc: (x: number, y: number, radius: number) => circles.push([x, y, radius, surface.globalAlpha]),
        beginPath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        stroke: () => {},
        fill: () => {},
        createRadialGradient: () => ({ addColorStop: () => {} }),
    }
    const getContext = context.mock.method(window.HTMLCanvasElement.prototype, "getContext", (): unknown => surface)
    context.mock.method(window.HTMLCanvasElement.prototype, "getBoundingClientRect", () => ({
        left: 0,
        top: 0,
        width: 320,
        height: 320,
    }))
    Object.defineProperty(window.HTMLCanvasElement.prototype, "clientWidth", { value: 320, configurable: true })
    context.after(() => Reflect.deleteProperty(window.HTMLCanvasElement.prototype, "clientWidth"))
    let time = 0
    const frame = async (at: number) => {
        time = at
        const due = [...callbacks.values()]
        callbacks.clear()
        await act(async () => {
            for (const callback of due) callback(at)
        })
    }
    return {
        getContext,
        draws,
        circles,
        frame,
        /** Plays on at sixty pictures a second */
        run: async (ms: number) => {
            for (const until = time + ms; time < until;) await frame(Math.min(until, time + 1000 / 60))
        },
        /** The picture shown last, by the dot that names it */
        shown: () => {
            const dot = draws.findLast(([color]) => color === "#86e2f1")!
            return Math.round((dot[1] + 2) / 1.25)
        },
        pending: () => callbacks.size,
        watched: () =>
            [...media].filter(([query, set]) => query.includes("resolution") && set.size).map(([key]) => key),
        scaled: (next: number, by: "zoom" | "resize") => {
            const watching = [...listeners(`(resolution: ${window.devicePixelRatio}dppx)`)]
            Object.defineProperty(window, "devicePixelRatio", { value: next, configurable: true, writable: true })
            // Some browsers report the change only as a resize of the window
            if (by === "zoom") for (const listener of watching) listener()
            else window.dispatchEvent(new window.Event("resize"))
        },
    }
}
/** A backend that hands out a ride and answers when the test says so */
function rides(options: { late?: boolean } = {}) {
    const asked: Array<{ from?: number; ride?: number; frames?: number; path?: SparkSample[] }> = [],
        waiting: Array<(answer: VerificationRide | Error) => void> = [],
        ended: VerificationView[] = []
    let errors = 0,
        light = 0.25,
        next: ((body: (typeof asked)[number]) => VerificationRide | Error | undefined) | undefined
    const answer = (body: (typeof asked)[number]): VerificationRide | Error => {
        const own = next?.(body)
        if (own) return own
        if (body.from !== undefined) return { ride: 7, light, motion: encodeMotionFrames(strip(0, 46, 100)) }
        light += 0.03
        const until = Math.ceil(((body.path!.at(-1)!.t + 1500) / 1000) * 30) + 1
        return { light, motion: encodeMotionFrames(strip(body.frames! % 200, until - body.frames!, 100)) }
    }
    const send: SendRide = (body) => {
        asked.push(structuredClone(body))
        return new Promise((resolve, reject) => {
            const settle = (value: VerificationRide | Error) =>
                value instanceof Error ? reject(value) : resolve(value)
            if (options.late) waiting.push(settle)
            else settle(answer(body))
        })
    }
    return {
        asked,
        ended,
        errors: () => errors,
        reply: (value?: VerificationRide | Error) =>
            act(async () => waiting.shift()!(value ?? answer(asked[asked.length - 1 - waiting.length]!))),
        answers: (make: typeof next) => (next = make),
        props: {
            motion: LOOP,
            send,
            onEnd: (result: VerificationView) => ended.push(result),
            onError: () => errors++,
        },
        /** All samples of the ride so far */
        path: () => asked.flatMap(({ path }) => path ?? []),
    }
}
const press = (
    element: Element,
    type: string,
    x: number,
    y: number,
    pointerType = "mouse",
    { button = 0, pointerId = 1, isPrimary = true } = {},
) =>
    act(async () => {
        const event = new window.MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button })
        Object.assign(event, { pointerId, pointerType, isPrimary })
        element.dispatchEvent(event)
    })
const arrow = (element: Element, key: string, type = "keydown") =>
    act(
        async () =>
            void element.dispatchEvent(new window.KeyboardEvent(type, { key, bubbles: true, cancelable: true })),
    )
const fastest = (path: SparkSample[]) =>
    Math.max(
        ...path.slice(1).map((p, i) => (Math.hypot(p.x - path[i]!.x, p.y - path[i]!.y) * 1000) / (p.t - path[i]!.t)),
    )

test("The field waits in a loop, pauses, goes on and leaves nothing running behind", async (context) => {
    const at = stage(context),
        play = rides()
    const ui = render(createElement(MotionCanvas, play.props))
    assert.ok(at.draws.length > 1, "The first picture is there at once")
    await at.frame(1000)
    await at.frame(2010)
    assert.equal(at.shown(), 30)
    await at.frame(5010)
    assert.equal(at.shown(), 0)
    ui.rerender(createElement(MotionCanvas, { ...play.props, paused: true }))
    assert.equal(at.pending(), 0)
    ui.rerender(createElement(MotionCanvas, play.props))
    assert.equal(at.pending(), 1)
    assert.equal(play.asked.length, 0)
    ui.unmount()
    assert.equal(at.pending(), 0)
    assert.deepEqual(at.watched(), [])
})
test("Dots are whole device pixels at every zoom, reported by the browser or by a resize", async (context) => {
    const at = stage(context)
    const ui = render(
        createElement(MotionCanvas, {
            ...rides().props,
            motion: encodeMotionFrames([
                [
                    { x: 0, y: 0, color: 0 },
                    { x: 255.75, y: 255.75, color: 1 },
                    { x: 100.25, y: 37.5, color: 2 },
                    { x: 101, y: 200, color: 3 },
                ],
            ]),
        }),
    )
    const canvas = ui.getByRole("application") as HTMLCanvasElement,
        dots = () => at.draws.splice(0).slice(-5)
    assert.deepEqual(dots(), [
        ["#0e121d", 0, 0, 320, 320],
        ["#86e2f1", -2, -2, 4, 4],
        ["#c4ccff", 318, 318, 4, 4],
        ["#92e8be", 123, 45, 4, 4],
        ["#e8c4ff", 124, 248, 4, 4],
    ])
    for (const [ratio, by, size, dot] of [
        [2, "zoom", 640, 7],
        [1.5, "resize", 480, 5],
        [5, "zoom", 1600, 7],
    ] as const) {
        await act(async () => at.scaled(ratio, by))
        assert.equal(canvas.width, size)
        const drawn = dots()
        assert.deepEqual(drawn[0], ["#0e121d", 0, 0, size, size])
        assert.ok(drawn.slice(1).every(([, x, y, w, h]) => w === dot && h === dot && Number.isInteger(x + y)))
        assert.deepEqual(at.watched(), [`(resolution: ${ratio}dppx)`])
    }
})
test("The first arrow key sets the whirl off, and the ride goes on from the loop without a jump", async (context) => {
    const at = stage(context),
        play = rides({ late: true })
    const ui = render(createElement(MotionCanvas, play.props)),
        field = ui.getByRole("application")
    await at.run(500)
    assert.equal(play.asked.length, 0)
    await arrow(field, "ArrowRight")
    assert.equal(play.asked.length, 1)
    const from = play.asked[0]!.from!
    assert.equal(from, at.shown() + 10)
    // The loop runs up to the frame it named and waits there for the answer
    await at.run(1000)
    assert.equal(at.shown(), from)
    await play.reply()
    await at.run(1000)
    assert.ok(at.draws.findLast(([color]) => color === "#86e2f1")![2] > 100, "Riding")
    const path = play.path()
    assert.ok(isSparkPath(path))
    assert.deepEqual(
        path.map(({ t }) => t),
        path.map((_, index) => index * 50),
    )
    assert.ok(path.at(-1)!.x > path[0]!.x, JSON.stringify(path))
    assert.ok(fastest(path) <= SPARK_KEY_SPEED + 1)
})
test("Checks go out one at a time for at least 400 ms each, and the ride stands still without a picture", async (context) => {
    const at = stage(context),
        play = rides({ late: true })
    const ui = render(createElement(MotionCanvas, play.props))
    await at.run(100)
    await arrow(ui.getByRole("application"), "ArrowUp")
    await play.reply()
    await at.run(5000)
    // Only one check waits for its answer, however long that takes
    assert.equal(play.asked.length, 2)
    assert.equal(play.asked[1]!.ride, 7)
    assert.equal(play.asked[1]!.frames, 46)
    assert.equal(play.asked[1]!.path!.at(-1)!.t, 400)
    await play.reply()
    await at.run(20)
    // The first pieces reach 1.5 seconds, so the clock stood still there
    assert.equal(play.asked.length, 3)
    assert.equal(play.asked[2]!.path![0]!.t, 450)
    assert.ok(play.asked[2]!.path!.at(-1)!.t <= 1500)
    for (let turn = 0; turn < 6; turn++) {
        await play.reply()
        await at.run(450)
    }
    const ends = play.asked.slice(1).map(({ path }) => path!.at(-1)!.t)
    assert.ok(ends.slice(1).every((end, index) => end - ends[index]! >= 400))
    assert.ok(isSparkPath(play.path().slice(0, 40)))
})
test("A mouse takes the spark with one click and moves it without holding, no faster than a spark goes", async (context) => {
    const at = stage(context),
        play = rides()
    const ui = render(createElement(MotionCanvas, play.props)),
        field = ui.getByRole("application")
    await at.run(100)
    await press(field, "pointerdown", 160, 160, "mouse", { button: 2 })
    assert.equal(play.asked.length, 0, "Another button does nothing")
    await press(field, "pointerdown", 160, 160)
    await press(field, "pointerup", 160, 160)
    assert.equal(play.asked.length, 1)
    await at.run(600)
    await press(field, "pointermove", 310, 20)
    await at.run(1500)
    const path = play.path()
    assert.ok(Math.hypot(path.at(-1)!.x - 248, path.at(-1)!.y - 16) < 1, JSON.stringify(path.at(-1)))
    assert.ok(fastest(path) <= SPARK_MAX_SPEED)
    // Off the field it stops at its edge
    await press(document.body, "pointermove", 900, -400)
    await at.run(1200)
    assert.deepEqual([play.path().at(-1)!.x, play.path().at(-1)!.y], [255, 0])
})
test("A finger never lies on the spark: On it, it first pulls out the leash, and elsewhere it moves the spark from there", async (context) => {
    const at = stage(context, { finger: true }),
        play = rides()
    const ui = render(createElement(MotionCanvas, play.props)),
        field = ui.getByRole("application")
    await at.run(100)
    await press(field, "pointerdown", 160, 160, "touch")
    await press(field, "pointermove", 160, 200, "touch")
    await at.run(200)
    assert.equal(play.asked.length, 0, "Still under the finger")
    await press(field, "pointermove", 160, 222, "touch")
    assert.equal(play.asked.length, 1)
    await at.run(500)
    await press(field, "pointermove", 200, 242, "touch")
    await at.run(800)
    const [spark] = play.path().slice(-1)
    // The finger is at 200, 242 and the spark stays the leash of 62 pixels above it
    assert.ok(Math.abs(spark!.x * 1.25 - 200) < 1 && Math.abs(spark!.y * 1.25 - 180) < 1, JSON.stringify(spark))
    // A second finger is ignored, and lifting the first leaves the spark where it is
    await press(field, "pointerdown", 20, 20, "touch", { pointerId: 2, isPrimary: false })
    await press(field, "pointerup", 200, 242, "touch")
    await press(field, "pointermove", 10, 10, "touch")
    await at.run(500)
    assert.deepEqual([play.path().at(-1)!.x, play.path().at(-1)!.y], [spark!.x, spark!.y])
    // Set down far from the spark, it moves on from there
    await press(field, "pointerdown", 40, 40, "touch")
    await press(field, "pointermove", 65, 40, "touch")
    await at.run(800)
    assert.ok(Math.abs(play.path().at(-1)!.x - spark!.x - 20) < 0.5)
})
test("A lost try shows where the whirl was and then waits again, and only its end is reported", async (context) => {
    const at = stage(context),
        play = rides()
    const ui = render(createElement(MotionCanvas, play.props)),
        field = ui.getByRole("application")
    await at.run(100)
    await arrow(field, "ArrowLeft")
    play.answers(({ path }) => (path ? { light: 0, whirl: { x: 200, y: 60 }, view: view("started") } : undefined))
    // While riding, the whirl's edge is not drawn
    await at.run(600)
    await at.run(700)
    const edge = () => at.circles.splice(0).filter(([, , radius]) => radius === 34 * 1.25)
    const drawn = edge()
    assert.deepEqual(
        [...new Set(drawn.filter(([x]) => x !== 160).map(([x, y]) => `${x} ${y}`))],
        ["250 75"],
        "Only its last place, once the try is over",
    )
    assert.equal(play.ended.length, 0)
    await at.run(1800)
    assert.deepEqual(play.ended, [view("started")])
    edge()
    await at.run(100)
    assert.ok(
        edge().every(([x, y]) => x === 160 && y === 160),
        "Back in the middle",
    )
    const before = play.asked.length
    // The key that is still held from the lost try does not begin the next one
    await act(
        async () =>
            void field.dispatchEvent(
                new window.KeyboardEvent("keydown", { key: "ArrowLeft", repeat: true, bubbles: true }),
            ),
    )
    assert.equal(play.asked.length, before)
    await arrow(field, "ArrowLeft", "keyup")
    await arrow(field, "ArrowLeft")
    assert.equal(play.asked.length, before + 1)
    assert.ok("from" in play.asked.at(-1)!)
})
test("A won ride lets the spark bloom, reports its end once and stops drawing", async (context) => {
    const at = stage(context),
        play = rides()
    const ui = render(createElement(MotionCanvas, play.props))
    await at.run(100)
    await arrow(ui.getByRole("application"), "ArrowLeft")
    play.answers(({ path }) => (path ? { light: 1, whirl: { x: 9, y: 9 }, view: view("solved") } : undefined))
    await at.run(3000)
    assert.deepEqual(play.ended, [view("solved")])
    assert.equal(at.pending(), 0)
})
test("A lost answer is asked for again with the same samples, and a dead connection gives the try back to the page", async (context) => {
    context.mock.method(window, "setTimeout", (callback: () => void) => {
        queueMicrotask(callback)
        return 0
    })
    const at = stage(context),
        play = rides()
    const ui = render(createElement(MotionCanvas, play.props))
    await at.run(100)
    await arrow(ui.getByRole("application"), "ArrowDown")
    let failures = 1
    play.answers(({ path }) => (path && failures-- > 0 ? new Error("Synthetic connection failure") : undefined))
    await at.run(900)
    const [first, second] = play.asked.slice(1)
    assert.deepEqual(first, second)
    assert.equal(play.errors(), 0)
    play.answers(() => new Error("Synthetic connection failure"))
    const before = play.asked.length
    await at.run(1000)
    assert.equal(play.errors(), 1)
    assert.equal(play.asked.length, before + 5)
    assert.ok(at.pending(), "The field waits again")
    // A refusal is final, so it is not repeated
    play.answers(() => Object.assign(new Error("Synthetic refusal"), { final: true }))
    await arrow(ui.getByRole("application"), "ArrowDown")
    await at.run(100)
    assert.equal(play.errors(), 2)
    assert.equal(play.asked.length, before + 6)
})
test("Reduced motion keeps the moving dots and says so, by system or by setting", (context) => {
    stage(context, { reducedMotion: true })
    const ui = render(createElement(MotionCanvas, rides().props))
    assert.ok(ui.getByText(/needs moving dots, also with less motion/))
    ui.unmount()
    Object.defineProperty(window, "matchMedia", { value: undefined, configurable: true, writable: true })
    document.documentElement.setAttribute("data-still", "")
    document.documentElement.dataset.motion = "off"
    try {
        assert.ok(
            render(createElement(MotionCanvas, rides().props)).getByText(/needs moving dots, also with animations off/),
        )
    } finally {
        document.documentElement.removeAttribute("data-still")
        delete document.documentElement.dataset.motion
    }
})
test("A field that cannot be read or drawn asks to reload and points to the staff", (context) => {
    const at = stage(context)
    for (const motion of ["", "%%%", Buffer.from([1, 0, 0]).toString("base64"), Buffer.from([2]).toString("base64")]) {
        const ui = render(createElement(MotionCanvas, { ...rides().props, motion }))
        assert.match(ui.getByRole("alert").textContent ?? "", /could not be shown.*Reload.*help from staff/, motion)
        assert.ok(ui.queryByRole("application") === null)
        ui.unmount()
    }
    assert.equal(at.pending(), 0)
    at.getContext.mock.mockImplementation(() => null)
    const ui = render(createElement(MotionCanvas, rides().props))
    assert.ok(ui.getByRole("alert"))
    assert.equal(at.pending(), 0)
})
test("The field has as many pixels as its place on the screen, whatever that is", async (context) => {
    const at = stage(context, { ratio: 3 })
    Object.defineProperty(window.HTMLCanvasElement.prototype, "clientWidth", { value: 344, configurable: true })
    const ui = render(createElement(MotionCanvas, rides().props)),
        canvas = ui.getByRole("application") as HTMLCanvasElement
    assert.equal(canvas.width, 1032)
    // Turning a phone changes the place
    Object.defineProperty(window.HTMLCanvasElement.prototype, "clientWidth", { value: 300, configurable: true })
    await act(async () => at.scaled(3, "resize"))
    assert.equal(canvas.width, 900)
})
test("A draining ring is broken into pieces, so its color is not the only sign", async (context) => {
    const at = stage(context),
        play = rides()
    const ui = render(createElement(MotionCanvas, play.props))
    await at.run(100)
    await arrow(ui.getByRole("application"), "ArrowLeft")
    let light = 0.9
    const pieces = async () => {
        at.circles.length = 0
        await at.run(16)
        return at.circles.filter(([, , radius]) => Math.abs(radius - 9.1 * 1.25) < 0.01).length
    }
    play.answers(({ path, frames }) =>
        path ? { light: (light -= 0.05), motion: encodeMotionFrames(strip(frames! % 200, 12, 100)) } : undefined,
    )
    assert.equal(await pieces(), 2, "The way around and the light on it")
    await at.run(1600)
    assert.ok((await pieces()) > 5)
    light = 0.5
    play.answers(({ path, frames }) =>
        path ? { light: (light += 0.03), motion: encodeMotionFrames(strip(frames! % 200, 12, 100)) } : undefined,
    )
    await at.run(900)
    assert.equal(await pieces(), 2)
})
