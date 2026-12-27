// The top of the homepage has three places to be: The sealed box, the open box and the evening. One scroll leads to the next one, never
// halfway, and from the evening one scroll up leads back to the open box. Everywhere below, the browser scrolls by itself

/** Where a scroll from `y` leads, or null where the browser may do it. `stops` are the three places, from the top down */
export function nextStop(y, delta, [sealed, open, evening]) {
    if (delta > 0) return y < open - 2 ? open : y < evening - 2 ? evening : null
    if (y <= sealed + 2) return null
    if (y <= open + 2) return sealed
    return y + delta < evening - 2 ? open : null
}

/** Where a page that came to rest between two places goes on to, in the direction it moved, or null when it stands well */
export function settle(y, direction, [sealed, open, evening]) {
    if (y <= sealed + 2 || y >= evening - 2 || Math.abs(y - open) <= 2) return null
    if (y < open) return direction > 0 ? open : sealed
    return direction > 0 ? evening : open
}

const KEYS = { ArrowDown: 40, ArrowUp: -40, PageDown: 800, PageUp: -800, " ": 800 }
// One turn of a wheel is several clicks, and a touchpad runs on after the fingers left. Both count as one scroll
const PAUSE = 180,
    HOLD = 420

/** `stops` returns the three places, and `active` says whether the page moves in steps at all right now */
export function startSteps({ stops, active }) {
    let target = null,
        late = 0,
        idle = 0,
        touching = false,
        lastY = scrollY,
        direction = 1
    const wheel = { at: -1e9, size: 0, way: 0, taken: 0, until: 0 }
    const arrive = () => {
        clearTimeout(late)
        target = null
    }
    const go = (to) => {
        target = to
        clearTimeout(late)
        late = setTimeout(arrive, 1600)
        scrollTo({ top: to, behavior: "smooth" })
    }

    const onWheel = (event) => {
        if (!active() || event.ctrlKey || !event.deltaY || event.target.closest?.(".fmp")) return
        const unit = event.deltaMode === 1 ? 36 : event.deltaMode === 2 ? innerHeight : 1,
            delta = event.deltaY * unit,
            size = Math.abs(event.deltaY),
            way = Math.sign(delta),
            now = event.timeStamp,
            gap = now - wheel.at
        const click =
            event.deltaMode !== 0 ||
            size % 100 === 0 ||
            size % 120 === 0 ||
            (size >= 40 && gap > 45 && Math.abs(size - wheel.size) < 1.5)
        const running = way === wheel.way && gap < PAUSE && size <= wheel.size * 2.2 + 12
        Object.assign(wheel, { at: now, size, way })
        if (wheel.taken === way && (now < wheel.until || (running && !click))) return event.preventDefault()
        const to = nextStop(target ?? scrollY, delta, stops())
        if (to === null && target === null) {
            wheel.taken = 0
            return
        }
        event.preventDefault()
        wheel.taken = way
        wheel.until = now + HOLD
        if (to !== null && to !== target) go(to)
    }
    addEventListener("keydown", (event) => {
        if (!active() || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return
        if (event.key === "Home" || event.key === "End") return arrive()
        const way = event.key === " " && event.shiftKey ? -800 : KEYS[event.key]
        if (!way || event.target.closest?.("input, textarea, select, button, a, [role=tablist], .fmp")) return
        const to = nextStop(target ?? scrollY, way, stops())
        if (to === null && target === null) return
        event.preventDefault()
        if (to !== null && to !== target && !event.repeat) go(to)
    })
    // A swipe counts as one scroll too, however short it is. Its first move decides, since the browser cannot be stopped once it scrolls
    const swipe = { x: 0, y: 0, way: 0, taken: false, free: false }
    const lead = (way) => {
        const to = nextStop(target ?? scrollY, way * innerHeight * 0.2, stops())
        if (to !== null && to !== target) go(to)
        return to !== null || target !== null
    }
    addEventListener(
        "touchstart",
        (event) => {
            const [{ clientX, clientY }] = event.touches
            touching = true
            Object.assign(swipe, { x: clientX, y: clientY, way: 0, taken: false })
            swipe.free = event.touches.length > 1 || (window.visualViewport?.scale ?? 1) > 1.01
        },
        { passive: true },
    )
    const onTouchMove = (event) => {
        if (event.touches.length > 1) swipe.free = true
        if (swipe.free) return
        const [{ clientX, clientY }] = event.touches,
            moved = swipe.y - clientY
        if (!swipe.way) {
            const aside = Math.abs(swipe.x - clientX)
            if (Math.max(aside, Math.abs(moved)) < 3) return
            swipe.way = Math.sign(moved)
            swipe.taken =
                event.cancelable &&
                Math.abs(moved) > aside &&
                active() &&
                !event.target.closest?.(".fmp") &&
                lead(swipe.way)
            swipe.free = !swipe.taken
            swipe.y = clientY
        } else if (moved * swipe.way > 0) swipe.y = clientY
        else if (Math.abs(moved) > 36) {
            // The same finger turned back
            swipe.way = -swipe.way
            swipe.y = clientY
            lead(swipe.way)
        }
        if (swipe.taken && event.cancelable) event.preventDefault()
    }
    const lift = (event) => {
        touching = event.touches.length > 0
        if (!touching) rest()
    }
    addEventListener("touchend", lift, { passive: true })
    addEventListener("touchcancel", lift, { passive: true })

    // Whatever else moved the page, a finger or the scrollbar, it does not stay halfway either
    const rest = () => {
        clearTimeout(idle)
        idle = setTimeout(() => {
            if (target !== null && Math.abs(scrollY - target) > 2) return
            arrive()
            if (touching || !active()) return
            const to = settle(scrollY, direction, stops())
            if (to !== null) go(to)
        }, 130)
    }
    // A listener that may stop a scroll makes the browser ask before every one, so it is only there where it is needed
    let bound = false
    const bind = () => {
        const near = active() && scrollY < stops()[2] + innerHeight
        if (near === bound) return
        bound = near
        for (const [type, listener] of [
            ["wheel", onWheel],
            ["touchmove", onTouchMove],
        ])
            if (near) addEventListener(type, listener, { passive: false })
            else removeEventListener(type, listener)
    }
    addEventListener(
        "scroll",
        () => {
            if (scrollY !== lastY) direction = Math.sign(scrollY - lastY)
            lastY = scrollY
            bind()
            rest()
        },
        { passive: true },
    )
    bind()
    return { go, bind }
}
