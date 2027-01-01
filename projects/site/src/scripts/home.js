// The homepage's stage: One scroll opens the sealed box, and what is in it comes out and drifts around it on the current.
// From there down to the evening the page moves in steps, see steps.js
import { areaLight, doorway, followPage, measure } from "./home-current.js"
import { boxArt, boxPictures, boxPose, boxSources, createSway, drawBox, wordsPicture } from "./flux/box.js"
import { drawFigure, figureAt, figureSources } from "./flux/figure.js"
import { createGrip } from "./flux/grip.js"
import { BIRTH, birthAt, createShape, doorAt, doorSources, drawDoor, LEAVES, openDoorAt } from "./flux/door.js"
import { mix, pictureTexture, smooth } from "./flux/gl.js"
import { pauseUnderMenu, startFlux } from "./flux/page.js"
import { EYE } from "./flux/space.js"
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
    answer = $("answer"),
    own = $("own"),
    button = $("box")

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
        // Painted with its lamp on, for a thing that has one, and how far that has come on
        lit: null,
        burn: 0,
    }
})
// The things that wait to be drawn with their lamps on. Their pictures are only asked for once somebody points at them
const lighting = []
const lightUp = (thing) => {
    const src = thing?.link.dataset.lit
    if (!src || thing.lit || thing.asked) return
    thing.asked = true
    fetch(src)
        .then((answer) => answer.blob())
        .then((blob) => createImageBitmap(blob))
        .then((picture) => lighting.push([thing, picture]))
        // Without it the thing only has the light around it, and the next time it is pointed at asks again
        .catch(() => (thing.asked = false))
}

/* ---------- pointing at a thing brings it forward ---------- */
let held = -1,
    opened = false
const hold = (next) => {
    if (next === held) return
    links[held]?.classList.remove("held")
    links[next]?.classList.add("held")
    held = next
    lightUp(things[next])
    areaLight(things[next]?.tint)
}
/* ---------- where things are, read again only when a size changes ---------- */
const layout = { start: 0, evening: 0, high: 0, left: 0, top: 0, width: 0, height: 0, words: 0 }
const read = () => {
    const box = room.getBoundingClientRect(),
        stand = stage.getBoundingClientRect(),
        frame = pin.getBoundingClientRect(),
        talk = document.querySelector("#evening .window").getBoundingClientRect()
    Object.assign(layout, {
        start: frame.top + scrollY,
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
/** Whether the box is open or about to be. A scroll at the top of the page opens and closes it and moves nothing else */
let unlocked = false
// Since when it is wanted open. The same move of a hand does not lead on right away from a box whose lid has not moved this far yet, for these
// milliseconds. A scroll never waits longer than that
let since = 0
const HOLDS = 700,
    MOVES = 0.15
const unlock = (open) => {
    if (open && !unlocked) since = performance.now()
    unlocked = open
}
const steps = startSteps({
    /** The box and the evening */
    stops: () => [layout.start, layout.evening],
    box: {
        isOpen: () => unlocked,
        opens: () => unlocked && (come >= MOVES || performance.now() - since > HOLDS),
        set: unlock,
    },
    active: () =>
        !isStill() &&
        !root.classList.contains("na") &&
        document.getElementById("fmb").getAttribute("aria-expanded") !== "true",
})
const showAll = () => {
    if (isStill()) return
    unlock(true)
    if (scrollY > layout.start + 2) steps.go(layout.start)
}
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
// How large the box is drawn, and how much room it has beside itself, both from the last frame
const reach = { scale: 100, room: 0.4 }
const grip = createGrip($("box"), {
    scale: () => reach.scale,
    room: () => reach.room,
    free: () => locked || !unlocked,
})
$("box").addEventListener("click", () => {
    // A box that was held and let go stays shut. Only a tap opens it
    if (grip.wasGrip()) return
    if (!locked) return showAll()
    // One knock shakes it until it stands still again. Quick ones do not start it over
    if (shake > 0) return
    shake = 1
    $("answered").textContent = KNOCKS[knocks++ % KNOCKS.length]
})

/* ---------- one frame ---------- */
const LAMP = [0.62, 0.64, 1],
    BLUE = [0.43, 0.63, 1],
    VIOLET = [0.72, 0.5, 1]
let come = -1,
    pace = 0,
    was = 0,
    clock = 0,
    alive = 0,
    hush = 0,
    // The door opens on every visit, unless somebody lands further down the page
    born = -1,
    shown = 0,
    cameThrough = false,
    words = null,
    // What the world in the box is painted on
    art = null,
    // The conductor and his companions, and the picture of the box behind the pane, which is only there for the opening
    crew = null,
    shape = null,
    // The conductor in the open box
    figure = null,
    // How many of its programs have drawn once, how long the liquid is still waited for, and how long a frame usually takes
    warm = 0,
    patience = 0.4,
    // For how long he has been waiting with the box in his mouth, and where he is in his breath
    waited = 0,
    breath = -Math.PI / 2,
    usual = 1 / 60
// Pictures of the things that wait for their turn on the graphics chip, and how many of them are not on it yet. The box waits for them before it
// opens, so whoever opens it finds everything in it already, but never for longer than this, in milliseconds
const arrived = [],
    PATIENCE = 2500
let missing = Infinity,
    asked = 0
const swing = createSway()
// How long the conductor keeps the box in his mouth at most while what the opening needs is not there yet, in seconds
const FILLS = 1.5
let answered = false
// How many units the place for a standing door is high. The still picture of it is made for the same
const DOOR_HIGH = 5.1
// One scroll opens the box all the way, in this many seconds, and the way back to the top closes it
const OPENS = 3.4,
    CLOSES = 1.8
const place = (box, [x, y, z]) => {
    const k = EYE / (EYE - z)
    return { x: box.x + x * k * box.scale, y: box.y - y * k * box.scale }
}

/**
 * The line of light the door opens from. It stands on the page before anything is drawn, exactly where the first picture of the door will be, so
 * whoever comes here for the first time sees at once that something is coming
 */
let lined = false
const doorLine = $("door-line")
function showLine() {
    if (isStill() || scrollY > layout.start + 24 || locked) return
    const field = fieldFor(layout),
        view = { x: layout.width / 2, y: layout.height * 0.53, scale: field.near },
        room = {
            side: (layout.width / 2 - 12) / view.scale,
            high: (layout.top + view.y - layout.words) / view.scale - 0.14,
        },
        { door } = doorAt({ birth: birthAt(0, { lined: true }), tall: field.tall, room }),
        [head, foot] = [1, -1].map((end) =>
            place(
                view,
                door.middle.map((side, i) => side + door.frame[3 + i] * door.pane[1] * end),
            ),
        ),
        long = Math.hypot(foot.x - head.x, foot.y - head.y)
    doorLine.style.cssText = `left:${(head.x + foot.x) / 2}px;top:${(head.y + foot.y) / 2}px;height:${long}px;rotate:${Math.atan2(head.x - foot.x, foot.y - head.y)}rad`
    doorLine.hidden = false
    lined = true
}
function hideLine() {
    if (doorLine.hidden || doorLine.dataset.gone !== undefined) return
    doorLine.dataset.gone = ""
    doorLine.addEventListener("transitionend", () => (doorLine.hidden = true), { once: true })
}

/** Draws the programs of the opening once where they will be, without any light, one with every frame. The first picture of a program is the
 *  slow one, because only then the graphics driver finishes it */
const WARM = 2
function warmUp({ gl, made, frame, body, box, tall, room }) {
    const birth = birthAt(BIRTH * 0.55),
        { door, from, grown } = doorAt({ birth, tall, room }),
        unseen = { ...frame, ...birth, door, light: 0, box: { q: body.pose.q, middle: from } }
    if (warm === 0)
        shape.take({
            view: box,
            from,
            grown,
            draw: (view, small) => drawBox(gl, made.shut, { ...body, from, view, size: small, tight: true }),
        })
    else {
        drawBox(gl, made.under, { ...body, view: box, from: undefined, fade: 0 })
        if (made.pull) drawDoor(gl, made.pull, unseen)
    }
    warm++
}

const throughDoor = document.querySelector("#fluxerly .doorway")
let lit = 0
/** The door in the part about Fluxerly, behind its conductor */
function standDoor({ gl, made, size, dt, pointer, from }) {
    const place = doorway(),
        y = place.top - from
    if (!made.pane || !crew) return
    // The drawing takes over from the picture long before anybody is there to see it change
    root.classList.add("doored")
    if (y > size.height || y + place.high < 0) return
    const past = Math.max(-1, Math.min(1, (y + place.high / 2) / size.height - 0.5))
    drawDoor(gl, made.pane, {
        // It turns with the pointer, and as the page goes by
        ...openDoorAt({ turned: pointer.shiftX * 0.34 + past * 0.3, tipped: -pointer.shiftY * 0.16 }),
        view: { x: place.left + place.wide / 2, y: y + place.high / 2, scale: place.high / DOOR_HIGH },
        size,
        crew,
        time: alive,
        // Every now and then he spits sparks into his water
        spit: (alive % 5.2) - 1.4,
        // It lights up for whoever is about to go through
        flash: (lit = mix(lit, throughDoor.matches(":hover, :focus-visible") ? 0.26 : 0, 1 - Math.exp(-dt * 9))),
    })
}

function paint({ gl, made, current, size, time, dt, passed, top: from, above, clip, pointer, ripple, unit }) {
    const gone = scrollY - layout.start,
        // Where the stage is on the screen, and then on the canvas
        stands = -gone,
        onStage = stands > -layout.high,
        top = stands + above
    // Whoever gets past it in another way, with the scrollbar or a link, finds it open when they come back
    if (gone > 24 && gone > was && !locked) unlocked = true
    was = gone
    const ready = Boolean(made.shut && made.under && words && art),
        // The lid needs a few more programs, which are ready a little later
        opens = ready && made.back && made.front && made.thing && made.dust,
        wanted = unlocked && !locked ? 1 : 0
    $("box").toggleAttribute("data-open", wanted > 0)
    if (come < 0) come = wanted
    // The door opens and the box comes through it once, for whoever sees the top of the page as it opens. A line of light stands there from the
    // start, see showLine, and the door opens as soon as it can be drawn. Until the box is ready and has drawn once unseen, so it never waits
    // for the graphics driver on its way, the conductor charges himself up for it. A click or a scroll hurries both, and the box still comes through
    // the door. A slow machine does not draw it out, and a single late frame does not make it jump
    usual += (passed - usual) * (passed > usual ? 0.06 : 0.4)
    const doorThere = Boolean(made.pane && shape && crew),
        // Everything for the opening is there too, or has been waited for long enough, so the box opens with the first scroll after it landed
        filled = (opens && missing <= 0) || waited > FILLS,
        set = ready && warm >= WARM && (filled || Boolean(wanted))
    let warming = false
    if (born < 0) born = come > 0 || locked ? BIRTH : 0
    // Whoever is past the stage already does not have to wait for it
    else if (!onStage && !ready) born = BIRTH
    else if (doorThere && born < BIRTH) {
        const to = born + Math.min(passed, Math.max(0.02, usual * 1.6)) * (wanted ? 1.7 : 1)
        born = Math.min(set || !onStage ? BIRTH : Math.max(born, LEAVES), to)
        if (born === LEAVES) waited += passed
        breath += passed * (wanted ? 5.4 : 3.2)
        // The first program of the box draws while the door is still a line, if it is there that early
        if (ready && warm < WARM) {
            patience -= passed
            warming = warm < 1 || Boolean(made.pull) || patience < 0
        }
    }
    // The things get onto the graphics chip one at a time, and never while the box comes in. Once somebody waits for them they hurry
    for (let n = wanted ? 4 : born >= BIRTH || born === LEAVES ? 1 : 0; n > 0 && arrived.length; n--) {
        const [thing, picture] = arrived.shift()
        if (thing) thing.texture = pictureTexture(gl, picture)
        else figure = pictureTexture(gl, picture)
        missing--
    }
    for (const [thing, picture] of lighting.splice(0)) thing.lit = pictureTexture(gl, picture)
    if (wanted && opens) asked ||= performance.now()
    const packed = missing <= 0 || performance.now() - asked > PATIENCE
    const whole = born >= BIRTH,
        birth = birthAt(born, { lined, charge: 1 - Math.exp(-waited / 0.45) })
    // Nobody misses it open: It waits for whoever scrolled past before it could, and opens as they come back
    const seen = onStage || come > 0.5
    // A box that cannot open yet at least answers
    if (wanted && whole && come === 0 && seen && !(opens && packed) && !answered) shake = 1
    answered = Boolean(wanted)
    if (opens && whole && come !== wanted && (!wanted || (packed && seen))) {
        // Whoever is already on the way down gets to see it open too
        const hurry = 1 + 1.4 * smooth(100, 700, gone)
        pace = mix(pace, wanted ? hurry / OPENS : -1 / CLOSES, 1 - Math.exp(-dt * 5))
        come = Math.min(1, Math.max(0, come + pace * dt))
    } else pace = 0
    if (ready || made.pane) alive += dt
    if (ready) shown += dt
    opened = come > 0.8
    const line = smooth(0.03, 0.15, come),
        said = smooth(0.48, 0.62, come)
    claim.style.cssText = `opacity:${1 - line};translate:0 ${-line * 26}px`
    answer.style.cssText = `opacity:${said};translate:0 ${(1 - said) * 26}px`
    own.style.cssText = `${answer.style.cssText};visibility:${said ? "visible" : "hidden"}`
    // An open box has nothing left to press, so the keyboard goes on to the link that stands above it now
    if (said && document.activeElement === button) own.focus({ preventScroll: true })
    if (button.inert !== said > 0) button.inert = said > 0
    if (!onStage) {
        followPage({
            current,
            size,
            time,
            dt,
            top: from,
            clip,
            pointer,
            ripple,
            unit,
            disc: null,
            glow: null,
            flows: 1,
        })
        standDoor({ gl, made, size, dt, pointer, from })
        return
    }
    const rect = { left: layout.left, top: top + layout.top, width: layout.width, height: layout.height },
        field = fieldFor(rect)
    const open = smooth(0.05, 0.42, come),
        // The sides turn to glass from the moment the lid lifts
        seal = locked ? 0 : 1 - smooth(0.05, 0.4, come),
        light = locked ? 0.25 : smooth(0.02, 0.3, come),
        grow = smooth(0.2, 0.76, come),
        out = Math.min(1, Math.max(0, (come - 0.24) / 0.7)),
        back = smooth(0.16, 0.74, come)
    shake = Math.max(0, shake - dt * 1.6)
    const jolt = shake * shake * Math.sin(shake * 38) * 0.14
    const awake = smooth(0, 1.4, alive),
        shiftX = pointer.shiftX * awake,
        shiftY = pointer.shiftY * awake
    // Whoever takes the closed box moves it, and the lid only opens for a box in its place
    const hand = grip.step(dt),
        taken = locked ? 1 : 1 - open
    const box = {
        x: field.x + shiftX * 10 + hand.x * taken * reach.scale,
        y: mix(rect.top + rect.height * 0.53, field.y, back),
        scale: mix(field.near, field.far, back),
    }
    reach.scale = box.scale
    // A corner of the turned box reaches one and a half units out
    reach.room = (rect.width / 2 - 10) / box.scale - 1.5
    const yaw = -0.52 + Math.sin(alive * 0.24) * 0.16 + shiftX * 0.34 + jolt + hand.turn * taken - birth.turn * 1.1,
        tip = jolt * 0.4 - shiftY * 0.2 - hand.dip * taken
    const pose = boxPose({
        open,
        yaw,
        pitch: mix(0.4, 0.44, back) + tip,
    })
    const at = place(box, pose.mouth),
        mouth = { ...at, wide: box.scale * 1.7 }
    hush = mix(hush, held < 0 || !opened ? 0 : 1, 1 - Math.exp(-dt * 6))
    // The world slows down for a closer look, so nothing drifts away from under the pointer
    clock += dt * mix(1, 0.04, hush)

    // Before the lid opens, a little of the light has already found its way out under the box
    const disc = {
        // It stays under a box that is moved, and gets weaker while the box is lifted
        x: field.x + hand.x * taken * box.scale,
        y: mix(box.y + box.scale * 1.12, field.y + box.scale * 0.5, back),
        rx: field.rx * 1.06,
        ry: field.ry * mix(0.62, 1.06, back),
        strong: mix(0.5, 1.25, grow) * (1 - hush * 0.35) * birth.here * (1 - Math.max(0, hand.y) * taken * 0.7),
        grow: mix(0.3, 1, grow),
        a: BLUE,
        b: VIOLET,
    }
    followPage({
        current,
        size,
        time,
        dt,
        top: from,
        clip,
        pointer,
        ripple,
        unit,
        disc,
        glow: { ...at, size: rect.height * 0.55, strong: light * mix(1, 0.62, back), color: LAMP },
        flows: smooth(0.55, 0.95, come),
        stars: 1 - smooth(0.35, 1, -stands / layout.high),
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
        if (!thing.texture || !made.thing) return
        const long = Math.min(thing.most, state.size * (1 + thing.near * 0.34))
        drawThing(gl, made.thing, {
            texture: thing.texture,
            lit: thing.lit,
            burn: thing.burn,
            at: state,
            wide: long * thing.wide,
            high: long * thing.high,
            size,
            lamp,
            light: LAMP,
            tint: thing.tint,
            dim: hush * (1 - thing.near),
            near: thing.near,
            time,
        })
    }
    const room = { side: (rect.width / 2 - 12) / box.scale, high: (box.y - top - layout.words) / box.scale - 0.14 },
        {
            door,
            from: flown,
            arrives,
            grown,
        } = doorAt({
            birth,
            tall: field.tall,
            room,
            // It turns with the pointer, and a little by itself, so one sees how deep the place behind it is
            turned: shiftX * 0.26 + Math.sin(alive * 0.8) * 0.05 * awake,
            tipped: -shiftY * 0.18,
        })
    // Lifted, it leaves its shadow on the ground
    const away = [flown[0], flown[1] + hand.y * taken, flown[2]]
    // Its water knows only where it is and how it turns
    const sway = swing(dt, {
        at: [box.x / box.scale + away[0], (top - box.y) / box.scale + away[1], away[2]],
        yaw,
        tip,
        q: pose.q,
    })
    const passing = !whole && born > 0 && made.pane && shape && crew,
        body = { size, pose, time: alive, seal, open, light, lamp: LAMP, words, art, from: away, sway },
        frame = { view: box, size, door, box: { q: pose.q, middle: away }, time: alive, breath, ...birth }
    if (passing) {
        // The pane blurs a small picture of the box, which leaves out nothing yet
        const draw = (view, small) =>
            ready && born > LEAVES && drawBox(gl, made.shut, { ...body, view, size: small, tight: true })
        cameThrough = true
        hideLine()
        drawDoor(gl, made.pane, {
            ...frame,
            crew,
            shape: shape.take({ view: box, from: away, grown, draw }),
        })
    } else if (whole && shape) {
        shape.end()
        shape = null
    }
    if (warming) warmUp({ gl, made, frame, body, box, tall: field.tall, room })
    if (!ready) return
    root.classList.add("boxed")
    const closed = seal === 1 && open === 0,
        // The private box is empty of him
        conductor = figure && made.figure && !closed && !locked ? figureAt({ pose, pointer, time: alive }) : null
    const layer = (program, tight = false) =>
        program &&
        // Until it is at the door it is only in the picture behind the pane
        arrives &&
        drawBox(gl, program, {
            ...body,
            view: box,
            // Its shadow waits for it in its place
            from: tight ? away : undefined,
            fade: (tight ? 1 : birth.here) * (cameThrough ? 1 : smooth(0, 0.35, shown)),
            tight,
            door: passing ? door : undefined,
            face: conductor ? [conductor.x, conductor.y, ...conductor.half] : undefined,
        })
    states.sort((a, b) => a.depth - b.depth)
    for (const state of states) if (!state.boxed && state.depth < 0 && state.i !== held) show(state)
    layer(closed ? made.under : made.back)
    // What is still in the box is behind the conductor or before him. All of it lies there from the first gap under the lid on
    const inBox = (before) => states.forEach((state) => state.boxed && state.depth > 0 === before && show(state))
    if (!closed) {
        inBox(false)
        if (conductor)
            drawFigure(gl, made.figure, {
                texture: figure,
                view: box,
                size,
                state: conductor,
                time: alive,
                lamp: light,
                dim: hush,
            })
        inBox(true)
    }
    layer(closed ? made.shut : made.front, closed)
    if (passing && arrives && made.pull) drawDoor(gl, made.pull, frame)
    if (made.dust)
        drawDust(gl, made.dust, {
            mouth,
            high: rect.height * 0.5,
            size,
            time,
            light: light * 0.9,
            density: size.density,
        })
    for (const state of states) if (!state.boxed && state.depth >= 0 && state.i !== held) show(state)
    for (const state of states) {
        const thing = things[state.i]
        thing.near = mix(thing.near, state.i === held ? 1 : 0, 1 - Math.exp(-dt * 8))
        thing.burn = mix(thing.burn, state.i === held && thing.lit ? 1 : 0, 1 - Math.exp(-dt * 8))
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
        // The name opens away from the box, or towards it where the screen ends. Its side is settled before it shows, for the size the
        // thing has then, and stays until it is gone again, so it never jumps over
        if (state.i !== held && thing.near < 0.02) {
            const fromLeft = state.x - rect.left,
                outside = fromLeft < rect.width / 2,
                space = (outside ? fromLeft : rect.width - fromLeft) - Math.min(thing.most, state.size * 1.34) / 2
            thing.link.toggleAttribute("data-left", space > 210 ? outside : !outside)
        }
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
const lite = matchMedia("(pointer: coarse)").matches
/** The pictures of the opening. They are on their way while the first graphics program is still being made */
let pictures = null
const askForPictures = () =>
    (pictures ??= {
        crew: fetch("/art/conductor.webp", { signal: AbortSignal.timeout(6000) })
            .then((answer) => answer.blob())
            .then((blob) => createImageBitmap(blob)),
        box: boxPictures(lite),
    })
/** What stands behind the door. Without its picture there is no door, and the box is simply there */
async function fillDoor(gl) {
    const picture = await askForPictures().crew.catch(() => null)
    if (picture) crew = pictureTexture(gl, picture)
    if (picture && born < BIRTH) shape = createShape(gl)
    else born = BIRTH
}
/** The words on the box, and then its things, while nobody can see them yet */
async function fillBox(gl) {
    await document.fonts.load('700 104px "Bricolage"').catch(() => {})
    words = pictureTexture(gl, wordsPicture(), true)
    try {
        art = boxArt(gl, await askForPictures().box)
    } catch (error) {
        // Without its world there is no box to show, and the page stands as it does without a canvas
        if (!gl.isContextLost()) {
            console.warn("The box could not get its pictures", error)
            stand(true)
        }
        return
    }
    missing = things.length + 1
    const fill = (thing, src) =>
        fetch(src)
            .then((answer) => answer.blob())
            .then((blob) => createImageBitmap(blob))
            .then((picture) => arrived.push([thing, picture]))
            // The box does not wait for a picture that never comes
            .catch(() => missing--)
    void fill(null, "/art/figure.avif")
    for (const thing of things) void fill(thing, thing.link.dataset.art)
}
async function start() {
    showLine()
    // It gets onto the screen before the graphics programs take all the time there is
    if (lined && !document.hidden) await new Promise((next) => requestAnimationFrame(() => requestAnimationFrame(next)))
    const asked = askForPictures(),
        box = boxSources(lite)
    // Whoever needs them hears of a failure, and nobody else has to
    for (const one of [asked.crew, asked.box]) one.catch(() => {})
    flux = await startFlux($("flux"), {
        // The way between the box and the evening moves in the same frame as the drawing
        before: steps.move,
        // While the door only waits for the box, the box has to get ready
        busy: () => born > 0 && born < BIRTH && born !== LEAVES,
        onMissing(name) {
            // Without its door the box is simply there, and without the box the page stands as it does without a canvas
            if (name === "pane") born = BIRTH
            else if (name !== "pull" && name !== "figure") stand(true)
        },
        settled: () => born !== 0,
        // In the order the page needs them. The door comes first, and stands open once more further down
        sources: { pane: doorSources.pane, shut: box.shut, under: box.under, pull: doorSources.pull(lite) },
        later: { back: box.back, front: box.front, ...thingSources, ...figureSources },
        paint,
        // The things are only in the drawing, so without it the page shows their pictures until the browser gives the canvas back
        onLost() {
            lost = true
            moves = !isStill()
            for (const thing of things) {
                thing.texture = thing.lit = null
                thing.asked = false
            }
            lighting.length = 0
            crew = shape = words = art = figure = null
            arrived.length = 0
            missing = Infinity
            // They are gone with the graphics chip, and asked for again when it is back
            pictures = null
            warm = 0
            root.classList.remove("doored")
            born = BIRTH
            if (moves) stand(true)
        },
        onBack() {
            lost = false
            if (moves && remembered() !== "off") stand(false)
        },
        setup(gl) {
            void fillDoor(gl)
            void fillBox(gl)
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
    // The stage may be as high as before or not, and the reader stays where they were below it
    const grown = pin.offsetHeight - pinned
    if (scrollY > layout.start + pinned - 80) scrollBy({ top: grown, behavior: "instant" })
    read()
    if (isStill()) {
        steps.halt()
        flux?.pause(true)
        root.classList.remove("flows", "boxed")
        for (const thing of things) {
            thing.link.style.cssText = thing.link.dataset.still
            thing.box = null
        }
        claim.style.cssText = answer.style.cssText = own.style.cssText = ""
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
keepPlace({ skip: () => !isStill() && scrollY <= layout.start + 2 })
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
