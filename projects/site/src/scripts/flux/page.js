// One canvas behind the whole page. It draws only while someone can see it, and gives up detail before it gives up speed
import { createCurrent, currentSources } from "./current.js"
import { contextOptions, programs } from "./gl.js"

/** How long the ring of a click takes to run out, in seconds */
const RING = 1.3

/**
 * Starts the current behind the page. `paint` runs for every frame with everything it needs to know, and
 * answers false while nothing of it is on the screen. All places in it count from the top of the canvas, which lies at `top` in the page and
 * `above` over the screen. Whatever it draws has its place in the page and not on the screen: The browser may scroll before the next picture
 * is ready, and what follows the screen would jump in that one. `before` runs ahead of every frame, for whoever moves the page.
 * The current flows as soon as it can, and `sources` get ready meanwhile, the first ones first: `made` holds each of them as soon as it is,
 * because a graphics driver can take seconds over one. Those in `later` start when the first ones are done. `setup` gets the context right away. Resolves to null when
 * the browser cannot draw the current, and the page keeps its still picture.
 * A phone takes the graphics memory from a page that waits long in the background. `onLost` hears of it, and `onBack` once the
 * browser gave it back and the current flows again. While `busy` says so, a program that is ready waits with its last steps, which would hold up
 * a frame. Whoever waits for a program must not be busy meanwhile, or both wait for each other. `onMissing` hears which of the first ones the
 * browser could not make. Before the page has `settled`, late frames are those of its start and say nothing about the machine
 */
export async function startFlux(canvas, { onLost, onBack, ...scene }) {
    let flux = await flow(canvas, scene),
        paused = false
    if (!flux) return null
    canvas.addEventListener("webglcontextlost", (event) => {
        // Without this the browser never gives it back
        event.preventDefault()
        flux?.end()
        flux = null
        onLost?.()
    })
    canvas.addEventListener("webglcontextrestored", async () => {
        flux = await flow(canvas, scene)
        if (!flux) return
        flux.pause(paused)
        onBack?.()
    })
    return {
        /** Stops drawing while something covers the page, and goes on from the same moment */
        pause(on) {
            paused = on
            flux?.pause(on)
        },
    }
}

/** One run of the current, from the first shader until the canvas loses its context */
async function flow(canvas, { sources = {}, later = {}, setup, paint, before, busy, settled, onMissing }) {
    const gl = canvas.getContext("webgl2", contextOptions)
    if (!gl) return null
    const get = (group, wait) =>
        programs(gl, group, wait).catch((error) => {
            console.warn("The current could not start", error)
            return null
        })
    const first = get(currentSources),
        more = Object.entries(sources).map(([name, source]) => get({ [name]: source }, busy))
    const made = await first
    if (!made) return null
    let running = true
    const ended = new AbortController(),
        { signal } = ended
    const current = createCurrent(gl, made)
    void setup?.(gl)
    for (const [i, one] of more.entries())
        void one.then((extra) => {
            if (extra) Object.assign(made, extra)
            // A lost canvas starts over and gets all of them again
            else if (running && !gl.isContextLost()) onMissing?.(Object.keys(sources)[i])
        })
    // Those that are needed later start later, so they do not take the graphics driver from the first ones
    void Promise.all(more).then(() => {
        for (const [name, source] of Object.entries(later))
            void get({ [name]: source }, busy).then((extra) => Object.assign(made, extra))
    })

    const size = { width: 0, height: 0, density: 1 }
    let detail = 1,
        over = 0,
        long = 0,
        lastY = scrollY
    // Its own height does not count, or a canvas at the end of the page would make the page longer
    const measure = () => {
        long = document.body.offsetTop + document.body.offsetHeight
        canvas.style.maxHeight = `${long}px`
    }
    const page = new ResizeObserver(measure)
    page.observe(document.body)
    signal.addEventListener("abort", () => page.disconnect())
    measure()
    /** Brings the canvas to where the page is, and answers where in the page it lies then */
    const follow = () => {
        // While the page moves, the canvas lies ahead by as much as the page moves until the next frame. Steps of four stay whole pixels on
        // screens with one and a quarter or one and a half of them per point
        const ahead = Math.max(-over, Math.min(over, Math.round((scrollY - lastY) / 4) * 4))
        lastY = scrollY
        const top = Math.max(0, Math.min(scrollY - over + ahead, long - size.height)),
            move = `translateY(${top}px)`
        if (canvas.style.transform !== move) canvas.style.transform = move
        return { top, moves: ahead !== 0 }
    }
    const resize = () => {
        const { clientWidth: width, clientHeight: height } = canvas
        if (!width || !height) return
        // At most two pixels per point, and no more than about three full HD screens in total
        const density = Math.min(devicePixelRatio, 2, Math.sqrt(6e6 / (width * height))) * detail
        if (size.width === width && size.height === height && size.density === density) return
        Object.assign(size, { width, height, density })
        over = parseFloat(getComputedStyle(canvas).getPropertyValue("--over"))
        canvas.width = Math.round(width * density)
        canvas.height = Math.round(height * density)
        current.resize(width, height, density, detail)
    }

    /* ---------- the pointer bends the light, a click sends a ring through it ---------- */
    const pointer = { x: 0, y: 0, on: 0, shiftX: 0, shiftY: 0, here: false, toX: 0, toY: 0 }
    const ripple = { x: 0, y: 0, age: 9 }
    addEventListener(
        "pointermove",
        (event) => {
            if (event.pointerType === "touch") return
            pointer.toX = event.clientX
            pointer.toY = event.clientY
            if (!pointer.here && pointer.on < 0.02) Object.assign(pointer, { x: event.clientX, y: event.clientY })
            pointer.here = true
        },
        { passive: true, signal },
    )
    document.documentElement.addEventListener("pointerleave", () => (pointer.here = false), { signal })
    addEventListener(
        "pointerdown",
        (event) => {
            // A finger that starts a scroll is no click
            if (event.pointerType === "touch") return
            // One ring runs out before the next one starts, so quick clicks do not make the light jump
            if (ripple.age < RING) return
            Object.assign(ripple, { x: event.clientX, y: event.clientY + scrollY, age: 0 })
        },
        { passive: true, signal },
    )

    /* ---------- the loop ---------- */
    let frame = 0,
        last = 0,
        time = 0,
        late = 0,
        crawl = 0,
        shown = false,
        resting = false
    const draw = (now) => {
        frame = 0
        if (!running || document.hidden) return
        before?.(now)
        const passed = last ? now - last : 16
        last = now
        const dt = Math.min(0.05, passed / 1000)
        time += dt
        // Half a second of late frames in a row is a slow machine and not a hiccup
        late = passed > 24 && passed < 200 && settled?.() !== false ? late + 1 : Math.max(0, late - 0.5)
        // Nor is a second frame in a row that took a fifth of a second. A machine without a graphics chip would stay that slow for good
        crawl = passed >= 200 ? crawl + 1 : 0
        if (late > 24 && detail > 0.55) {
            detail *= 0.8
            late = 0
        } else if (crawl > 1 && detail > 0.36) {
            detail = Math.max(0.36, detail * 0.5)
            crawl = 0
        }
        resize()
        const ease = 1 - Math.exp(-dt * 7)
        pointer.x += (pointer.toX - pointer.x) * ease
        pointer.y += (pointer.toY - pointer.y) * ease
        pointer.on += ((pointer.here ? 1 : 0) - pointer.on) * (1 - Math.exp(-dt * 3))
        pointer.shiftX = pointer.on * (pointer.x / size.width - 0.5)
        pointer.shiftY = pointer.on * (pointer.y / innerHeight - 0.5)
        const { top, moves } = follow(),
            above = scrollY - top
        ripple.age = Math.min(9, ripple.age + dt)
        const unit = Math.min(1.45, Math.max(0.56, size.width / 1500))
        const seen = paint({
            gl,
            made,
            current,
            size,
            time,
            dt,
            passed: Math.min(250, passed) / 1000,
            top,
            above,
            // What lies further past the screen does not have to be drawn while the page stands still
            clip: moves ? null : [above - over, above + innerHeight + over],
            pointer: { ...pointer, y: pointer.y + above },
            ripple: { ...ripple, y: ripple.y - top },
            unit,
        })
        if (!shown) {
            shown = true
            document.documentElement.classList.add("flows")
        }
        // A page that shows none of it says so, and the next scroll looks again
        resting = seen === false
        if (resting) last = 0
        else wake()
    }
    const wake = () => {
        frame ||= requestAnimationFrame(draw)
    }
    document.addEventListener(
        "visibilitychange",
        () => {
            last = 0
            wake()
        },
        { signal },
    )
    const look = () => resting && wake()
    addEventListener("scroll", look, { passive: true, signal })
    addEventListener("resize", look, { signal })
    wake()
    return {
        end() {
            running = false
            ended.abort()
            document.documentElement.classList.remove("flows", "boxed")
        },
        pause(on) {
            if (running === !on || gl.isContextLost()) return
            running = !on
            last = 0
            if (running) wake()
        },
    }
}

/** Pauses the current while the features menu lies over the page */
export function pauseUnderMenu(flux) {
    const button = document.getElementById("fmb")
    const look = () => flux.pause(button.getAttribute("aria-expanded") === "true")
    new MutationObserver(look).observe(button, { attributeFilter: ["aria-expanded"] })
}
