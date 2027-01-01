// The top of the homepage has two places to be, the box and the evening, and the box is closed or open. At the top the first scroll opens the box
// and moves nothing else, the next one leads to the evening, and nothing stays halfway. One scroll up leads back to the open box, and one more
// closes it. Everywhere below, the browser scrolls by itself

/** What a scroll from `y` does: "open" or "close" for the box, a place to go to, or null where the browser may do it. `stops` are the two places,
 *  from the top down */
export function nextStep(y, delta, isOpen, [top, evening]) {
    const atBox = y <= top + 2
    if (delta > 0) return atBox && !isOpen ? "open" : y < evening - 2 ? evening : null
    if (atBox) return isOpen ? "close" : null
    return y + delta < evening - 2 ? top : null
}

/** Where a page that came to rest between the two goes on to, in the direction it moved, or null when it stands well */
export function settle(y, direction, [top, evening]) {
    if (y <= top + 2 || y >= evening - 2) return null
    return direction > 0 ? evening : top
}

// How fast the page is drawn to where it goes. Nine tenths of the way take a third of a second
const PULL = 12

/** Where something is after `seconds` that is `away` from its place and drawn to it, and how fast it moves then. It starts softly, also when it
 *  still moves the other way, arrives without going too far, and takes as long however many frames there are */
export function drawnTo(away, speed, seconds) {
    const push = speed + PULL * away,
        left = Math.exp(-PULL * seconds)
    return [(away + push * seconds) * left, (speed - PULL * push * seconds) * left]
}

const KEYS = { ArrowDown: 40, ArrowUp: -40, PageDown: 800, PageUp: -800, " ": 800 }
// One turn of a wheel is several clicks, and a touchpad runs on after the fingers left. Both count as one scroll
const PAUSE = 180,
    HOLD = 420

/** `stops` returns the two places, `box` opens and closes the box and knows whether it is open and whether anybody can see it open yet, and `active` says whether the page moves in steps at
 *  all right now. `move` brings the page further on its way, once per frame. It can run ahead of a drawing, which then shows the page where it is */
export function startSteps({ stops, box, active }) {
    let target = null,
        late = 0,
        idle = 0,
        touching = false,
        // Where the page was when a key sent it to one of its ends. It rests nowhere on the way before the browser even starts
        sent = null,
        lastY = scrollY,
        direction = 1
    // A scroll down only leads on from a box that is seen to open. A scroll up closes it at any time
    const isOpen = (way) => (way > 0 ? box.opens() : box.isOpen())
    const wheel = { at: -1e9, size: 0, way: 0, taken: 0, until: 0 }
    const arrive = () => {
        clearTimeout(late)
        target = null
    }

    /* ---------- the way there. The browser's own smooth scroll does not wait for the page, so a drawing behind it would come after it ---------- */
    const trip = { on: false, to: 0, at: 0, speed: 0, last: 0, frames: 0 }
    const halt = () => {
        trip.on = false
        arrive()
    }
    const move = (now) => {
        if (!trip.on || now === trip.last) return
        const moved = Math.abs(scrollY - trip.at)
        if (moved > 2) {
            // The last bit of the reader's own scroll may still come in at the start. Whoever else moves the page has it from there on
            if (trip.frames > 2 || moved > innerHeight / 2) return halt()
            trip.at = scrollY
        }
        trip.frames++
        const seconds = trip.last ? Math.min(0.064, (now - trip.last) / 1000) : 0.016
        trip.last = now
        const [away, speed] = drawnTo(trip.at - trip.to, trip.speed, seconds)
        trip.on = Math.abs(away) > 0.5
        trip.speed = trip.on ? speed : 0
        trip.at = trip.on ? trip.to + away : trip.to
        scrollTo({ top: trip.at, behavior: "instant" })
    }
    const run = (now) => {
        move(now)
        if (trip.on) requestAnimationFrame(run)
    }
    const glide = (to) => {
        trip.to = to
        if (trip.on) return
        Object.assign(trip, { on: true, at: scrollY, speed: 0, last: 0, frames: 0 })
        requestAnimationFrame(run)
    }
    const go = (to) => {
        if (to === "open" || to === "close") return box.set(to === "open")
        target = to
        clearTimeout(late)
        late = setTimeout(arrive, 1600)
        glide(to)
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
        const to = nextStep(target ?? scrollY, delta, isOpen(delta), stops())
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
        if (event.key === "Home" || event.key === "End") {
            halt()
            clearTimeout(idle)
            sent = scrollY
            return
        }
        const way = event.key === " " && event.shiftKey ? -800 : KEYS[event.key]
        if (!way || event.target.closest?.("input, textarea, select, button, a, [role=tablist], .fmp")) return
        const to = nextStep(target ?? scrollY, way, isOpen(way), stops())
        if (to === null && target === null) return
        event.preventDefault()
        if (to !== null && to !== target && !event.repeat) go(to)
    })
    // A swipe counts as one scroll too, however short it is. Its first move decides, since the browser cannot be stopped once it scrolls
    const swipe = { x: 0, y: 0, way: 0, taken: false, free: false }
    const lead = (way) => {
        const to = nextStep(target ?? scrollY, way * innerHeight * 0.2, isOpen(way), stops())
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
        const near = active() && scrollY < stops()[1] + innerHeight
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
            if (scrollY === sent) return
            sent = null
            rest()
        },
        { passive: true },
    )
    bind()
    return { go, bind, move, halt }
}
