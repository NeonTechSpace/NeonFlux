import assert from "node:assert/strict"
import { afterEach, test, type TestContext } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import { SPARK_SIZE } from "@neonflux/contracts/motion-captcha"
import { MotionCanvas } from "../src/motion-canvas.tsx"

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost:3000" })
for (const [name, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
}))
    Object.defineProperty(globalThis, name, { value, configurable: true })
const { render, cleanup, fireEvent } = await import("@testing-library/react")
afterEach(() => cleanup())

function payload(frames: number[][][], { version = 1, fps = 10, grid = 128 } = {}) {
    const bytes = [version, frames.length, fps, grid - 1]
    for (const points of frames) {
        bytes.push(points.length & 255, points.length >> 8)
        for (const point of points) bytes.push(...point)
    }
    return Buffer.from(bytes).toString("base64")
}
// Frames run only when the test calls them, with explicit timestamps
function animation(
    context: TestContext,
    { ratio = 1, reducedMotion = false }: { ratio?: number; reducedMotion?: boolean } = {},
) {
    const callbacks = new Map<number, FrameRequestCallback>(),
        cancelled: number[] = [],
        draws: Array<[string, number, number, number, number]> = []
    let handles = 0
    const stubs: Record<string, unknown> = {
        requestAnimationFrame: (callback: FrameRequestCallback) => {
            callbacks.set(++handles, callback)
            return handles
        },
        cancelAnimationFrame: (handle: number) => {
            cancelled.push(handle)
            callbacks.delete(handle)
        },
        devicePixelRatio: ratio,
    }
    const media = new Map<string, Set<() => void>>(),
        listeners = (query: string) => media.get(query) ?? media.set(query, new Set()).get(query)!
    stubs.matchMedia = (query: string) => ({
        matches: query === "(prefers-reduced-motion: reduce)" ? reducedMotion : true,
        addEventListener: (_: string, listener: () => void) => listeners(query).add(listener),
        removeEventListener: (_: string, listener: () => void) => listeners(query).delete(listener),
    })
    const original = Object.getOwnPropertyDescriptor(window, "devicePixelRatio")
    for (const [name, value] of Object.entries(stubs))
        Object.defineProperty(window, name, { value, configurable: true, writable: true })
    context.after(() => {
        for (const name of Object.keys(stubs)) Reflect.deleteProperty(window, name)
        if (original) Object.defineProperty(window, "devicePixelRatio", original)
    })
    const surface = {
        fillStyle: "",
        fillRect: (x: number, y: number, width: number, height: number) => {
            draws.push([surface.fillStyle, x, y, width, height])
        },
    }
    const getContext = context.mock.method(
        window.HTMLCanvasElement.prototype,
        "getContext",
        (): typeof surface | null => surface,
    )
    const zoom = (next: number) => {
        const watching = [...listeners(`(resolution: ${window.devicePixelRatio}dppx)`)]
        Object.defineProperty(window, "devicePixelRatio", { value: next, configurable: true, writable: true })
        for (const listener of watching) listener()
    }
    // Some browsers report a devicePixelRatio change only through a window resize
    const resize = (next: number) => {
        Object.defineProperty(window, "devicePixelRatio", { value: next, configurable: true, writable: true })
        window.dispatchEvent(new window.Event("resize"))
    }
    return {
        getContext,
        draws,
        cancelled,
        zoom,
        resize,
        watched: () => [...media].filter(([, set]) => set.size).map(([query]) => query),
        pending: () => callbacks.size,
        frame: (time: number) => {
            const due = [...callbacks.values()]
            callbacks.clear()
            for (const callback of due) callback(time)
        },
    }
}

test("Motion canvas paints frame 0 immediately, draws only when the frame index changes, keeps canvas drawn on pause, and stops on unmount", (context) => {
    const motion = animation(context, { ratio: 2 })
    const frames = payload([
        [
            [10, 20, 0],
            [11, 21, 0],
            [100, 50, 3],
        ],
        [[0, 0, 1]],
        [[127, 127, 2]],
    ])
    const ui = render(
        createElement(MotionCanvas, {
            onComplete: () => {},
            frames,
        }),
    )
    const canvas = ui.getByRole("application") as HTMLCanvasElement
    assert.equal(canvas.tagName, "CANVAS")
    assert.match(canvas.getAttribute("aria-label") ?? "", /visible only in motion.*staff assistance/)
    assert.equal(canvas.width, 640)
    assert.equal(canvas.height, 640)
    assert.ok(ui.queryByText(/prefers reduced motion/) === null)
    // Frame 0 renders immediately on mount without a blank first-frame flash
    assert.deepEqual(motion.draws.splice(0), [
        ["#0e121d", 0, 0, 640, 640],
        ["#57adbb", 46, 96, 12, 12],
        ["#57adbb", 51, 101, 12, 12],
        ["#aa92c3", 496, 246, 12, 12],
    ])
    motion.frame(1000)
    assert.deepEqual(motion.draws, [])
    motion.frame(1016)
    assert.deepEqual(motion.draws, [])
    motion.frame(1099)
    assert.deepEqual(motion.draws, [])
    motion.frame(1100)
    assert.deepEqual(motion.draws.splice(0), [
        ["#0e121d", 0, 0, 640, 640],
        ["#8890cf", -4, -4, 12, 12],
    ])
    motion.frame(1250)
    assert.deepEqual(motion.draws.splice(0), [
        ["#0e121d", 0, 0, 640, 640],
        ["#72bd9e", 631, 631, 12, 12],
    ])
    motion.frame(1300)
    assert.equal(motion.draws.splice(0).length, 4)
    assert.equal(motion.pending(), 1)
    // Pausing cancels playback without wiping the canvas blank
    ui.rerender(createElement(MotionCanvas, { onComplete: () => {}, frames, paused: true }))
    assert.equal(motion.pending(), 0)
    assert.equal(motion.cancelled.length, 1)
    assert.deepEqual(motion.draws, [])
    ui.rerender(createElement(MotionCanvas, { onComplete: () => {}, frames, paused: false }))
    assert.equal(motion.pending(), 1)
    ui.unmount()
    assert.equal(motion.pending(), 0)
    assert.equal(motion.cancelled.length, 2)
})

const rectangles = {
    1: [
        ["#0e121d", 0, 0, 320, 320],
        ["#57adbb", -1, -1, 3, 3],
        ["#8890cf", 318, 318, 3, 3],
        ["#72bd9e", 124, 45, 3, 3],
        ["#aa92c3", 125, 249, 3, 3],
        ["#57adbb", 125, 45, 3, 3],
    ],
    2: [
        ["#0e121d", 0, 0, 640, 640],
        ["#57adbb", -2, -2, 6, 6],
        ["#8890cf", 636, 636, 6, 6],
        ["#72bd9e", 248, 91, 6, 6],
        ["#aa92c3", 251, 498, 6, 6],
        ["#57adbb", 251, 91, 6, 6],
    ],
}
for (const ratio of [1, 2] as const)
    test(`Motion canvas paints whole device-pixel squares in payload order at devicePixelRatio ${ratio}`, (context) => {
        const motion = animation(context, { ratio })
        render(
            createElement(MotionCanvas, {
                onComplete: () => {},
                frames: payload(
                    [
                        [
                            [0, 0, 0],
                            [255, 255, 1],
                            [100, 37, 2],
                            [101, 200, 3],
                            [101, 37, 0],
                        ],
                    ],
                    { grid: 256 },
                ),
            }),
        )
        assert.deepEqual(motion.draws.splice(0), rectangles[ratio])
        motion.frame(0)
        motion.frame(16)
        assert.deepEqual(motion.draws, [])
    })

test("Motion canvas follows devicePixelRatio changes during playback and repaints the current frame", (context) => {
    const motion = animation(context)
    const ui = render(
        createElement(MotionCanvas, {
            onComplete: () => {},
            frames: payload([[[0, 0, 0]], [[100, 37, 2]]], { grid: 256 }),
        }),
    )
    const canvas = ui.getByRole("application") as HTMLCanvasElement
    assert.deepEqual(motion.watched(), ["(resolution: 1dppx)"])
    motion.frame(0)
    motion.frame(100)
    assert.deepEqual(motion.draws.splice(0).slice(-2), [
        ["#0e121d", 0, 0, 320, 320],
        ["#72bd9e", 124, 45, 3, 3],
    ])
    motion.zoom(2)
    assert.equal(canvas.width, 640)
    assert.equal(canvas.height, 640)
    assert.deepEqual(motion.draws.splice(0), [
        ["#0e121d", 0, 0, 640, 640],
        ["#72bd9e", 248, 91, 6, 6],
    ])
    assert.deepEqual(motion.watched(), ["(resolution: 2dppx)"])
    motion.frame(150)
    assert.deepEqual(motion.draws, [])
    motion.zoom(1.5)
    assert.equal(canvas.width, 480)
    assert.deepEqual(motion.draws.splice(0), [
        ["#0e121d", 0, 0, 480, 480],
        ["#72bd9e", 186, 68, 4, 4],
    ])
    ui.unmount()
    assert.deepEqual(motion.watched(), [])
    assert.equal(motion.pending(), 0)
    // Completing the challenge leaves the last rendered frame visible instead of wiping blank
    assert.notEqual(motion.draws.at(-1)?.[0], "#0e121d")
})

test("Motion canvas follows a devicePixelRatio change reported only as a window resize", (context) => {
    const motion = animation(context)
    const ui = render(
        createElement(MotionCanvas, { onComplete: () => {}, frames: payload([[[100, 37, 2]]], { grid: 256 }) }),
    )
    const canvas = ui.getByRole("application") as HTMLCanvasElement
    motion.frame(0)
    motion.frame(16)
    motion.draws.splice(0)
    motion.resize(1.5)
    assert.equal(canvas.width, 480)
    assert.deepEqual(motion.draws.splice(0), [
        ["#0e121d", 0, 0, 480, 480],
        ["#72bd9e", 186, 68, 4, 4],
    ])
    assert.deepEqual(motion.watched(), ["(resolution: 1.5dppx)"])
    ui.unmount()
    motion.resize(2)
    assert.deepEqual(motion.draws, [])
})

test("Motion canvas paints a new payload's first frame immediately and keeps running for an identical one", (context) => {
    const motion = animation(context)
    const ui = render(
        createElement(MotionCanvas, { onComplete: () => {}, frames: payload([[[1, 1, 0]], [[2, 2, 1]]]) }),
    )
    motion.frame(0)
    motion.frame(100)
    ui.rerender(createElement(MotionCanvas, { onComplete: () => {}, frames: payload([[[1, 1, 0]], [[2, 2, 1]]]) }))
    assert.deepEqual(motion.cancelled, [])
    motion.draws.splice(0)
    ui.rerender(createElement(MotionCanvas, { onComplete: () => {}, frames: payload([[[64, 64, 3]]], { grid: 256 }) }))
    assert.equal(motion.cancelled.length, 1)
    assert.equal(motion.pending(), 1)
    assert.deepEqual(motion.draws.splice(0), [
        ["#0e121d", 0, 0, 320, 320],
        ["#aa92c3", 79, 79, 3, 3],
    ])
    motion.frame(5000)
    motion.frame(5016)
    assert.deepEqual(motion.draws, [])
})

test("Motion canvas keeps animating under reduced motion and points to staff assistance", (context) => {
    const motion = animation(context, { reducedMotion: true })
    const ui = render(createElement(MotionCanvas, { onComplete: () => {}, frames: payload([[[1, 1, 0]]]) }))
    assert.ok(ui.getByText(/prefers reduced motion.*request staff assistance/))
    assert.equal(motion.draws.length, 2)
    motion.frame(0)
    motion.frame(16)
    assert.equal(motion.draws.length, 2)
    assert.equal(motion.pending(), 1)
})

test("Motion canvas honors data-still and nf.motion preference", (context) => {
    animation(context, { reducedMotion: false })
    document.documentElement.setAttribute("data-still", "")
    document.documentElement.dataset.motion = "off"
    try {
        const ui = render(createElement(MotionCanvas, { onComplete: () => {}, frames: payload([[[1, 1, 0]]]) }))
        assert.ok(ui.getByText(/Animations are off.*request staff assistance/))
    } finally {
        document.documentElement.removeAttribute("data-still")
        delete document.documentElement.dataset.motion
    }
})

test("Motion canvas reports malformed payloads and missing canvas support instead of animating", (context) => {
    const motion = animation(context)
    const valid = Buffer.from(payload([[[1, 1, 0]]]), "base64")
    const malformed = [
        payload([[[1, 1, 0]]], { version: 2 }),
        payload([[[128, 1, 0]]]),
        payload([[[1, 200, 0]]], { grid: 200 }),
        payload([[[1, 1, 0]]], { fps: 0 }),
        payload([]),
        valid.subarray(0, valid.length - 1).toString("base64"),
        Buffer.from([...valid, 0]).toString("base64"),
        Buffer.from([1, 1, 10, 127, 2, 0, 1, 1, 0]).toString("base64"),
        payload([[[1, 1, 4]]]),
        "%%%",
        "",
    ]
    for (const frames of malformed) {
        const ui = render(createElement(MotionCanvas, { frames, onComplete: () => {} }))
        assert.match(ui.getByRole("alert").textContent ?? "", /could not be displayed.*staff assistance/, frames)
        assert.ok(ui.queryByRole("application") === null)
        ui.unmount()
    }
    assert.equal(motion.pending(), 0)
    motion.getContext.mock.mockImplementation(() => null)
    const ui = render(createElement(MotionCanvas, { onComplete: () => {}, frames: payload([[[1, 1, 0]]]) }))
    assert.ok(ui.getByRole("alert"))
    assert.ok(ui.queryByRole("application") === null)
    assert.equal(motion.pending(), 0)
    // Completing the challenge leaves the last rendered frame visible instead of wiping blank
    assert.notEqual(motion.draws.at(-1)?.[0], "#0e121d")
})

test("Arrow keys produce a bounded timed path from the start to the goal", (context) => {
    const motion = animation(context),
        paths: Array<Array<{ x: number; y: number; t: number }>> = []
    const ui = render(
        createElement(MotionCanvas, {
            frames: payload([[[100, 100, 0]], [[101, 100, 0]]], { grid: 256 }),
            onComplete: (path) => paths.push(path),
        }),
    )
    const canvas = ui.getByRole("application")
    fireEvent.keyDown(canvas, { key: "ArrowRight" })
    motion.frame(0)
    motion.frame(16)
    for (let time = 116; time <= 5516; time += 100) motion.frame(time)
    assert.equal(paths.length, 1)
    const path = paths[0]!
    assert.deepEqual(path[0], { x: 24, y: 128, t: 0 })
    assert.ok(path.length <= 256 && path[path.length - 1]!.x >= 223)
    assert.ok(path[path.length - 1]!.t >= 4000)
    assert.ok(
        path
            .slice(1)
            .every(
                (point, i) =>
                    Math.hypot(point.x - path[i]!.x, point.y - path[i]!.y) <=
                    (40 * (point.t - path[i]!.t)) / 1000 + 0.02,
            ),
    )
    assert.equal(motion.pending(), 0)
    // Completing the challenge leaves the last rendered frame visible instead of wiping blank
    assert.notEqual(motion.draws.at(-1)?.[0], "#0e121d")
})

test("Reaching the goal just after a sample includes the final position with an increasing timestamp", (context) => {
    const motion = animation(context),
        paths: Array<Array<{ x: number; y: number; t: number }>> = []
    const ui = render(
        createElement(MotionCanvas, {
            frames: payload([[[100, 100, 0]]], { grid: 256 }),
            onComplete: (path) => paths.push(path),
        }),
    )
    const canvas = ui.getByRole("application")
    fireEvent.keyDown(canvas, { key: "ArrowRight" })
    motion.frame(0)
    motion.frame(16)
    fireEvent.keyUp(canvas, { key: "ArrowRight" })
    motion.frame(41.15)
    fireEvent.keyDown(canvas, { key: "ArrowRight" })
    for (let i = 1; i <= 49; i++) motion.frame(41.15 + i * 100)
    motion.frame(5016.25)
    assert.equal(paths.length, 1)
    assert.deepEqual(paths[0]!.at(-1), { x: 223, y: 128, t: 5001 })
    assert.deepEqual(paths[0]!.at(-2), { x: 222.99, y: 128, t: 5000 })
})

test("Diagonal arrow input keeps the same movement speed and focus loss stops it", (context) => {
    const motion = animation(context)
    const ui = render(
        createElement(MotionCanvas, {
            frames: payload([[[100, 100, 0]]], { grid: 256 }),
            onComplete: () => assert.fail("A short diagonal move cannot finish"),
        }),
    )
    const canvas = ui.getByRole("application"),
        spark = ui.container.querySelector(".spark") as HTMLElement
    fireEvent.keyDown(canvas, { key: "ArrowRight" })
    fireEvent.keyDown(canvas, { key: "ArrowDown" })
    motion.frame(0)
    motion.frame(16)
    motion.frame(116)
    const sparkCoords = (node: HTMLElement) => {
        const [tx = "0%", ty = "0%"] = node.style.translate.split(/\s+/)
        return [(parseFloat(tx) / 100) * SPARK_SIZE, (parseFloat(ty) / 100) * SPARK_SIZE] as const
    }
    const [x, y] = sparkCoords(spark)
    assert.ok(Math.abs(Math.hypot(x - 24, y - 128) - 4) < 0.001)
    fireEvent.blur(canvas)
    motion.frame(216)
    const [xAfter, yAfter] = sparkCoords(spark)
    assert.equal(xAfter, x)
    assert.equal(yAfter, y)
})

test("Pointer and touch drags start on the spark, are speed limited and stop on cancellation", (context) => {
    const motion = animation(context)
    const ui = render(
        createElement(MotionCanvas, {
            frames: payload([[[100, 100, 0]]], { grid: 256 }),
            onComplete: () => assert.fail("Cancelled drag must not reach the goal"),
        }),
    )
    const canvas = ui.getByRole("application") as HTMLCanvasElement
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 320, height: 320 }) as DOMRect
    let captures = 0
    canvas.setPointerCapture = () => {
        captures++
    }
    const pointer = (name: string, x: number, y: number, id = 1) => {
        const event = new window.MouseEvent(name, { bubbles: true, clientX: x * 1.25, clientY: y * 1.25 })
        Object.defineProperty(event, "pointerId", { value: id })
        fireEvent(canvas, event)
    }
    pointer("pointerdown", 200, 128)
    assert.equal(captures, 0)
    pointer("pointerdown", 24, 128)
    assert.equal(captures, 1)
    pointer("pointermove", 232, 128)
    motion.frame(0)
    motion.frame(16)
    motion.frame(116)
    const spark = ui.container.querySelector(".spark") as HTMLElement
    assert.equal(spark.style.translate, "280% 1280%")
    pointer("pointermove", 232, 128, 2)
    pointer("pointercancel", 24, 128)
    motion.frame(216)
    assert.equal(spark.style.translate, "280% 1280%")
})
