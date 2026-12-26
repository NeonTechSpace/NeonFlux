import assert from "node:assert/strict"
import { test } from "node:test"
import {
    beginRide,
    calmDraw,
    calmField,
    createMotionCaptcha,
    fieldFrame,
    leavesTheStart,
    motionChallenge,
    motionField,
    motionRandom,
    motionWindowPeaks,
    rasterizeMotionFrame,
    rideMotion,
    rideOn,
    rideWorthChecking,
    waitingFrames,
    whirlAt,
    whirlWay,
    MOTION_CAPTCHA_DOTS,
    MOTION_CAPTCHA_FLASH_GUARD,
    MOTION_CAPTCHA_SCALES,
    SPARK_DRAIN,
    SPARK_FILL,
    SPARK_LAG_MS,
    SPARK_LIT_AREA,
    SPARK_TOLERANCE,
    type SparkRide,
} from "../convex/motionCaptcha.ts"
import {
    decodeMotionFrames,
    encodeMotionFrames,
    isSparkPath,
    motionDotPixels,
    MOTION_CAPTCHA_CANVAS,
    MOTION_CAPTCHA_LOOP,
    MOTION_CAPTCHA_RGB,
    SPARK_FIRST_LIGHT,
    SPARK_MAX_SAMPLES,
    SPARK_MAX_SPEED,
    SPARK_RIDE_MS,
    SPARK_SIZE,
    SPARK_START,
    WHIRL_RADIUS,
    type SparkSample,
} from "@neonflux/contracts/motion-captcha"

const seed = "0123456789abcdef0123456789abcdef"
const draw = calmDraw(seed),
    begun = beginRide(seed, draw, 1, 0, 0)
/** Rides from one moment to another at a distance from the whirl's middle, which it takes up at the pace of a hand */
const along = (ride: SparkRide, until: number, far = 0): SparkSample[] => {
    const way = whirlWay(seed, 1, ride.way),
        start = whirlAt(way, ride.t),
        now = Math.hypot(ride.x - start.x, ride.y - start.y)
    return Array.from({ length: (until - ride.t) / 50 }, (_, index) => {
        const t = ride.t + (index + 1) * 50,
            whirl = whirlAt(way, t),
            away = far > now ? Math.min(far, now + (index + 1) * 5) : Math.max(far, now - (index + 1) * 5),
            // Towards the middle of the field, so the spark stays in it
            home = Math.atan2(128 - whirl.y, 128 - whirl.x)
        return { x: whirl.x + Math.cos(home) * away, y: whirl.y + Math.sin(home) * away, t }
    })
}

test("a spark in the whirl fills in the time the rule says, also when it leans to the edge", () => {
    for (const away of [0, SPARK_TOLERANCE - 1]) {
        let ride = begun,
            end: string | undefined
        while (!end) {
            const result = rideOn(seed, 1, ride, along(ride, ride.t + 400, away), ride.t + 400)
            ride = result.ride
            end = result.end
        }
        assert.equal(end, "won")
        assert.ok(Math.abs(ride.t - (1 - SPARK_FIRST_LIGHT) * SPARK_FILL * 1000) <= 50, `${ride.t} ms`)
    }
})
test("a spark past the edge drains at once and goes out, and can be won back before that", () => {
    const inside = rideOn(seed, 1, begun, along(begun, 1600), 1600).ride,
        edge = rideOn(seed, 1, inside, along(inside, 2000, WHIRL_RADIUS + 2), 2000).ride,
        outside = rideOn(seed, 1, edge, along(edge, 2200, WHIRL_RADIUS + 2), 2200)
    assert.equal(outside.end, undefined)
    assert.ok(Math.abs(outside.ride.light - (edge.light - 0.2 / SPARK_DRAIN)) < 1e-9)
    const back = rideOn(seed, 1, outside.ride, along(outside.ride, 2600), 2600)
    assert.ok(back.ride.light > outside.ride.light)
    const gone = rideOn(seed, 1, outside.ride, along(outside.ride, 3800, WHIRL_RADIUS + 2), 3800)
    assert.equal(gone.end, "out")
    assert.equal(gone.ride.light, 0)
    // Riding along the outside never wins, however exactly it is done
    let ride = begun,
        end: string | undefined
    while (!end) {
        const result = rideOn(seed, 1, ride, along(ride, ride.t + 400, SPARK_TOLERANCE + 1), ride.t + 400)
        ride = result.ride
        end = result.end
    }
    assert.equal(end, "out")
})
test("the whirl is looked for at every moment between samples, so far ones cannot jump over a gap", () => {
    const inside = rideOn(seed, 1, begun, along(begun, 2000), 2000).ride,
        path = along(inside, 2400),
        // Out and back between two checks, with only the ends inside
        aside = path.map((point, index) => (index === 3 ? { ...point, x: point.x + 60 } : point))
    assert.equal(rideOn(seed, 1, inside, aside, 2400).end, "out", "Faster than a spark can go")
    const sparse = [path[3]!, path[7]!]
    assert.equal(rideOn(seed, 1, inside, sparse, 2400).end, undefined)
    assert.equal(rideOn(seed, 1, inside, [path[7]!], 2400).end, "out", "Longer than samples may be apart")
})
test("a ride cannot be sent before its time, faster than a spark goes or long after it", () => {
    const path = along(begun, 400)
    assert.equal(rideOn(seed, 1, begun, path, 400).end, undefined)
    assert.equal(rideOn(seed, 1, begun, path, 399).end, "out")
    assert.equal(rideOn(seed, 1, begun, path, 401 + SPARK_LAG_MS).end, "out")
    const ride = rideOn(seed, 1, begun, path, 400).ride,
        reach = (SPARK_MAX_SPEED * 50) / 1000
    for (const [step, end] of [
        [reach, undefined],
        [reach + 1, "out"],
    ] as const)
        assert.equal(rideOn(seed, 1, ride, [{ x: ride.x + step, y: ride.y, t: 450 }], 450).end, end)
    // Counted samples count once, so a repeated request changes nothing
    assert.deepEqual(rideOn(seed, 1, ride, path, 500).ride, ride)
})
test("checks shorter than 400 ms are not answered, except the last of a ride", () => {
    assert.equal(rideWorthChecking(begun, along(begun, 350)), false)
    assert.equal(rideWorthChecking(begun, along(begun, 400)), true)
    assert.equal(rideWorthChecking(begun, []), false)
    const late = { ...begun, t: SPARK_RIDE_MS - 100 }
    assert.equal(rideWorthChecking(late, [{ x: 0, y: 0, t: SPARK_RIDE_MS }]), true)
})
test("a resting spark goes out on every way that is used, and each try has a way of its own", () => {
    let refused = 0
    for (let index = 0; index < 300; index++) {
        const text = index.toString(16).padStart(32, "0")
        let draw = 0
        while (!leavesTheStart(whirlWay(text, 1, draw))) draw++
        refused += draw
        const way = whirlWay(text, 1, draw)
        let ride: SparkRide = { ...begun, way: draw },
            end: string | undefined
        while (!end) {
            const path = Array.from({ length: 8 }, (_, at) => ({ ...SPARK_START, t: ride.t + (at + 1) * 50 })),
                result = rideOn(text, 1, ride, path, ride.t + 400)
            ride = result.ride
            end = result.end
        }
        assert.equal(end, "out")
        assert.ok(way.x.every((x) => x - WHIRL_RADIUS >= 0 && x + WHIRL_RADIUS <= 256))
        assert.ok(way.y.every((y) => y - WHIRL_RADIUS >= 0 && y + WHIRL_RADIUS <= 256))
        assert.notDeepEqual(whirlWay(text, 1), whirlWay(text, 2))
    }
    assert.ok(refused < 30, `${refused} of 300 ways stayed around the middle`)
})
test("the private seed alone regenerates the field, and a ride goes on from it without a seam", () => {
    const captcha = createMotionCaptcha(motionRandom(seed))
    assert.deepEqual(Object.keys(captcha), ["motionSeed"])
    assert.match(captcha.motionSeed, /^[0-9a-f]{32}$/)
    assert.deepEqual(motionChallenge(seed, draw), motionChallenge(seed, draw))
    const loop = decodeMotionFrames(motionChallenge(seed, draw).motion)
    assert.equal(loop.length, MOTION_CAPTCHA_LOOP)
    const from = 37,
        ride = beginRide(seed, draw, 1, from, 0),
        frames = decodeMotionFrames(rideMotion(seed, 1, ride, 0))
    assert.deepEqual(frames[0], loop[from])
    // The loop closes: Its first frame follows its last as closely as any other
    const field = motionField(seed, draw)
    assert.deepEqual(
        fieldFrame(field, MOTION_CAPTCHA_LOOP, SPARK_START).map(({ x, y }) => [Math.round(x), Math.round(y)]),
        fieldFrame(field, 0, SPARK_START).map(({ x, y }) => [Math.round(x), Math.round(y)]),
    )
    // Later pieces join the earlier ones, and none reaches further than a second and a half past the last check
    const later = decodeMotionFrames(rideMotion(seed, 1, { ...ride, t: 1000 }, 40))
    assert.equal(frames.length, 46)
    assert.deepEqual(later.slice(0, 6), frames.slice(40))
    assert.equal(later.length, 36)
    for (const value of [-1, 1, NaN, Infinity]) assert.throws(() => createMotionCaptcha(() => value))
    assert.throws(() => motionRandom("bad"))
})
test("a single frame is an even field wherever the whirl is, and its order says nothing", () => {
    // Counts inside the whirl, in a circle beside it and in the whole frame, over many fields. A Poisson field has equal means and
    // a variance as large as the mean in each
    const inWhirl: number[] = [],
        beside: number[] = [],
        all: number[] = []
    for (let index = 0; index < 1500; index++) {
        const text = (index * 7919 + 1).toString(16).padStart(32, "a"),
            whirl = { x: 60 + (index % 5) * 30, y: 90 },
            frame = fieldFrame(motionField(text), index % 120, whirl),
            count = (x: number, y: number) =>
                frame.filter((dot) => (dot.x - x) ** 2 + (dot.y - y) ** 2 < WHIRL_RADIUS ** 2).length
        inWhirl.push(count(whirl.x, whirl.y))
        beside.push(count(whirl.x, 200))
        all.push(frame.length)
    }
    const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length,
        spread = (values: number[]) => mean(values.map((value) => (value - mean(values)) ** 2)) / mean(values),
        expected = (MOTION_CAPTCHA_DOTS * Math.PI * WHIRL_RADIUS ** 2) / 256 ** 2
    for (const values of [inWhirl, beside]) {
        assert.ok(Math.abs(mean(values) - expected) < 0.5, `${mean(values)} dots, not ${expected}`)
        assert.ok(Math.abs(spread(values) - 1) < 0.15, `Spread ${spread(values)}`)
    }
    assert.ok(Math.abs(spread(all) - 1) < 0.15, `Spread ${spread(all)}`)
    for (const frame of decodeMotionFrames(rideMotion(seed, 1, { ...begun, t: 6000 }, 180)))
        assert.ok(
            frame
                .slice(1)
                .every((dot, at) => dot.y > frame[at]!.y || (dot.y === frame[at]!.y && dot.x >= frame[at]!.x)),
        )
})
test("frame and path contracts reject malformed values and round trip public points", () => {
    const frames = [[{ x: 10.25, y: 20.5, color: 0 }], [], [{ x: 255.75, y: 0, color: 3 }]]
    assert.deepEqual(decodeMotionFrames(encodeMotionFrames(frames)), frames)
    for (const payload of [
        "",
        "%%%",
        Buffer.from([1, 0, 0]).toString("base64"),
        Buffer.from([2, 1, 0, 0, 0, 255]).toString("base64"),
        Buffer.from(encodeMotionFrames(frames), "base64").subarray(0, -1).toString("base64"),
    ])
        assert.throws(() => decodeMotionFrames(payload))
    for (const point of [
        { x: 256, y: 0, color: 0 },
        { x: 0.1, y: 0, color: 0 },
        { x: 0, y: -1, color: 0 },
        { x: 0, y: 0, color: 4 },
    ])
        assert.throws(() => encodeMotionFrames([[point]]))
    const path = along(begun, 400)
    assert.ok(isSparkPath(path))
    for (const bad of [
        null,
        [],
        path.map((p) => ({ ...p, private: 1 })),
        path.map((p) => ({ ...p, x: NaN })),
        path.map((p) => ({ ...p, y: 256 })),
        path.map((p) => ({ ...p, t: p.t + 0.5 })),
        path.toReversed(),
        Array.from({ length: SPARK_MAX_SAMPLES + 1 }, (_, t) => ({ x: 0, y: 0, t })),
    ])
        assert.equal(isSparkPath(bad), false)
})
test("photosensitivity guard covers every size of the field, the whole ride and two spark footprints", () => {
    // Any two frames of a ride stay in the budgets, wherever it goes and whichever frame it goes on from
    const calm = (frames: Parameters<typeof motionWindowPeaks>[0]) =>
        motionWindowPeaks(frames).every((peak, at) => 2 * peak <= MOTION_CAPTCHA_FLASH_GUARD[at]!.budget)
    for (let at = 0; at < 6; at++) {
        const text = (at * 7919 + 1).toString(16).padStart(32, "d"),
            chosen = calmDraw(text),
            field = motionField(text, chosen),
            way = whirlWay(text, 1, beginRide(text, chosen, 1, at * 20, 0).way)
        assert.ok(calm(waitingFrames(text, chosen)))
        assert.ok(
            calm(
                Array.from({ length: way.x.length }, (_, index) =>
                    fieldFrame(field, at * 20 + index, { x: way.x[index]!, y: way.y[index]! }),
                ),
            ),
        )
    }
    // From a small window on a plain screen to the widest field on a sharp or strongly zoomed one, with nothing left out between
    for (let at = 0; at <= 1000; at++) {
        const unit = MOTION_CAPTCHA_SCALES.from + ((MOTION_CAPTCHA_SCALES.to - MOTION_CAPTCHA_SCALES.from) * at) / 1000,
            size = motionDotPixels(unit),
            // Grid units a view reaches into, with a dot that is only partly in it, wherever it starts on the counted cells of four
            cells = (pixels: number) => Math.min(64, Math.floor((3.75 + (pixels + size) / unit) / 4) + 1),
            most = Math.floor((0.25 * 341 * 256 - 2 * SPARK_LIT_AREA * unit ** 2) / size ** 2)
        assert.ok(
            MOTION_CAPTCHA_FLASH_GUARD.some(
                ({ width, height, budget }) => width >= cells(341) && height >= cells(256) && budget <= most,
            ),
            "Uncovered scale " + unit,
        )
    }
    // The widest field on a phone with four device pixels for each CSS pixel, and a narrower one at a zoom of 500%
    assert.ok(
        (MOTION_CAPTCHA_CANVAS * 4) / 256 <= MOTION_CAPTCHA_SCALES.to && (320 * 5) / 256 <= MOTION_CAPTCHA_SCALES.to,
    )
    // The core at its largest and the ring at its full length, as the page draws them
    const outer = SPARK_SIZE / 2,
        lit = Math.PI * 4.5 ** 2 + Math.PI * (outer ** 2 - (outer - 1.8) ** 2)
    assert.ok(lit <= SPARK_LIT_AREA, `${lit} square units`)
    const linear = (value: number) =>
        value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4
    for (const [r, g, b] of [...MOTION_CAPTCHA_RGB, [190, 148, 255], [245, 194, 94], [230, 211, 255]] as const)
        assert.ok(linear(r) / (linear(r) + linear(g) + linear(b)) < 0.8)
    const dot = { x: 128, y: 128, color: 0, swing: 0, turn: 1, phase: 0 },
        crowd = Array.from({ length: 400 }, () => dot)
    assert.equal(calmField({ water: crowd, whirl: [], spin: 2 }), false)
    assert.equal(calmField({ water: [], whirl: crowd, spin: 2 }), false)
    assert.equal(calmField({ water: [dot], whirl: [dot], spin: 2 }), true)
    assert.equal(rasterizeMotionFrame([{ x: 100, y: 100, color: 0 }], 1.25).pixels.filter(Boolean).length, 16)
    // On a phone and on a plain screen, on a sharp one and zoomed in
    assert.deepEqual([1.25, 1.5625, 2.5, 4, 5, 6.25].map(motionDotPixels), [4, 5, 7, 9, 9, 7])
})
test("a check does far less than Convex's second of work allows", () => {
    // Convex took about 12 times as long as a developer's computer. Drawing the whole ride when it began took 160 ms here, and there
    // nobody could begin one
    const times = (work: () => unknown) => {
        const runs = Array.from({ length: 9 }, () => {
            const from = performance.now()
            work()
            return performance.now() - from
        })
        return runs.sort((a, b) => a - b)[4]!
    }
    const begin = times(() => rideMotion(seed, 1, beginRide(seed, draw, 1, 0, 0), 0)),
        goOn = times(() => {
            const { ride } = rideOn(seed, 1, begun, along(begun, 400), 400)
            rideMotion(seed, 1, ride, 46)
        })
    assert.ok(begin < 60, `Beginning a ride took ${begin} ms`)
    assert.ok(goOn < 60, `Going on took ${goOn} ms`)
})
