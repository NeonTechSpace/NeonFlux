// Where the footer has fewer columns than areas, only the first areas stand at the horizon. The current of every other one comes over the
// horizon too, runs down beside the lists above its own and bends to its name. The strands of the first row are plain CSS
import { pictureTexture, programs, smooth } from "./flux/gl.js"
import { isStill } from "./motion.js"

// The plane the strands of the first row lie on, as in foot.css: How far it leans back, how near the eye is and how long it is, in skies
const LEAN = (52 * Math.PI) / 180,
    EYE = 3,
    LONG = 2.9
/** How high above the first names the far end of that plane shows, in skies */
const RISE = 1.04
/** The numbers of one corner: The middle of its row, how far down that is, half the row's width and how far along the pattern, then the color
 *  with its strength, then which end of the row it is and how fast the pattern runs */
const CORNER = [4, 4, 2],
    FLOATS = 10

// Every point works out by itself where in its row it is. Between corners alone, rows of different widths would tear the threads
const sources = {
    falls: [
        `#version 300 es
layout(location=0) in vec4 row;layout(location=1) in vec4 tone;layout(location=2) in vec2 end;
uniform vec2 SIZE;uniform float T;out vec4 at;out vec4 c;
void main(){float x=row.x+abs(row.z)*end.x;at=vec4(x,row.x,row.z,row.w-T*end.y);c=tone;gl_Position=vec4(vec2(x,row.y)/SIZE*vec2(2.,-2.)+vec2(-1.,1.),0.,1.);}`,
        `#version 300 es
precision highp float;uniform sampler2D FLOW;in vec4 at;in vec4 c;out vec4 o;
void main(){float u=.5+.5*(at.x-at.y)/at.z;float a=texture(FLOW,vec2(u,at.w)).a*c.a*smoothstep(0.,.16,u)*smoothstep(1.,.84,u);o=vec4(c.rgb*a,a);}`,
    ],
}

/** Where the current of each area below the first row runs, in CSS pixels from the top left corner of the areas */
function findLanes(place) {
    const from = place.getBoundingClientRect(),
        areas = [...place.querySelectorAll("nav")].map((nav) => {
            const name = document.createRange()
            name.selectNodeContents(nav.querySelector("h2"))
            const { left, top } = nav.getBoundingClientRect(),
                // The boxes of the lists are as wide as their columns, the links and the name only as wide as their words
                words = [name, ...nav.querySelectorAll("a")].map((part) => part.getBoundingClientRect())
            return {
                left: left - from.left,
                top: top - from.top,
                right: Math.max(...words.map((box) => box.right)) - from.left,
                bottom: Math.max(...words.map((box) => box.bottom)) - from.top,
                color: getComputedStyle(nav)
                    .getPropertyValue("--c-rgb")
                    .split(" ")
                    .map((part) => part / 255),
            }
        })
    const lanes = []
    for (const [index, area] of areas.entries()) {
        const above = areas.filter(({ left, top }) => left === area.left && top < area.top - 1)
        if (!above.length) continue
        const start = Math.max(...above.map(({ right }) => right)),
            next = areas.find(({ left, top }) => top === areas[0].top && left > area.left),
            // On a folding phone the next column is on the other side of the fold
            end = Math.min(next?.left ?? from.width + 14, start + 150)
        lanes.push({ ...area, index, start, end, clear: Math.max(...above.map(({ bottom }) => bottom)) })
    }
    // The nearest one runs next to the words it bends under, so no two of them cross
    for (const lane of lanes) {
        const beside = lanes.filter(({ left }) => left === lane.left)
        lane.wide = (lane.end - lane.start) / beside.length
        lane.x = lane.start + lane.wide * (beside.indexOf(lane) + 0.5)
    }
    return lanes
}

/** The corners of one current, from far away on the ground to the name it belongs to */
function ribbon({ x, left, top, clear, wide, index, color }, { sky, side, strand, middle }) {
    const corners = [],
        width = Math.min(strand, wide * 2),
        turn = clear - 42,
        step = 4,
        pace = 1 / (27 + ((index * 5) % 9))
    const at = (y) => {
        if (y >= 0)
            return {
                x: x + (left + 34 - x) * smooth(turn, top + 10, y),
                scale: 1,
                light: 1 - smooth(top - 30, top + 4, y),
            }
        const back = (-y * EYE * sky) / (Math.cos(LEAN) * EYE * sky + y * Math.sin(LEAN)),
            scale = (EYE * sky) / (EYE * sky + back * Math.sin(LEAN))
        return {
            x: middle + (x - middle) * scale,
            scale,
            back,
            light: 1 - smooth(LONG * sky * 0.62, LONG * sky * 0.95, back),
        }
    }
    let way = 0
    for (let y = -Math.ceil((RISE * sky) / step) * step; y < top + 4 + step; y += step) {
        const here = at(y),
            lean = y > 0 ? Math.hypot(step, here.x - at(y - step).x) : step
        // The pattern looks shorter on the plane, and gets its full length back little by little
        way =
            y > 0 ? way + lean * (1 / Math.cos(LEAN) + (1 - 1 / Math.cos(LEAN)) * smooth(0, 90, y)) : -(here.back ?? 0)
        // A bend shows the current from its side, so it has to be wider there to look as wide
        const half = (width * here.scale * Math.min(1.35, lean / step)) / 2,
            light = here.light * 0.72
        for (const edge of [-1, 1])
            corners.push(
                here.x + side,
                y + RISE * sky,
                index % 2 ? -half : half,
                way / (2 * width),
                ...color,
                light,
                edge,
                pace,
            )
    }
    return corners
}

export function startFalls() {
    const place = document.querySelector(".foot-areas"),
        canvas = place.querySelector("canvas")
    let kit = null,
        strips = [],
        size = null,
        near = false,
        frame = 0,
        last = 0,
        time = 0

    const lay = () => {
        const lanes = findLanes(place)
        canvas.hidden = !lanes.length
        strips = []
        if (!lanes.length) return
        if (!kit) return void start()
        const { gl } = kit,
            { paddingTop, paddingLeft } = getComputedStyle(place.parentElement),
            density = Math.min(devicePixelRatio, 2),
            sky = parseFloat(paddingTop),
            side = parseFloat(paddingLeft),
            wide = place.clientWidth + 2 * side,
            high = Math.ceil(RISE * sky + Math.max(...lanes.map(({ top }) => top)) + 8)
        size = [wide, high]
        canvas.style.cssText = `left:${-side}px;top:${-RISE * sky}px;width:${wide}px;height:${high}px`
        canvas.width = Math.round(wide * density)
        canvas.height = Math.round(high * density)
        const strand = place.querySelector(".stream").offsetWidth,
            corners = lanes.map((lane) => ribbon(lane, { sky, side, strand, middle: place.clientWidth / 2 }))
        let first = 0
        for (const { length } of corners) {
            strips.push([first, length / FLOATS])
            first += length / FLOATS
        }
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(corners.flat()), gl.STATIC_DRAW)
        draw()
    }

    let starting = false
    const start = async () => {
        if (starting) return
        starting = true
        kit = await prepare(canvas).catch(() => null)
        starting = false
        if (kit) lay()
        wake()
    }

    const draw = () => {
        const { gl, u } = kit
        gl.viewport(0, 0, canvas.width, canvas.height)
        gl.clear(gl.COLOR_BUFFER_BIT)
        gl.uniform2f(u.SIZE, ...size)
        gl.uniform1f(u.T, time)
        for (const strip of strips) gl.drawArrays(gl.TRIANGLE_STRIP, ...strip)
    }

    /** The current is slow, so thirty pictures a second are enough */
    const run = (now) => {
        frame = 0
        if (!near || !strips.length || !kit || isStill() || document.hidden) return (last = 0)
        last ||= now
        if (now - last > 30) {
            time += Math.min(0.1, (now - last) / 1000)
            last = now
            draw()
        }
        wake()
    }
    const wake = () => {
        frame ||= requestAnimationFrame(run)
    }
    const sizes = new ResizeObserver(lay)
    new IntersectionObserver(
        ([entry]) => {
            near = entry.isIntersecting
            if (near) sizes.observe(place)
            wake()
        },
        { rootMargin: "300px 0px" },
    ).observe(place)
    new MutationObserver(wake).observe(document.documentElement, { attributeFilter: ["data-still"] })
    document.addEventListener("visibilitychange", wake)
    // A phone takes the graphics memory from a page that waits long in the background
    canvas.addEventListener("webglcontextlost", (event) => {
        event.preventDefault()
        kit = null
    })
    canvas.addEventListener("webglcontextrestored", lay)
}

/** Resolves to what draws the currents, or to null where the browser cannot */
async function prepare(canvas) {
    const gl = canvas.getContext("webgl2", {
        antialias: false,
        depth: false,
        stencil: false,
        powerPreference: "low-power",
    })
    if (!gl) return null
    const picture = new Image()
    picture.src = "/art/flow.webp"
    const [made] = await Promise.all([programs(gl, sources), picture.decode(), document.fonts.ready])
    if (!made) return null
    made.falls.use()
    pictureTexture(gl, picture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT)
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
    let from = 0
    for (const [i, count] of CORNER.entries()) {
        gl.enableVertexAttribArray(i)
        gl.vertexAttribPointer(i, count, gl.FLOAT, false, FLOATS * 4, from * 4)
        from += count
    }
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    return { gl, u: made.falls.u }
}
