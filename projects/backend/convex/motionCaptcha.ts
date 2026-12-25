import {
    MOTION_CAPTCHA_CANVAS,
    MOTION_CAPTCHA_COLORS,
    MOTION_CAPTCHA_FPS,
    MOTION_CAPTCHA_GRID,
    MOTION_CAPTCHA_LOOP,
    MOTION_CAPTCHA_RGB,
    MOTION_CAPTCHA_STEPS,
    SPARK_CHECK_MS,
    SPARK_FIRST_LIGHT,
    SPARK_MAX_SAMPLE_GAP,
    SPARK_MAX_SPEED,
    SPARK_RIDE_MS,
    SPARK_START,
    WHIRL_RADIUS,
    encodeMotionFrames,
    motionDotPixels,
    type MotionPoint,
    type SparkSample,
} from "@neonflux/contracts/motion-captcha"

/** Dots in the field on average. About sixteen of them ride in the whirl */
export const MOTION_CAPTCHA_DOTS = 380
/** How far the spark's middle may be from the whirl's, which is where the bright core of the spark reaches over the edge */
export const SPARK_TOLERANCE = 28
/** Seconds inside that fill the light from nothing, and seconds outside that empty a full one */
export const SPARK_FILL = 12,
    SPARK_DRAIN = 2.2
/** How much of the ride's motion is handed out past the last checked moment */
export const SPARK_LEAD_MS = 1500
/** How far a ride may fall behind the backend's clock over all its pauses */
export const SPARK_LAG_MS = 20000
export const MOTION_CAPTCHA_PALETTE = MOTION_CAPTCHA_RGB.flat()
const FRAME = 1 / MOTION_CAPTCHA_FPS,
    RIDE_FRAMES = Math.ceil((SPARK_RIDE_MS / 1000) * MOTION_CAPTCHA_FPS) + 1

/** The most the spark itself lights up, in square grid units: Its core at full size and the ring around it */
export const SPARK_LIT_AREA = 168
export const MOTION_CAPTCHA_ZOOM_STEPS = [
    100, 110, 115, 120, 125, 130, 133, 140, 150, 160, 170, 175, 180, 190, 200, 220, 240, 250, 260, 280, 300, 400, 500,
].map((percent) => {
    const unit = ((MOTION_CAPTCHA_CANVAS / MOTION_CAPTCHA_GRID) * percent) / 100,
        size = motionDotPixels(unit),
        // Cells a window reaches into, with a dot that is only partly in it
        cells = (pixels: number) => Math.min(MOTION_CAPTCHA_GRID, Math.ceil((pixels + size) / unit) + 1)
    return {
        zoom: percent / 100,
        columns: cells(342),
        rows: cells(257),
        size,
        budget: Math.floor((0.25 * 341 * 256 - 2 * SPARK_LIT_AREA * unit ** 2) / size ** 2),
    }
})
const GUARD_CELL = 4,
    GUARD_CELLS = MOTION_CAPTCHA_GRID / GUARD_CELL
/**
 * The windows the flash guard counts dots in, on a grid of four units. Each is large enough to hold any window of its zoom step wherever that
 * lies, so its count is an upper bound. A step whose window lies inside a lower step's with no larger budget is covered by that one
 */
export const MOTION_CAPTCHA_FLASH_GUARD = MOTION_CAPTCHA_ZOOM_STEPS.filter((step, index, steps) =>
    steps
        .slice(0, index)
        .every((lower) => lower.budget > step.budget && lower.columns >= step.columns && lower.rows >= step.rows),
).map((step) => ({
    ...step,
    width: Math.min(GUARD_CELLS, Math.ceil((step.columns + GUARD_CELL - 1) / GUARD_CELL)),
    height: Math.min(GUARD_CELLS, Math.ceil((step.rows + GUARD_CELL - 1) / GUARD_CELL)),
}))

const mix = (value: number) => {
    value = Math.imul(value ^ (value >>> 16), 0x85ebca6b)
    value = Math.imul(value ^ (value >>> 13), 0xc2b2ae35)
    return (value ^ (value >>> 16)) | 0
}
/** sfc32 from a private 128-bit seed, so everything regenerates exactly. Each use reads a stream of its own */
export function motionRandom(seed: string, stream = 0): () => number {
    if (!/^[0-9a-f]{32}$/.test(seed)) throw new Error("Invalid motion seed")
    const words = [0, 8, 16, 24].map((offset) => parseInt(seed.slice(offset, offset + 8), 16))
    let a = mix(words[0]! + 0x9e3779b9 + Math.imul(stream, 0x6d2b79f5)),
        b = mix(words[1]! ^ a),
        c = mix(words[2]! ^ b),
        d = mix(words[3]! ^ c)
    const next = () => {
        const t = (((a + b) | 0) + d) | 0
        d = (d + 1) | 0
        a = b ^ (b >>> 9)
        b = (c + (c << 3)) | 0
        c = (((c << 21) | (c >>> 11)) + t) | 0
        return (t >>> 0) / 4294967296
    }
    for (let i = 0; i < 16; i++) next()
    return next
}
function sample(random: () => number) {
    const value = random()
    if (!Number.isFinite(value) || value < 0 || value >= 1) throw new Error("Invalid server randomness")
    return value
}
export function createMotionCaptcha(random: () => number = Math.random) {
    return {
        motionSeed: Array.from({ length: 4 }, () =>
            Math.floor(sample(random) * 2 ** 32)
                .toString(16)
                .padStart(8, "0"),
        ).join(""),
    }
}

/** A dot of the calm water circles slowly around a place of its own. One of the whirl keeps its place in it */
type Dot = { x: number; y: number; color: number; swing: number; turn: number; phase: number }
export type MotionField = { water: Dot[]; whirl: Dot[]; spin: number }
const TAU = Math.PI * 2
const SHARE = (Math.PI * WHIRL_RADIUS ** 2) / MOTION_CAPTCHA_GRID ** 2
/** Turns of the whirl in one loop of the waiting field, a whole number so the loop has no seam */
const WHIRL_TURNS = 2
/**
 * The dots of a challenge. Both layers are Poisson fields of the same density, one filling the square and one the whirl, which covers
 * the water under it. So every single frame is a uniform Poisson field wherever the whirl is, and holds nothing about its place
 */
export function motionField(seed: string, draw = 0): MotionField {
    const random = motionRandom(seed, 1000 + draw)
    const poisson = (mean: number) => {
        let count = -1
        for (let sum = 0; sum <= mean; count++) sum -= Math.log(1 - random())
        return count
    }
    const color = () => Math.floor(random() * MOTION_CAPTCHA_COLORS)
    return {
        water: Array.from({ length: poisson(MOTION_CAPTCHA_DOTS) }, () => {
            const laps = random() < 0.5 ? 1 : 2,
                speed = 7 + random() * 13
            return {
                x: random() * MOTION_CAPTCHA_GRID,
                y: random() * MOTION_CAPTCHA_GRID,
                color: color(),
                swing: (speed * MOTION_CAPTCHA_LOOP * FRAME) / (TAU * laps),
                turn: laps * (random() < 0.5 ? -1 : 1),
                phase: random() * TAU,
            }
        }),
        whirl: Array.from({ length: poisson(MOTION_CAPTCHA_DOTS * SHARE) }, () => {
            const angle = random() * TAU,
                far = WHIRL_RADIUS * Math.sqrt(random())
            return { x: 0, y: 0, color: color(), swing: far, turn: 0, phase: angle }
        }),
        spin: random() < 0.5 ? -WHIRL_TURNS : WHIRL_TURNS,
    }
}
const wrap = (value: number) => ((value % MOTION_CAPTCHA_GRID) + MOTION_CAPTCHA_GRID) % MOTION_CAPTCHA_GRID
const quarter = (value: number) =>
    (Math.floor(value * MOTION_CAPTCHA_STEPS) % (MOTION_CAPTCHA_GRID * MOTION_CAPTCHA_STEPS)) / MOTION_CAPTCHA_STEPS
/** The visible dots of one frame. `beat` counts frames of the loop and goes on through a ride */
export function fieldFrame(field: MotionField, beat: number, whirl: { x: number; y: number }): MotionPoint[] {
    const lap = (TAU * beat) / MOTION_CAPTCHA_LOOP,
        frame: MotionPoint[] = []
    for (const dot of field.water) {
        const x = wrap(dot.x + dot.swing * Math.cos(dot.phase + dot.turn * lap)),
            y = wrap(dot.y + dot.swing * Math.sin(dot.phase + dot.turn * lap))
        if ((x - whirl.x) ** 2 + (y - whirl.y) ** 2 >= WHIRL_RADIUS ** 2)
            frame.push({ x: quarter(x), y: quarter(y), color: dot.color })
    }
    for (const dot of field.whirl)
        frame.push({
            x: quarter(whirl.x + dot.swing * Math.cos(dot.phase + field.spin * lap)),
            y: quarter(whirl.y + dot.swing * Math.sin(dot.phase + field.spin * lap)),
            color: dot.color,
        })
    return frame
}
/** Sent sorted by place, so the order of the dots says nothing about their layer */
const encoded = (frames: MotionPoint[][]) =>
    encodeMotionFrames(frames.map((frame) => frame.sort((a, b) => a.y - b.y || a.x - b.x || a.color - b.color)))

/** Where the whirl's middle is in every frame of a ride */
export type WhirlWay = { x: Float64Array; y: Float64Array }
const WAY_MARGIN = 36,
    WAY_SLOW = 20,
    WAY_FAST = 54,
    WAY_TURN = 5.2,
    WAY_GATHER = 2.4
/** A whirl on its way: Where it is, where it heads, and the turn and pace it is taking up for the next moment */
export type Whirl = {
    x: number
    y: number
    heading: number
    turning: number
    speed: number
    left: number
    turn: number
    pace: number
}
export const restingWhirl = (random: () => number): Whirl => ({
    ...SPARK_START,
    heading: random() * TAU,
    turning: 0,
    speed: 0,
    left: 0,
    turn: 0,
    pace: 0,
})
/** Moves a whirl by one frame. It gathers speed at first, then speeds up, slows down and turns about every three quarters of a second */
export function moveWhirl(whirl: Whirl, frame: number, random: () => number) {
    if (whirl.left <= 0) {
        whirl.left = 0.45 + random() * 0.65
        whirl.turn = (random() * 2 - 1) * WAY_TURN
        whirl.pace = WAY_SLOW + random() * (WAY_FAST - WAY_SLOW)
    }
    whirl.left -= FRAME
    whirl.turning += ((whirl.turn - whirl.turning) * FRAME) / 0.12
    whirl.speed += ((whirl.pace - whirl.speed) * FRAME) / 0.25
    const far = MOTION_CAPTCHA_GRID - WAY_MARGIN,
        aheadX = whirl.x + Math.cos(whirl.heading) * 22,
        aheadY = whirl.y + Math.sin(whirl.heading) * 22
    if (Math.min(aheadX, aheadY) < WAY_MARGIN || Math.max(aheadX, aheadY) > far) {
        // Near the edge it turns back towards the middle
        const home = Math.atan2(SPARK_START.y - whirl.y, SPARK_START.x - whirl.x) - whirl.heading
        whirl.turning += ((Math.sign(Math.sin(home)) * 5 - whirl.turning) * FRAME) / 0.08
    }
    whirl.heading += whirl.turning * FRAME
    const step = whirl.speed * Math.min(1, (frame * FRAME) / WAY_GATHER) * FRAME,
        keep = (value: number) => Math.max(WAY_MARGIN - 2, Math.min(far + 2, value))
    whirl.x = keep(whirl.x + Math.cos(whirl.heading) * step)
    whirl.y = keep(whirl.y + Math.sin(whirl.heading) * step)
}
export function whirlWay(seed: string, attempt: number, draw = 0): WhirlWay {
    const random = motionRandom(seed, 1 + attempt * 64 + draw),
        way = { x: new Float64Array(RIDE_FRAMES), y: new Float64Array(RIDE_FRAMES) },
        whirl = restingWhirl(random)
    for (let frame = 0; frame < RIDE_FRAMES; frame++) {
        way.x[frame] = whirl.x
        way.y[frame] = whirl.y
        moveWhirl(whirl, frame, random)
    }
    return way
}
export function whirlAt(way: WhirlWay, ms: number) {
    const at = Math.max(0, Math.min(RIDE_FRAMES - 1, (ms / 1000) * MOTION_CAPTCHA_FPS)),
        before = Math.min(RIDE_FRAMES - 2, Math.floor(at)),
        part = at - before
    return {
        x: way.x[before]! + (way.x[before + 1]! - way.x[before]!) * part,
        y: way.y[before]! + (way.y[before + 1]! - way.y[before]!) * part,
    }
}
/** The light after some time inside or outside the whirl */
const glow = (light: number, inside: boolean, ms: number) => light + ms / 1000 / (inside ? SPARK_FILL : -SPARK_DRAIN)

/** For every guarded zoom step, the most dots the two busiest frames hold together in one window */
export function motionFlashPeaks(
    frames: readonly (readonly { x: number; y: number }[])[],
    guard = MOTION_CAPTCHA_FLASH_GUARD,
): number[] {
    const line = GUARD_CELLS + 1,
        table = new Int32Array(line * line),
        steps = guard.map(({ width, height }) => {
            const across = GUARD_CELLS - width + 1,
                down = GUARD_CELLS - height + 1
            return {
                width,
                height,
                across,
                down,
                first: new Uint16Array(across * down),
                second: new Uint16Array(across * down),
            }
        })
    for (const frame of frames) {
        table.fill(0)
        for (const { x, y } of frame)
            table[(Math.floor(y / GUARD_CELL) + 1) * line + Math.floor(x / GUARD_CELL) + 1]! += 1
        for (let y = 1; y < line; y++)
            for (let x = 1, row = 0; x < line; x++) {
                row += table[y * line + x]!
                table[y * line + x] = table[(y - 1) * line + x]! + row
            }
        for (const { width, height, across, down, first, second } of steps)
            for (let y = 0, at = 0; y < down; y++) {
                const top = y * line,
                    bottom = top + height * line
                for (let x = 0; x < across; x++, at++) {
                    const sum =
                        table[bottom + x + width]! - table[top + x + width]! - table[bottom + x]! + table[top + x]!
                    if (sum <= second[at]!) continue
                    if (sum > first[at]!) {
                        second[at] = first[at]!
                        first[at] = sum
                    } else second[at] = sum
                }
            }
    }
    return steps.map(({ first, second }) => first.reduce((peak, value, at) => Math.max(peak, value + second[at]!), 0))
}
function passesFlashGuard(frames: readonly (readonly { x: number; y: number }[])[], share = 1) {
    // Two whole frames never reach the budgets of the low zoom steps, so only the others are counted
    const most = 2 * frames.reduce((sum, frame) => Math.max(sum, frame.length), 0),
        guard = MOTION_CAPTCHA_FLASH_GUARD.filter((step) => step.budget * share < most)
    return motionFlashPeaks(frames, guard).every((peak, index) => peak <= guard[index]!.budget * share)
}

// Matches the canvas with scale in device pixels per grid unit: Each square around a dot snaps its top-left corner with
// Math.round, is motionDotPixels wide, fills [left, right) by [top, bottom) clipped to the canvas and paints in payload order
export function rasterizeMotionFrame(
    frame: readonly MotionPoint[],
    scale: number,
): { width: number; height: number; pixels: Uint8Array } {
    if (!Number.isFinite(scale) || scale <= 0 || scale > 16) throw new Error("Invalid motion scale")
    const width = Math.round(MOTION_CAPTCHA_GRID * scale),
        height = width,
        pixels = new Uint8Array(width * height),
        dot = motionDotPixels(scale)
    const span = (center: number) => {
        const start = Math.round(center * scale - dot / 2)
        return [Math.max(0, start), Math.min(width, start + dot)] as const
    }
    for (const { x, y, color } of frame) {
        const [left, right] = span(x),
            [top, bottom] = span(y)
        for (let row = top; row < bottom; row++) pixels.fill(color + 1, row * width + left, row * width + right)
    }
    return { width, height, pixels }
}

/**
 * The field that waits with the whirl in its middle, as the first draw that passes the flash guard with a tenth to spare, so its rides
 * pass too. The seed always finds the same one
 */
export function waitingField(seed: string): { draw: number; frames: MotionPoint[][] } {
    for (let draw = 0; draw < 32; draw++) {
        const field = motionField(seed, draw),
            frames = Array.from({ length: MOTION_CAPTCHA_LOOP }, (_, beat) => fieldFrame(field, beat, SPARK_START))
        if (passesFlashGuard(frames, 0.9)) return { draw, frames }
    }
    throw new Error("Motion field exceeds the flash guard")
}
export const motionChallenge = (seed: string) => ({ motion: encoded(waitingField(seed).frames) })

/** A ride as the backend keeps it: Which field and way it uses, when it began and where its last check left the spark */
export type SparkRide = {
    /** The frame of the waiting field the ride goes on from */
    from: number
    field: number
    way: number
    startedAt: number
    t: number
    x: number
    y: number
    light: number
}
const rideFrame = (field: MotionField, way: WhirlWay, from: number, index: number) =>
    fieldFrame(field, from + index, { x: way.x[index]!, y: way.y[index]! })
/** A spark that is left where it lies must go out, so a way that stays around the middle is never used */
export function leavesTheStart(way: WhirlWay) {
    let light = SPARK_FIRST_LIGHT
    for (let index = 1; index < RIDE_FRAMES; index++) {
        const inside = Math.hypot(way.x[index]! - SPARK_START.x, way.y[index]! - SPARK_START.y) <= SPARK_TOLERANCE
        light = glow(light, inside, 1000 * FRAME)
        if (light <= 0) return true
        if (light >= 1) return false
    }
    return true
}
export function beginRide(seed: string, attempt: number, from: number, now: number): SparkRide {
    const { draw } = waitingField(seed),
        field = motionField(seed, draw)
    for (let index = 0; index < 32; index++) {
        const way = whirlWay(seed, attempt, index)
        if (!leavesTheStart(way)) continue
        const frames = Array.from({ length: RIDE_FRAMES }, (_, at) => rideFrame(field, way, from, at))
        if (passesFlashGuard(frames))
            return {
                from,
                field: draw,
                way: index,
                startedAt: now,
                t: 0,
                x: SPARK_START.x,
                y: SPARK_START.y,
                light: SPARK_FIRST_LIGHT,
            }
    }
    throw new Error("Motion ride exceeds the flash guard")
}
/** The frames from the first one the page misses up to a moment past the last check. Later ones are not handed out yet */
export function rideMotion(seed: string, attempt: number, ride: SparkRide, first: number): string {
    const field = motionField(seed, ride.field),
        way = whirlWay(seed, attempt, ride.way),
        end = Math.min(RIDE_FRAMES, Math.ceil(((ride.t + SPARK_LEAD_MS) / 1000) * MOTION_CAPTCHA_FPS) + 1)
    return encoded(
        Array.from({ length: Math.max(0, end - first) }, (_, at) => rideFrame(field, way, ride.from, first + at)),
    )
}
/**
 * Rides on along the new samples. Both the time and the place are checked: A sample cannot be from a moment that has not come yet by
 * the backend's clock, and the light grows or drains by where the whirl was at each moment between two samples
 */
export function rideOn(
    seed: string,
    attempt: number,
    ride: SparkRide,
    path: readonly SparkSample[],
    now: number,
): { ride: SparkRide; end?: "won" | "out"; whirl: { x: number; y: number } } {
    const way = whirlWay(seed, attempt, ride.way),
        next = { ...ride },
        elapsed = now - ride.startedAt
    const result = (end?: "won" | "out") => ({ ride: next, whirl: whirlAt(way, next.t), ...(end ? { end } : {}) })
    for (const point of path) {
        // A repeated request holds samples that were already counted
        if (point.t <= next.t && next.t > 0) continue
        const gap = point.t - next.t,
            reach = (SPARK_MAX_SPEED * gap) / 1000 + (next.t === 0 ? SPARK_TOLERANCE : 0.1)
        if (gap > SPARK_MAX_SAMPLE_GAP || point.t > elapsed || Math.hypot(point.x - next.x, point.y - next.y) > reach)
            return result("out")
        const parts = Math.max(1, Math.ceil(gap / 25)),
            { t, x, y } = next
        for (let part = 1; part <= parts; part++) {
            const share = part / parts
            next.t = t + gap * share
            next.x = x + (point.x - x) * share
            next.y = y + (point.y - y) * share
            const whirl = whirlAt(way, next.t),
                inside = Math.hypot(next.x - whirl.x, next.y - whirl.y) <= SPARK_TOLERANCE
            next.light = glow(next.light, inside, gap / parts)
            if (next.light >= 1) {
                next.light = 1
                return result("won")
            }
            if (next.light <= 0) {
                next.light = 0
                return result("out")
            }
        }
        next.t = point.t
    }
    return result(next.t >= SPARK_RIDE_MS || elapsed - next.t > SPARK_LAG_MS ? "out" : undefined)
}
/** Whether a check brings enough new ride to be answered. Shorter ones would let a script ask more often where the whirl is */
export const rideWorthChecking = (ride: SparkRide, path: readonly SparkSample[]) =>
    path.length > 0 && path[path.length - 1]!.t >= Math.min(SPARK_RIDE_MS, ride.t + SPARK_CHECK_MS)
