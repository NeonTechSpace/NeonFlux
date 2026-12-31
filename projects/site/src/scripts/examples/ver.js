import { restart, still } from "./kit.js"

// The web check in small: The spark's light grows inside a whirl of dots that wanders off, and drains outside. A full light passes,
// and a member has three tries. The light grows twice as fast as in the real check
const FILL = 6,
    DRAIN = 2.2,
    FIRST_LIGHT = 0.25,
    TRIES = 3,
    KEYS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }

export default function start(root) {
    const river = root.querySelector("[data-river]"),
        field = root.querySelector("[data-field]"),
        spark = root.querySelector("[data-spark]"),
        verdict = root.querySelector("[data-verdict]"),
        other = root.querySelector("[data-other]"),
        askStaff = other.firstElementChild.textContent,
        task = verdict.textContent,
        paint = field.getContext("2d")
    let wide = 0,
        high = 0,
        reach = 60,
        ring = 40,
        dots = [],
        phase = "waiting",
        light = FIRST_LIGHT,
        tries = TRIES,
        ridden = 0,
        turn = 0,
        last = 0,
        frame = 0,
        near = false,
        held = null,
        color = "245 185 98"
    const at = { x: 0, y: 0 },
        whirl = { x: 0, y: 0 },
        pressed = new Set()
    const tell = (text, kind) => {
        verdict.textContent = text
        verdict.dataset.kind = kind
        restart(verdict, "new")
    }
    const place = () => {
        spark.style.left = `${at.x}px`
        spark.style.top = `${at.y}px`
    }
    const wait = () => {
        phase = "waiting"
        light = FIRST_LIGHT
        ridden = 0
        held = null
        pressed.clear()
        at.x = whirl.x = wide / 2
        at.y = whirl.y = high / 2
        turn = Math.random() * Math.PI * 2
        place()
    }
    // Every dot drifts on its own way, and those inside the whirl turn with it instead. A still picture shows no difference
    function scatter() {
        const box = river.getBoundingClientRect(),
            ratio = window.devicePixelRatio || 1,
            across = box.width / wide,
            down = box.height / high
        wide = box.width
        high = box.height
        reach = Math.max(52, Math.min(72, wide * 0.12))
        ring = spark.offsetWidth / 2 + 5
        field.width = Math.round(wide * ratio)
        field.height = Math.round(high * ratio)
        paint.setTransform(ratio, 0, 0, ratio, 0, 0)
        color = getComputedStyle(root).getPropertyValue("--c-rgb").trim() || color
        dots = Array.from({ length: Math.round((wide * high) / 620) }, () => ({
            x: Math.random() * wide,
            y: Math.random() * high,
            way: Math.random() * Math.PI * 2,
        }))
        if (phase === "done") {
            // A passed check keeps its light where it stood
            for (const point of [at, whirl]) {
                point.x *= across
                point.y *= down
            }
            place()
        } else wait()
        draw()
    }
    function move(seconds) {
        const { x, y } = whirl
        if (phase === "riding") {
            ridden += seconds
            // It wanders in wide bends and turns back before it reaches the edge
            turn += Math.sin(ridden * 1.3) * seconds * 1.6
            const speed = Math.min(1, ridden / 1.2) * reach * 0.85
            whirl.x += Math.cos(turn) * speed * seconds
            whirl.y += Math.sin(turn) * speed * seconds
            if (whirl.x < reach || whirl.x > wide - reach) turn = Math.PI - turn
            if (whirl.y < reach || whirl.y > high - reach) turn = -turn
            whirl.x = Math.max(reach, Math.min(wide - reach, whirl.x))
            whirl.y = Math.max(reach, Math.min(high - reach, whirl.y))
        }
        const spin = 1.9 * seconds
        for (const dot of dots) {
            const across = dot.x - x,
                down = dot.y - y
            if (across * across + down * down < reach * reach) {
                dot.x = whirl.x + across * Math.cos(spin) - down * Math.sin(spin)
                dot.y = whirl.y + across * Math.sin(spin) + down * Math.cos(spin)
            } else {
                dot.x = (dot.x + Math.cos(dot.way) * 34 * seconds + wide) % wide
                dot.y = (dot.y + Math.sin(dot.way) * 34 * seconds + high) % high
            }
        }
    }
    function draw() {
        paint.clearRect(0, 0, wide, high)
        paint.fillStyle = `rgb(${color} / 0.75)`
        for (const { x, y } of dots) paint.fillRect(x - 2, y - 2, 4, 4)
        // The whirl's edge shows only until it sets off
        const edge = phase === "waiting" ? 1 : phase === "riding" ? Math.max(0, 1 - ridden / 0.7) : 0
        if (edge) {
            paint.beginPath()
            paint.arc(whirl.x, whirl.y, reach, 0, Math.PI * 2)
            paint.lineWidth = 2
            paint.strokeStyle = `rgb(${color} / ${0.8 * edge})`
            paint.stroke()
        }
        // The light is a ring around the spark, clear of its glow
        paint.lineWidth = 5
        for (const [part, strong] of [
            [1, 0.25],
            [light, 1],
        ]) {
            paint.beginPath()
            paint.arc(at.x, at.y, ring, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * part)
            paint.strokeStyle = `rgb(255 230 168 / ${strong})`
            paint.stroke()
        }
    }
    function steer(seconds) {
        for (const key of pressed) {
            at.x += KEYS[key][0] * reach * 2.2 * seconds
            at.y += KEYS[key][1] * reach * 2.2 * seconds
        }
        if (held) {
            at.x += (held.x - at.x) * Math.min(1, seconds * 16)
            at.y += (held.y - at.y) * Math.min(1, seconds * 16)
        }
        at.x = Math.max(0, Math.min(wide, at.x))
        at.y = Math.max(0, Math.min(high, at.y))
        place()
    }
    function glow(seconds) {
        const inside = Math.hypot(at.x - whirl.x, at.y - whirl.y) < reach
        light += seconds / (inside ? FILL : -DRAIN)
        if (light >= 1) {
            phase = "done"
            light = 1
            river.classList.add("done")
            tell("Member role given", "good")
            other.firstElementChild.textContent = "Start over"
        } else if (light <= 0) {
            tries--
            tell(
                tries
                    ? `The spark went out. ${tries} ${tries === 1 ? "try" : "tries"} left`
                    : "No tries left. The next link comes in five minutes",
                "dry",
            )
            if (!tries) tries = TRIES
            wait()
        }
    }
    function step(time) {
        const seconds = Math.min(0.05, (time - last) / 1000)
        last = time
        if (phase === "riding") {
            steer(seconds)
            glow(seconds)
        }
        move(seconds)
        draw()
        // With less motion asked for, the dots move only while someone rides
        frame = near && phase !== "done" && (phase === "riding" || !still()) ? requestAnimationFrame(step) : 0
    }
    const run = () => {
        if (frame || phase === "done") return
        last = performance.now()
        frame = requestAnimationFrame(step)
    }
    const take = () => {
        if (phase !== "waiting") return
        phase = "riding"
        verdict.textContent = ""
        verdict.dataset.kind = ""
        run()
    }
    // A finger moves the spark from below, so it never covers it
    const follow = (event) => {
        const box = river.getBoundingClientRect()
        held = {
            x: event.clientX - box.left,
            y: event.clientY - box.top - (event.pointerType === "touch" ? 54 : 0),
        }
    }
    spark.addEventListener("pointerdown", (event) => {
        if (phase === "done") return
        spark.setPointerCapture(event.pointerId)
        follow(event)
        take()
    })
    // A mouse that took the spark keeps it without holding the button
    addEventListener("pointermove", (event) => {
        if (held) follow(event)
    })
    for (const end of ["pointerup", "pointercancel"])
        spark.addEventListener(end, (event) => {
            if (event.pointerType !== "mouse") held = null
        })
    spark.addEventListener("keydown", (event) => {
        if (!KEYS[event.key]) return
        event.preventDefault()
        held = null
        pressed.add(event.key)
        take()
    })
    spark.addEventListener("keyup", (event) => pressed.delete(event.key))
    spark.addEventListener("blur", () => pressed.clear())
    other.addEventListener("click", () => {
        if (phase !== "done") return tell("For an administrator of the server: !verify review k57example", "good")
        river.classList.remove("done")
        other.firstElementChild.textContent = askStaff
        tries = TRIES
        tell(task, "")
        wait()
        draw()
        if (!still()) run()
    })
    new ResizeObserver(() => {
        const box = river.getBoundingClientRect()
        if (box.width !== wide || box.height !== high) scatter()
    }).observe(river)
    new IntersectionObserver(([entry]) => {
        near = entry.isIntersecting
        if (near && !still()) run()
    }).observe(river)
}
