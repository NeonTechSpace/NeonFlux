// The homepage's stage: One scroll opens the sealed box, and what is in it comes out and drifts around it on the current.
// From there down to the evening the page moves in steps, see steps.js
import { areaLight, followPage, measure } from "./home-current.js"
import { boxPose, boxSources, drawBox, EYE, portalFrame, wordsPicture } from "./flux/box.js"
import { mix, pictureTexture, smooth } from "./flux/gl.js"
import { pauseUnderMenu, startFlux } from "./flux/page.js"
import { BIRTH, birthAt, drawPortal, LEAVES, portalSources } from "./flux/portal.js"
import { drawDust, drawThing, fieldFor, float, lanes, thingSources } from "./flux/things.js"
import { isStill, remembered } from "./motion.js"
import { movedTo } from "./moved.js"
import { keepPlace } from "./place.js"
import { startSite } from "./site.js"
import { startSteps } from "./steps.js"

const $ = (id) => document.getElementById(id),
    root = document.documentElement
const links = [...$("things").querySelectorAll("a")],
    order = lanes(links.length),
    pin = $("pin"),
    stage = $("stage"),
    room = $("field"),
    claim = $("claim"),
    answer = $("answer")

const moved = movedTo(location.hash, links)
if (moved) location.replace(moved)

const things = links.map((link, i) => {
    const { wide, high, size, most, rgb } = link.dataset,
        long = Math.max(wide, high)
    link.dataset.still = link.style.cssText
    return {
        link,
        lane: order[i],
        size: Number(size),
        most: Number(most),
        wide: wide / long,
        high: high / long,
        tint: rgb.split(" ").map((part) => part / 255),
        near: 0,
        texture: null,
    }
})

/* ---------- pointing at a thing brings it forward ---------- */
let held = -1,
    opened = false
const hold = (next) => {
    if (next === held) return
    links[held]?.classList.remove("held")
    links[next]?.classList.add("held")
    held = next
    areaLight(things[next]?.tint)
}
/* ---------- where things are, read again only when a size changes ---------- */
const layout = { start: 0, evening: 0, travel: 1, high: 0, left: 0, top: 0, width: 0, height: 0, words: 0 }
const read = () => {
    const box = room.getBoundingClientRect(),
        stand = stage.getBoundingClientRect(),
        frame = pin.getBoundingClientRect(),
        talk = document.querySelector("#evening .window").getBoundingClientRect()
    Object.assign(layout, {
        start: frame.top + scrollY,
        travel: Math.max(1, frame.height - stand.height),
        // The window of the evening stands a little above the middle
        evening: Math.round(
            talk.top + scrollY - Math.max(24, Math.min((innerHeight - talk.height) / 2, innerHeight * 0.12)),
        ),
        high: stand.height,
        left: box.left,
        top: box.top - stand.top,
        width: box.width,
        height: box.height,
        words: claim.getBoundingClientRect().bottom - stand.top,
    })
    measure()
}
new ResizeObserver(read).observe($("nf"))
addEventListener("resize", read)
read()
/** The sealed box, the open box and the evening */
const stops = () => [layout.start, Math.round(layout.start + layout.travel), layout.evening]
const steps = startSteps({
    stops,
    active: () =>
        !isStill() &&
        !root.classList.contains("na") &&
        document.getElementById("fmb").getAttribute("aria-expanded") !== "true",
})
const showAll = () => !isStill() && steps.go(stops()[1])
for (const [i, link] of links.entries()) {
    link.addEventListener("pointerenter", (event) => event.pointerType !== "touch" && hold(i))
    link.addEventListener("pointerleave", (event) => event.pointerType !== "touch" && held === i && hold(-1))
    link.addEventListener("focus", () => {
        if (!link.matches(":focus-visible")) return
        hold(i)
        if (!opened) showAll()
    })
    link.addEventListener("blur", () => held === i && hold(-1))
    // A finger cannot point, so the first tap shows the name and the second one follows the link
    let byTouch = false
    link.addEventListener("pointerdown", (event) => (byTouch = event.pointerType === "touch"))
    link.addEventListener("click", (event) => {
        if (!byTouch || held === i) return
        event.preventDefault()
        hold(i)
    })
}
stage.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "touch" && !event.target.closest("a")) hold(-1)
})

/* ---------- a server's own bot, for people who may not use it: A closed glass box, and knocking does not help ---------- */
const KNOCKS = [
    "Nobody's letting you in by knocking",
    "Still private",
    "It really is just for its own server",
    "You've got persistence. Maybe run your own?",
]
let knocks = 0,
    shake = 0,
    locked = false
const showPrivate = () => {
    locked = location.hash === "#no-access"
    root.classList.toggle("na", locked)
    $("private").hidden = !locked
    $("box").setAttribute("aria-label", locked ? "Knock on the box" : "Open the box")
    $("answered").textContent = ""
}
addEventListener("hashchange", showPrivate)
showPrivate()
$("box").addEventListener("click", () => {
    if (!locked) return showAll()
    shake = 1
    $("answered").textContent = KNOCKS[knocks++ % KNOCKS.length]
})

/* ---------- one frame ---------- */
const LAMP = [0.62, 0.64, 1],
    BLUE = [0.43, 0.63, 1],
    VIOLET = [0.72, 0.5, 1]
let come = -1,
    pace = 0,
    clock = 0,
    alive = 0,
    looked = 0,
    spin = 0,
    hush = 0,
    born = -1,
    words = null
// One scroll opens the box all the way, in this many seconds, and the way back to the top closes it
const OPENS = 3.4,
    CLOSES = 1.8
const place = (box, [x, y, z]) => {
    const k = EYE / (EYE - z)
    return { x: box.x + x * k * box.scale, y: box.y - y * k * box.scale }
}

function paint({ gl, made, current, size, time, dt, passed, pointer, ripple, unit }) {
    const gone = scrollY - layout.start,
        top = gone < 0 ? -gone : Math.min(0, layout.travel - gone),
        onStage = top > -layout.high
    // The first bit of scrolling sets it off, and it plays to its end by itself instead of standing still half open. It waits for the
    // live box, and whoever arrives further down finds everything out already
    const ready = Boolean(made.front),
        wanted = !locked && gone > (come > 0 ? 6 : 24) ? 1 : 0
    $("box").toggleAttribute("data-open", wanted > 0)
    if (come < 0) come = wanted
    // The vortex turns open and the box comes out of it once, for whoever sees the top of the page as it opens. The vortex is ready first and
    // waits for the box. A scroll hurries both, and a slow machine does not draw it out
    if (born < 0) born = come > 0 || locked || gone > 24 ? BIRTH : 0
    else if (made.portal && born < BIRTH) born = Math.min(ready ? BIRTH : LEAVES, born + passed * (wanted ? 3 : 1))
    const birth = birthAt(born),
        whole = born >= BIRTH
    if (ready && whole && come !== wanted) {
        // Whoever is already on the way down gets to see it open too
        const hurry = 1 + 1.4 * smooth(100, 700, gone)
        pace = mix(pace, wanted ? hurry / OPENS : -1 / CLOSES, 1 - Math.exp(-dt * 5))
        come = Math.min(1, Math.max(0, come + pace * dt))
    } else pace = 0
    if (made.portal) alive += dt
    opened = come > 0.8
    const line = smooth(0.03, 0.15, come),
        said = smooth(0.48, 0.62, come)
    claim.style.cssText = `opacity:${1 - line};translate:0 ${-line * 26}px`
    answer.style.cssText = `opacity:${said};translate:0 ${(1 - said) * 26}px`
    if (!onStage) {
        followPage({ current, size, time, dt, pointer, ripple, unit, disc: null, glow: null, flows: 1 })
        return
    }
    const rect = { left: layout.left, top: top + layout.top, width: layout.width, height: layout.height },
        field = fieldFor(rect)
    const open = smooth(0.05, 0.42, come),
        seal = locked ? 0 : 1 - smooth(0.12, 0.44, come),
        light = locked ? 0.25 : smooth(0.02, 0.3, come),
        grow = smooth(0.2, 0.76, come),
        out = Math.min(1, Math.max(0, (come - 0.24) / 0.7)),
        back = smooth(0.16, 0.74, come)
    shake = Math.max(0, shake - dt * 1.6)
    const jolt = shake * shake * Math.sin(shake * 38) * 0.14
    const sway = alive,
        awake = smooth(0, 1.4, sway),
        shiftX = pointer.shiftX * awake,
        shiftY = pointer.shiftY * awake
    const box = {
        x: field.x + shiftX * 10,
        y: mix(rect.top + rect.height * 0.53, field.y, back),
        scale: mix(field.near, field.far, back),
    }
    const pose = boxPose({
        open,
        yaw: -0.52 + Math.sin(sway * 0.24) * 0.16 + shiftX * 0.34 + jolt - birth.turn * 1.7,
        pitch: mix(0.4, 0.44, back) - shiftY * 0.2 + jolt * 0.4 + birth.turn * 0.35,
    })
    const at = place(box, pose.mouth),
        mouth = { ...at, wide: box.scale * 1.7 }
    // Pointing at the box stirs the portal behind it
    const gaze =
        pointer.on * Math.exp(-(((pointer.x - box.x) ** 2 + (pointer.y - box.y) ** 2) / (box.scale * 1.5) ** 2))
    looked = mix(looked, gaze > 0.35 ? 1 : 0, 1 - Math.exp(-dt * (gaze > 0.35 ? 9 : 1.6)))
    spin += dt * (0.85 + looked * 0.9)
    // It shrinks to what the screen and the words above it leave, and widens as it fades. Its far end shines past a corner of the box: beside
    // it where the screen is wide, and above it where it is tall
    const high = (box.y - top - layout.words) / box.scale,
        open_ = birth.rim * (1 + smooth(0.02, 0.5, come) * 0.9),
        rest = field.tall ? [0.28, 0.66] : [0.5, 0.58],
        // The far end stays where it is while the eye moves, so the look goes deeper into one side of it or the other
        far = [
            rest[0] - shiftX * 0.3 + Math.sin(sway * 0.21) * 0.04,
            rest[1] + shiftY * 0.24 + Math.sin(sway * 0.17) * 0.03,
        ],
        // Never as far out as the edge, where the vortex would have no inside left to show
        within = Math.min(1, 0.86 / Math.hypot(...far))
    const funnel = {
        frame: portalFrame({
            yaw: Math.sin(sway * 0.21) * 0.07 + shiftX * 0.22,
            pitch: 0.1 + Math.sin(sway * 0.17) * 0.04 - shiftY * 0.16,
            roll: -0.16 + Math.sin(sway * 0.13) * 0.05,
        }),
        middle: [field.tall ? 0 : 0.2, 0.12, -0.35],
        rim: [
            Math.min(2.4, Math.max(1.6, (rect.width / 2 / box.scale) * 0.81)) * open_,
            Math.min(1.95, Math.max(1.5, high * 0.84)) * open_,
        ],
        axis: far.map((side) => side * within),
    }
    const portal = {
        funnel,
        surge: birth.surge,
        // It winds itself open
        flow: spin - 3 * (1 - birth.rim),
        strong: (locked ? 0.45 : 1 + looked * 0.2) * (1 - smooth(0.12, 0.46, come)),
        // The pointer is a magnet for its arms, counted in shares of the rim
        magnet: [
            (pointer.x - box.x) / box.scale / funnel.rim[0],
            (box.y - pointer.y) / box.scale / funnel.rim[1],
            pointer.on * awake,
        ],
    }
    hush = mix(hush, held < 0 || !opened ? 0 : 1, 1 - Math.exp(-dt * 6))
    // The world slows down for a closer look, so nothing drifts away from under the pointer
    clock += dt * mix(1, 0.04, hush)

    // Before the lid opens, a little of the light has already found its way out under the box
    const disc = {
        x: field.x,
        y: mix(box.y + box.scale * 1.12, field.y + box.scale * 0.5, back),
        rx: field.rx * 1.06,
        ry: field.ry * mix(0.62, 1.06, back),
        strong: mix(0.5, 1.25, grow) * (1 - hush * 0.35) * birth.here,
        grow: mix(0.3, 1, grow),
        a: BLUE,
        b: VIOLET,
    }
    followPage({
        current,
        size,
        time,
        dt,
        pointer,
        ripple,
        unit,
        disc,
        glow: { ...at, size: rect.height * 0.55, strong: light * mix(1, 0.62, back), color: LAMP },
        flows: smooth(0.55, 0.95, come),
        stars: 1 - smooth(0.35, 1, -top / layout.high),
    })

    const states = float({
        things,
        field,
        mouth,
        out,
        clock,
        time,
        pointer,
        inside: (i) => {
            const angle = i * 2.4 + time * 0.24,
                [x, y, z] = pose.inside(
                    Math.cos(angle) * 0.56,
                    -0.62 + ((i * 5) % 13) * 0.075 + Math.sin(time * 0.7 + i) * 0.03,
                    Math.sin(angle) * 0.56,
                )
            return { ...place(box, [x, y, z]), depth: z * 0.2, size: box.scale * 0.34 }
        },
    })
    const lamp = { ...at, far: rect.height * 0.42, strong: light }
    const show = (state) => {
        const thing = things[state.i]
        if (!thing.texture) return
        const long = Math.min(thing.most, state.size * (1 + thing.near * 0.34))
        drawThing(gl, made.thing, {
            texture: thing.texture,
            at: state,
            wide: long * thing.wide,
            high: long * thing.high,
            size,
            lamp,
            light: LAMP,
            tint: thing.tint,
            dim: hush * (1 - thing.near),
            near: thing.near,
        })
    }
    const swirl = (program) =>
        portal.strong > 0.004 &&
        birth.rim > 0.01 &&
        drawPortal(gl, program, { ...portal, view: box, size, time: alive })
    if (made.portal) swirl(made.portal)
    if (!ready) return
    root.classList.add("boxed")
    const closed = seal === 1 && open === 0
    const layer = (program, tight = false) =>
        born > LEAVES &&
        drawBox(gl, program, {
            view: box,
            size,
            pose,
            time: alive,
            seal,
            open,
            light,
            lamp: LAMP,
            fade: tight ? 1 : birth.here,
            words,
            tight,
            coat: birth.coat,
            away: birth.away,
            funnel,
        })
    states.sort((a, b) => a.depth - b.depth)
    for (const state of states) if (!state.boxed && state.depth < 0 && state.i !== held) show(state)
    layer(closed ? made.under : made.back)
    if (seal < 1) for (const state of states) if (state.boxed) show(state)
    layer(made.front, closed)
    swirl(made.drops)
    drawDust(gl, made.dust, { mouth, high: rect.height * 0.5, size, time, light: light * 0.9, density: size.density })
    for (const state of states) if (!state.boxed && state.depth >= 0 && state.i !== held) show(state)
    for (const state of states) {
        const thing = things[state.i]
        thing.near = mix(thing.near, state.i === held ? 1 : 0, 1 - Math.exp(-dt * 8))
        if (state.i === held && !state.boxed) show(state)
        const reach = Math.min(thing.most, state.size * (1 + thing.near * 0.34)),
            { style } = thing.link
        // In steps, so the page is not laid out again for every frame
        const box = `${Math.round((reach * thing.wide) / 6) * 6}px ${Math.round((reach * thing.high) / 6) * 6}px`
        if (thing.box !== box) {
            thing.box = box
            ;[style.width, style.height] = box.split(" ")
        }
        style.transform = `translate(${state.x - rect.left}px,${state.y - rect.top}px) translate(-50%,-50%)`
        style.zIndex = String(state.i === held ? 99 : Math.round(20 + state.depth * 18))
        // The name opens away from the box, or towards it where the screen ends
        const fromLeft = state.x - rect.left,
            outside = fromLeft < rect.width / 2,
            space = (outside ? fromLeft : rect.width - fromLeft) - reach / 2
        thing.link.toggleAttribute("data-left", space > 210 ? outside : !outside)
        thing.link.toggleAttribute("data-out", state.gone > 0.7)
    }
}

/* ---------- start ---------- */
let flux = null,
    lost = false,
    moves = false,
    pinned = pin.offsetHeight
/** Shows the page without its drawing, or with it again, and leaves the remembered choice alone */
function stand(still) {
    root.toggleAttribute("data-still", still)
    moveOrStand()
    showMotion()
}
async function start() {
    const lite = matchMedia("(pointer: coarse)").matches
    flux = await startFlux($("flux"), {
        early: portalSources(lite),
        sources: { ...boxSources(lite), ...thingSources },
        paint,
        // The things are only in the drawing, so without it the page shows their pictures until the browser gives the canvas back
        onLost() {
            lost = true
            moves = !isStill()
            for (const thing of things) thing.texture = null
            if (moves) stand(true)
        },
        onBack() {
            lost = false
            if (moves && remembered() !== "off") stand(false)
        },
        async setup(gl) {
            await document.fonts.load('700 104px "Bricolage"').catch(() => {})
            words = pictureTexture(gl, wordsPicture(), true)
            // The box is there first, and its things follow while nobody can see them yet
            for (const thing of things)
                void fetch(thing.link.dataset.art)
                    .then((answer) => answer.blob())
                    .then((blob) => createImageBitmap(blob))
                    .then((picture) => (thing.texture = pictureTexture(gl, picture)))
                    .catch(() => {})
        },
    })
    if (flux) pauseUnderMenu(flux)
    else stand(true)
}
function moveOrStand() {
    // The switch cannot bring back a drawing the browser took. The page moves again as soon as it can
    if (lost && !isStill()) {
        moves = true
        root.setAttribute("data-still", "")
    }
    // The stage is taller while it moves, and the reader stays where they were below it
    const grown = pin.offsetHeight - pinned
    if (scrollY > layout.start + pinned - 80) scrollBy({ top: grown, behavior: "instant" })
    read()
    if (isStill()) {
        flux?.pause(true)
        root.classList.remove("flows", "boxed")
        for (const thing of things) {
            thing.link.style.cssText = thing.link.dataset.still
            thing.box = null
        }
        claim.style.cssText = answer.style.cssText = ""
    } else if (flux) {
        flux.pause(false)
        root.classList.add("flows")
    } else void start()
    pinned = pin.offsetHeight
    steps.bind()
}
const { showMotion } = startSite({
    // Once the stage lets go, its things would pass behind the names in the bar, so the bar leaves with it
    covers: (y) => y < layout.start + pin.offsetHeight - innerHeight + 40,
    onMotion: moveOrStand,
})
keepPlace({ skip: () => !isStill() && scrollY < layout.start + layout.travel })
if (!isStill()) void start()

const below = new IntersectionObserver(
    (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        below.disconnect()
        void import("./evening.js").then(({ startEvening }) => startEvening($("evening")))
        void import("./proof.js").then(({ startProof }) => startProof($("proof")))
    },
    { rootMargin: "900px 0px" },
)
below.observe($("rest"))
