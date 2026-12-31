import {
    MOTION_CAPTCHA_CANVAS,
    MOTION_CAPTCHA_FPS,
    MOTION_CAPTCHA_GRID,
    MOTION_CAPTCHA_RGB,
    SPARK_CHECK_MS,
    SPARK_FIRST_LIGHT,
    SPARK_KEY_SPEED,
    SPARK_MAX_SAMPLES,
    SPARK_PLAY_SPEED,
    SPARK_SAMPLE_MS,
    SPARK_SIZE,
    SPARK_START,
    WHIRL_RADIUS,
    decodeMotionFrames,
    motionDotPixels,
    type MotionPoint,
    type SparkSample,
} from "@neonflux/contracts/motion-captcha"
import type { VerificationRide, VerificationView } from "@neonflux/backend/verification-contracts"
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react"

const [background, ...colors] = MOTION_CAPTCHA_RGB.map(
    (rgb) => "#" + rgb.map((value) => value.toString(16).padStart(2, "0")).join(""),
)
const decode = (payload: string) => {
    try {
        const frames = decodeMotionFrames(payload)
        return frames.length ? frames : undefined
    } catch {
        return undefined
    }
}
/** The loop plays on for this many frames after the spark was taken, which hides the way to the backend and back */
const CALL_FRAMES = 10
/** CSS pixels between a finger and the spark it moves, so the finger covers neither the spark nor the whirl around it */
const LEASH = 60
/** How far the spark may lean out before the ride begins, in grid units */
const LEAN = 18
/** Checks sent again before the ride is given up, and how long each may take */
const RETRIES = 4,
    CHECK_TIMEOUT_MS = 6000
const LOST_MS = 1700,
    WON_MS = 950

type ReducedMotionSource = false | "system" | "setting"

function readReducedMotionSource(): ReducedMotionSource {
    const systemReduced =
        typeof window !== "undefined" && typeof window.matchMedia === "function"
            ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
            : false
    if (typeof document !== "undefined") {
        const root = document.documentElement
        if (root.dataset.motion === "on") return false
        if (root.hasAttribute("data-still") || root.dataset.motion === "off")
            return systemReduced ? "system" : "setting"
    }
    try {
        const stored = typeof window !== "undefined" ? window.localStorage.getItem("nf.motion") : null
        if (stored === "on") return false
        if (stored === "off") return systemReduced ? "system" : "setting"
    } catch {}
    return systemReduced ? "system" : false
}

/** Whether motion is unwanted, and who said so. It follows the switch of the dashboard while the page is open */
export function useReducedMotion(): ReducedMotionSource {
    const [reducedMotion, setReducedMotion] = useState<ReducedMotionSource>(false)
    useEffect(() => {
        const sync = () => setReducedMotion(readReducedMotionSource())
        sync()
        const observer = typeof MutationObserver !== "undefined" ? new MutationObserver(sync) : null
        observer?.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["data-still", "data-motion"],
        })
        const onStorage = (event: StorageEvent) => {
            if (event.key === "nf.motion") sync()
        }
        window.addEventListener("storage", onStorage)
        return () => {
            observer?.disconnect()
            window.removeEventListener("storage", onStorage)
        }
    }, [])
    return reducedMotion
}

/** Why something moves here all the same */
export const MotionNote = ({ source }: { source: ReducedMotionSource }) =>
    source && (
        <p className="gate-note">
            This check needs moving dots, also with {source === "setting" ? "animations off" : "less motion"}
        </p>
    )

/** Begins a ride or goes on with one. It rejects when the backend could not be asked, and a rejection that is `final` is not tried again */
export type SendRide = (
    body: { from: number } | { ride: number; frames: number; path: SparkSample[] },
    signal: AbortSignal,
) => Promise<VerificationRide>
type Point = { x: number; y: number }
type Phase = "waiting" | "called" | "riding" | "won" | "lost"
const within = (value: number) => Math.max(0, Math.min(MOTION_CAPTCHA_GRID - 1, value))
const cent = (value: number) => Math.round(value * 100) / 100
const ease = (value: number) => {
    const part = Math.max(0, Math.min(1, value))
    return part * part * (3 - 2 * part)
}

function newRide() {
    return {
        phase: "waiting" as Phase,
        /** When the phase began, on the clock of the animation frames */
        since: 0,
        spark: { ...SPARK_START } as Point,
        pace: { x: 0, y: 0 },
        trail: [] as Point[],
        light: SPARK_FIRST_LIGHT,
        /** What is drawn, which follows the light of the last check. The spark lights up once it is taken, so a ring that waits never looks played already */
        shown: 0,
        draining: false,
        /** The frame of the waiting field the ride goes on from */
        from: 0,
        ride: 0,
        frames: [] as MotionPoint[][],
        /** The ride's own clock in milliseconds. It stands still while no motion is there to show */
        clock: 0,
        path: [] as SparkSample[],
        checked: 0,
        busy: false,
        begun: undefined as VerificationRide | undefined,
        whirl: undefined as Point | undefined,
        next: undefined as VerificationView | undefined,
    }
}

/**
 * The visual check. The spark waits in the middle of a whirl of dots that shows only while the dots move. Once the spark is taken the
 * whirl wanders off, and the spark's light grows inside it and drains outside. The page never knows where the whirl is: It draws the dots
 * it was sent, reports where the spark was, and shows the light the backend answers with
 */
export function MotionCanvas({
    motion,
    paused = false,
    send,
    onEnd,
    onError,
}: {
    motion: string
    paused?: boolean
    send: SendRide
    /** A try ended, won or lost, after its last picture was shown */
    onEnd: (view: VerificationView) => void
    onError: () => void
}) {
    const loop = useMemo(() => decode(motion), [motion]),
        canvas = useRef<HTMLCanvasElement>(null)
    const latest = useRef({ paused, send, onEnd, onError })
    latest.current = { paused, send, onEnd, onError }
    const game = useRef(newRide())
    const held = useRef<
        { id: number; touch: boolean; at: Point; offset: Point; taut: boolean; down: boolean } | undefined
    >(undefined)
    const keys = useRef(new Set<string>())
    /** Set by the running canvas: Going on after a pause, and setting the whirl off */
    const wake = useRef<(() => void) | undefined>(undefined),
        take = useRef<(() => void) | undefined>(undefined)
    const [unavailable, setUnavailable] = useState(false),
        [riding, setRiding] = useState(false),
        reducedMotion = useReducedMotion()
    const still = useRef(false)
    still.current = Boolean(reducedMotion)
    useEffect(() => {
        const element = canvas.current
        if (!loop || !element) return
        const context = element.getContext("2d")
        if (!context) {
            setUnavailable(true)
            return
        }
        const leaving = new AbortController(),
            finger = window.matchMedia?.("(pointer: coarse)")
        let handle = 0,
            start: number | undefined,
            last = 0,
            beat = 0,
            size = 0,
            resolution: MediaQueryList | undefined
        const phase = (next: Phase, time: number) => {
            game.current.phase = next
            game.current.since = time
            setRiding(next === "riding")
        }
        const again = (time: number) => {
            game.current = newRide()
            held.current = undefined
            keys.current.clear()
            phase("waiting", time)
        }
        // A lost answer is asked for again with the same samples, which the backend does not count twice
        const ask = async (body: Parameters<SendRide>[0]) => {
            const mine = game.current
            mine.busy = true
            for (let tries = 0; ; tries++) {
                const patience = new AbortController(),
                    stop = () => patience.abort(),
                    timer = window.setTimeout(stop, CHECK_TIMEOUT_MS)
                leaving.signal.addEventListener("abort", stop)
                try {
                    const answer = await latest.current.send(body, patience.signal)
                    if (leaving.signal.aborted || game.current !== mine) return
                    mine.busy = false
                    heed(answer, "from" in body)
                    return
                } catch (error) {
                    if (leaving.signal.aborted || game.current !== mine) return
                    if ((error as { final?: boolean } | null)?.final || tries >= RETRIES) {
                        again(last)
                        latest.current.onError()
                        return
                    }
                    await new Promise((resolve) => window.setTimeout(resolve, 300 * (tries + 1)))
                    if (leaving.signal.aborted || game.current !== mine) return
                } finally {
                    window.clearTimeout(timer)
                    leaving.signal.removeEventListener("abort", stop)
                }
            }
        }
        const heed = (answer: VerificationRide, beginning: boolean) => {
            const mine = game.current
            if (answer.view) {
                mine.next = answer.view
                mine.whirl = answer.whirl
                mine.light = answer.light
                const won = answer.view.status === "solved" || answer.view.status === "redeemed"
                if (!won && still.current === false) navigator.vibrate?.(60)
                phase(won ? "won" : "lost", last)
                return
            }
            const frames = decode(answer.motion ?? "") ?? []
            if (beginning) {
                mine.begun = answer
                mine.ride = answer.ride ?? 0
                mine.frames = frames
                return
            }
            // A drop is felt too, where the device can do that
            if (answer.light < mine.light && !mine.draining && !still.current) navigator.vibrate?.(25)
            mine.draining = answer.light < mine.light
            mine.light = answer.light
            mine.frames.push(...frames)
        }
        const record = (x: number, y: number, t: number) => {
            if (game.current.path.length < SPARK_MAX_SAMPLES * 8) game.current.path.push({ x: cent(x), y: cent(y), t })
        }
        const check = () => {
            const mine = game.current,
                end = mine.path[mine.path.length - 1]
            if (mine.busy || !end || end.t < mine.checked + SPARK_CHECK_MS) return
            const path = mine.path.splice(0, SPARK_MAX_SAMPLES)
            mine.checked = path[path.length - 1]!.t
            void ask({ ride: mine.ride, frames: mine.frames.length, path })
        }
        /** Moves the spark by the arrow keys or towards the pointer, never faster than the backend accepts */
        const steer = (seconds: number) => {
            const mine = game.current,
                { spark, pace } = mine,
                pressed = (name: string) => Number(keys.current.has(name)),
                across = pressed("ArrowRight") - pressed("ArrowLeft"),
                down = pressed("ArrowDown") - pressed("ArrowUp"),
                hold = held.current
            if (across || down || pace.x || pace.y) {
                const length = Math.hypot(across, down) || 1,
                    follow = Math.min(1, seconds / 0.05)
                pace.x += ((across / length) * SPARK_KEY_SPEED - pace.x) * follow
                pace.y += ((down / length) * SPARK_KEY_SPEED - pace.y) * follow
                if (!across && !down && Math.hypot(pace.x, pace.y) < 1) pace.x = pace.y = 0
                spark.x += pace.x * seconds
                spark.y += pace.y * seconds
            } else if (hold?.taut) {
                const x = hold.at.x + hold.offset.x - spark.x,
                    y = hold.at.y + hold.offset.y - spark.y,
                    far = Math.hypot(x, y),
                    step = Math.min(far, SPARK_PLAY_SPEED * seconds)
                if (far) {
                    spark.x += (x / far) * step
                    spark.y += (y / far) * step
                }
            }
            if (mine.phase !== "riding") {
                const far = Math.hypot(spark.x - SPARK_START.x, spark.y - SPARK_START.y)
                if (far > LEAN) {
                    spark.x = SPARK_START.x + ((spark.x - SPARK_START.x) / far) * LEAN
                    spark.y = SPARK_START.y + ((spark.y - SPARK_START.y) / far) * LEAN
                }
            }
            spark.x = within(spark.x)
            spark.y = within(spark.y)
        }
        const ride = (passed: number) => {
            const mine = game.current,
                // Standing still is better than riding on without a picture to follow
                until = ((mine.frames.length - 1) / MOTION_CAPTCHA_FPS) * 1000,
                before = mine.clock,
                from = { ...mine.spark }
            mine.clock = Math.min(until, before + passed)
            const ridden = mine.clock - before
            if (ridden <= 0) return
            steer(ridden / 1000)
            for (
                let t = (Math.floor(before / SPARK_SAMPLE_MS) + 1) * SPARK_SAMPLE_MS;
                t <= mine.clock;
                t += SPARK_SAMPLE_MS
            ) {
                const part = (t - before) / ridden
                record(from.x + (mine.spark.x - from.x) * part, from.y + (mine.spark.y - from.y) * part, t)
            }
            check()
        }
        const paint = (time: number) => {
            const mine = game.current,
                scale = size / MOTION_CAPTCHA_GRID,
                dot = motionDotPixels(scale),
                passed = time - mine.since,
                frame =
                    mine.phase === "waiting" || mine.phase === "called"
                        ? loop[beat]
                        : mine.frames[
                              Math.min(mine.frames.length - 1, Math.floor((mine.clock / 1000) * MOTION_CAPTCHA_FPS))
                          ]
            const circle = (at: Point, radius: number) => {
                context.beginPath()
                context.arc(at.x * scale, at.y * scale, Math.max(0, radius) * scale, 0, Math.PI * 2)
            }
            const over = mine.phase === "lost" ? ease(passed / 450) : 0
            context.globalAlpha = 1
            context.fillStyle = background!
            context.fillRect(0, 0, size, size)
            // The whirl's edge is drawn only where its place is no secret: Before a ride, and where it was when one was lost
            const edge =
                mine.phase === "waiting"
                    ? ease(passed / 500)
                    : mine.phase === "called"
                      ? 1
                      : mine.phase === "riding"
                        ? 1 - ease(mine.clock / 700)
                        : over
            const place = mine.phase === "lost" ? mine.whirl : SPARK_START
            if (edge > 0 && place) {
                context.globalAlpha = 0.9 * edge
                context.strokeStyle = "#be94ff"
                context.lineWidth = 1.4 * scale
                circle(place, WHIRL_RADIUS)
                context.stroke()
                context.globalAlpha = 0.12 * edge
                context.fillStyle = "#be94ff"
                context.fill()
            }
            const { spark, trail, shown } = mine,
                out = mine.phase === "lost" ? over : 0,
                tone = mine.draining || mine.phase === "lost" ? "#f5c25e" : "#be94ff"
            // The trail and the glow lie under the dots, so the whirl around the spark stays as clear as the rest
            if (!still.current && trail.length > 1 && mine.phase === "riding") {
                context.strokeStyle = tone
                context.lineCap = "round"
                for (let index = 1; index < trail.length; index++) {
                    context.globalAlpha = 0.22 * (index / trail.length)
                    context.lineWidth = (1 + 3.4 * (index / trail.length)) * scale
                    context.beginPath()
                    context.moveTo(trail[index - 1]!.x * scale, trail[index - 1]!.y * scale)
                    context.lineTo(trail[index]!.x * scale, trail[index]!.y * scale)
                    context.stroke()
                }
            }
            const bloom = mine.phase === "won" && !still.current ? ease(passed / 700) : 0
            const glow = context.createRadialGradient(
                spark.x * scale,
                spark.y * scale,
                0,
                spark.x * scale,
                spark.y * scale,
                (18 + bloom * 24) * scale,
            )
            glow.addColorStop(0, tone)
            glow.addColorStop(1, "rgb(190 148 255 / 0%)")
            context.globalAlpha = (0.12 + 0.16 * shown) * (1 - out) * (1 - bloom * 0.4)
            context.fillStyle = glow
            circle(spark, 18 + bloom * 24)
            context.fill()
            // The dots sink when the spark went out, and come back with the next try
            context.globalAlpha = mine.phase === "waiting" ? 0.4 + 0.6 * ease(passed / 500) : 1 - 0.6 * over
            for (const point of frame ?? []) {
                context.fillStyle = colors[point.color]!
                context.fillRect(Math.round(point.x * scale - dot / 2), Math.round(point.y * scale - dot / 2), dot, dot)
            }
            // The leash and its grip, which keep a finger off the spark
            const hold = held.current,
                css = MOTION_CAPTCHA_GRID / (element.clientWidth || MOTION_CAPTCHA_CANVAS)
            const grip = hold?.touch
                ? hold.down
                    ? hold.at
                    : undefined
                : mine.phase === "waiting" && !hold && finger?.matches
                  ? { x: spark.x, y: spark.y + LEASH * css }
                  : undefined
            if (grip) {
                const x = grip.x - spark.x,
                    y = grip.y - spark.y,
                    far = Math.hypot(x, y),
                    rim = SPARK_SIZE / 2 + 1,
                    ring = 15 * css
                if (far > rim + ring) {
                    context.globalAlpha = 0.8
                    context.strokeStyle = "#be94ff"
                    context.lineWidth = 1.2 * scale
                    context.beginPath()
                    context.moveTo((spark.x + (x / far) * rim) * scale, (spark.y + (y / far) * rim) * scale)
                    context.lineTo((grip.x - (x / far) * ring) * scale, (grip.y - (y / far) * ring) * scale)
                    context.stroke()
                    circle(grip, ring)
                    context.stroke()
                }
            }
            if (bloom) {
                context.globalAlpha = 0.5 * (1 - bloom)
                context.strokeStyle = "#e6d3ff"
                context.lineWidth = 0.9 * scale
                circle(spark, SPARK_SIZE / 2 + bloom * 30)
                context.stroke()
            }
            const radius = SPARK_SIZE / 2 - 0.9,
                full = -Math.PI / 2 + Math.PI * 2 * Math.max(0.001, shown)
            context.lineCap = "butt"
            context.lineWidth = 1.8 * scale
            context.strokeStyle = tone
            context.globalAlpha = 0.4
            circle(spark, radius)
            context.stroke()
            context.globalAlpha = 1 - out
            context.strokeStyle = tone === "#be94ff" ? "#e6d3ff" : tone
            // A draining ring is broken into pieces, so its color is not the only thing that says so
            const piece = Math.PI / 6
            for (let from = -Math.PI / 2; from < full; from += mine.draining ? piece : Math.PI * 2) {
                context.beginPath()
                context.arc(
                    spark.x * scale,
                    spark.y * scale,
                    radius * scale,
                    from,
                    mine.draining ? Math.min(full, from + piece * 0.55) : full,
                )
                context.stroke()
            }
            context.fillStyle = tone === "#be94ff" ? "#ffffff" : "#ffe9bd"
            context.globalAlpha = 1 - 0.55 * out
            circle(spark, 3 + 1.5 * shown)
            context.fill()
            context.globalAlpha = 1
        }
        const draw = (time: number) => {
            handle = 0
            if (latest.current.paused) return
            const passed = Math.max(0, Math.min(100, time - last)),
                mine = game.current
            last = time
            if (start === undefined) {
                start = time
                mine.since = time
            }
            const drift = 1 - Math.exp(-passed / 90)
            mine.shown += ((mine.phase === "waiting" ? 0 : mine.light) - mine.shown) * drift
            if (mine.phase === "waiting" || mine.phase === "called") {
                // Before the ride's first sample, so no step is taken that its clock does not know
                steer(passed / 1000)
                const due = Math.floor(((time - start) * MOTION_CAPTCHA_FPS) / 1000) % loop.length
                if (mine.phase === "waiting") beat = due
                else {
                    // The loop runs on to the frame the ride goes on from, and waits there when the answer is late
                    const left = (mine.from - beat + loop.length) % loop.length,
                        moved = (due - beat + loop.length) % loop.length
                    beat = moved >= left ? mine.from : due
                    if (beat === mine.from && mine.begun) {
                        phase("riding", time)
                        record(mine.spark.x, mine.spark.y, 0)
                    }
                }
            } else if (mine.phase === "riding") ride(passed)
            else if (time - mine.since > (mine.phase === "won" ? WON_MS : LOST_MS)) {
                const next = mine.next!,
                    goesOn = next.status === "started"
                if (goesOn) {
                    start = time
                    again(time)
                }
                latest.current.onEnd(next)
                if (!goesOn) return
            }
            if (mine.phase === "riding") {
                mine.trail.push({ ...mine.spark })
                if (mine.trail.length > 24) mine.trail.shift()
            }
            paint(time)
            handle = window.requestAnimationFrame(draw)
        }
        /** The first touch, press or arrow key sets the whirl off */
        const call = () => {
            if (game.current.phase !== "waiting" || latest.current.paused || start === undefined) return
            game.current.from = (beat + CALL_FRAMES) % loop.length
            phase("called", last)
            void ask({ from: game.current.from })
        }
        const resize = () => {
            const ratio = window.devicePixelRatio || 1,
                // As many pixels as the screen gives the field, so no dot is blurred by scaling
                next = Math.round((element.clientWidth || MOTION_CAPTCHA_CANVAS) * ratio)
            resolution?.removeEventListener("change", resize)
            resolution = window.matchMedia?.("(resolution: " + ratio + "dppx)")
            resolution?.addEventListener("change", resize)
            if (next !== size) {
                size = next
                element.width = size
                element.height = size
            }
            paint(last)
        }
        const release = () => {
            keys.current.clear()
        }
        // A mouse that took the spark keeps it without holding the button, also past the edge of the field
        const follow = (event: globalThis.PointerEvent) => {
            const hold = held.current
            if (!hold || hold.id !== event.pointerId) return
            const bounds = element.getBoundingClientRect()
            hold.at = {
                x: ((event.clientX - bounds.left) / bounds.width) * MOTION_CAPTCHA_GRID,
                y: ((event.clientY - bounds.top) / bounds.height) * MOTION_CAPTCHA_GRID,
            }
            if (!hold.taut) {
                const { spark } = game.current,
                    slack = (LEASH / bounds.width) * MOTION_CAPTCHA_GRID
                if (Math.hypot(hold.at.x - spark.x, hold.at.y - spark.y) >= slack) {
                    hold.taut = true
                    hold.offset = { x: spark.x - hold.at.x, y: spark.y - hold.at.y }
                }
            }
            if (hold.taut) call()
        }
        const letGo = (event: globalThis.PointerEvent) => {
            const hold = held.current
            if (!hold || hold.id !== event.pointerId) return
            if (event.type === "pointerup" && event.pointerType === "mouse") hold.down = false
            else held.current = undefined
        }
        wake.current = () => {
            if (latest.current.paused) {
                if (handle) window.cancelAnimationFrame(handle)
                handle = 0
                release()
                held.current = undefined
            } else if (!handle) handle = window.requestAnimationFrame(draw)
        }
        take.current = call
        resize()
        window.addEventListener("resize", resize)
        window.addEventListener("blur", release)
        window.addEventListener("pointermove", follow)
        window.addEventListener("pointerup", letGo)
        window.addEventListener("pointercancel", letGo)
        wake.current()
        return () => {
            leaving.abort()
            wake.current = undefined
            take.current = undefined
            if (handle) window.cancelAnimationFrame(handle)
            window.removeEventListener("resize", resize)
            window.removeEventListener("blur", release)
            window.removeEventListener("pointermove", follow)
            window.removeEventListener("pointerup", letGo)
            window.removeEventListener("pointercancel", letGo)
            resolution?.removeEventListener("change", resize)
            game.current = newRide()
            held.current = undefined
            keys.current.clear()
        }
    }, [loop])
    useEffect(() => {
        wake.current?.()
    }, [paused])
    useEffect(() => {
        canvas.current?.focus({ preventScroll: true })
        canvas.current?.parentElement?.scrollIntoView?.({ block: "nearest" })
    }, [])
    const key = (event: KeyboardEvent<HTMLCanvasElement>, down: boolean) => {
        if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return
        event.preventDefault()
        // A key still held from a lost try does not begin the next one
        if (event.repeat) return
        if (!down) keys.current.delete(event.key)
        else if (!paused) {
            keys.current.add(event.key)
            held.current = undefined
            take.current?.()
        }
    }
    const pointer = (event: PointerEvent<HTMLCanvasElement>) => {
        if (paused || !event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) return
        const bounds = event.currentTarget.getBoundingClientRect(),
            { spark } = game.current,
            touch = event.pointerType === "touch",
            at = {
                x: ((event.clientX - bounds.left) / bounds.width) * MOTION_CAPTCHA_GRID,
                y: ((event.clientY - bounds.top) / bounds.height) * MOTION_CAPTCHA_GRID,
            },
            offset = { x: spark.x - at.x, y: spark.y - at.y }
        // The spark moves as the pointer moves, from wherever that starts. A finger on the spark first pulls out its leash
        const taut = !touch || Math.hypot(offset.x, offset.y) >= (LEASH / bounds.width) * MOTION_CAPTCHA_GRID
        event.currentTarget.focus({ preventScroll: true })
        if (touch) event.currentTarget.setPointerCapture?.(event.pointerId)
        held.current = { id: event.pointerId, touch, at, offset, taut, down: true }
        if (taut) take.current?.()
    }
    if (!loop || unavailable)
        return (
            <p className="notice error" role="alert">
                The moving dots could not be shown. Reload the page, or get help from staff
            </p>
        )
    return (
        <>
            <div className="spark-field" data-riding={riding ? "true" : undefined}>
                <canvas
                    ref={canvas}
                    className="motion-canvas"
                    tabIndex={0}
                    role="application"
                    aria-label="Keep the spark in the whirl of dots, which shows only in motion. Move it with a mouse, a finger or the arrow keys. Without sight or motion, the staff can decide instead, by the button above"
                    onKeyDown={(event) => key(event, true)}
                    onKeyUp={(event) => key(event, false)}
                    onBlur={() => keys.current.clear()}
                    onPointerDown={pointer}
                />
            </div>
            <MotionNote source={reducedMotion} />
        </>
    )
}
