// Living Fluxerly.js cosmic conductor mascot for the homepage section, active only when animations are enabled.
// Ports the hero conductor's WebGL2 face glass (eyes, cloud brows, crescent cheeks, charging waves and black hole),
// breathing cap layers, wiggling bow tie and floating body sway with zero external dependencies

const TAU = Math.PI * 2
const MAX_PIXEL_RATIO = 2
const MIST_SPEED = TAU / 90
const FACE_DUST_COUNT = 26

const BOW_SRC = "/art/fluxerly/bow.webp"
const BOW_UNDER_SRC = "/art/fluxerly/bow-under.webp"
const CAP_FAN_SRC = "/art/fluxerly/ending-fan.webp"
const CAP_FOLD_SRC = "/art/fluxerly/ending-fold.webp"
const CAP_SEAT_SRC = "/art/fluxerly/ending-seat.webp"

const FACE_PARTS = [
    { name: "far", uniform: "uFar", src: "/art/fluxerly/face/far.webp", left: 537, top: 800, width: 992, height: 815 },
    {
        name: "mist",
        uniform: "uMist",
        src: "/art/fluxerly/face/mist.webp",
        left: 537,
        top: 682,
        width: 992,
        height: 992,
    },
    {
        name: "lens",
        uniform: "uLens",
        src: "/art/fluxerly/face/lens.webp",
        left: 595,
        top: 1369,
        width: 865,
        height: 192,
    },
    {
        name: "flow",
        uniform: "uFlow",
        src: "/art/fluxerly/face/flow.webp",
        left: 595,
        top: 1369,
        width: 865,
        height: 192,
    },
    {
        name: "violet",
        uniform: "uViolet",
        src: "/art/fluxerly/face/violet.webp",
        left: 595,
        top: 1369,
        width: 865,
        height: 192,
    },
    {
        name: "eyes",
        uniform: "uEyes",
        src: "/art/fluxerly/face/eyes.webp",
        left: 613,
        top: 894,
        width: 802,
        height: 337,
    },
    {
        name: "brows",
        uniform: "uBrows",
        src: "/art/fluxerly/face/brows.webp",
        left: 640,
        top: 860,
        width: 750,
        height: 116,
    },
    {
        name: "waves",
        uniform: "uWaves",
        src: "/art/fluxerly/face/waves.webp",
        left: 830,
        top: 1040,
        width: 366,
        height: 316,
    },
    {
        name: "wavesLight",
        uniform: "uWavesLight",
        src: "/art/fluxerly/face/waves-light.webp",
        left: 830,
        top: 1040,
        width: 366,
        height: 316,
    },
    {
        name: "crescents",
        uniform: "uCrescents",
        src: "/art/fluxerly/face/crescents.webp",
        left: 600,
        top: 1187,
        width: 848,
        height: 168,
    },
    {
        name: "sheen",
        uniform: "uSheen",
        src: "/art/fluxerly/face/sheen.webp",
        left: 537,
        top: 800,
        width: 992,
        height: 815,
    },
    {
        name: "glass",
        uniform: "uGlass",
        src: "/art/fluxerly/face/glass.webp",
        left: 537,
        top: 800,
        width: 992,
        height: 815,
    },
]

const PART_BY_NAME = Object.fromEntries(FACE_PARTS.map((part) => [part.name, part]))

const HOLE_X = 1050
const HOLE_Y = 1466.5
const HORIZON = 82
const DISK_CENTER_X = 1062
const DISK_CENTER_Y = 1473
const DISK_TILT = 0.14
const DISK_FLAT = 0.33
const DISK_COS = Math.cos(DISK_TILT)
const DISK_SIN = Math.sin(DISK_TILT)
const INV_DISK_COS = Math.cos(-DISK_TILT)
const INV_DISK_SIN = Math.sin(-DISK_TILT)

const BOB_PIXELS = 6
const BOB_SECONDS = 5.2
const BREATH_AMOUNT = 0.0035
const BREATH_SECONDS = 5.8
const SWAY_DEGREES = 0.9
const SWAY_DEGREES_SECONDS = 10.5
const LEAN_DEGREES = 1.4
// Self-contained beat without the Fluxerly hero ribbon: quicker mouth charges, blinks, glances, cap swell and bow wiggles
const RHYTHM_BREATH_SECONDS = 13
const RHYTHM_ARRIVALS = [1.4, 5.8, 9.8]
const ARRIVAL_JITTER = 0.2
const STAR_FROM = 3.8
const STAR_SPREAD = 1.2
const STAR_SECONDS = 0.8
const CHARGE_FILL = 1.25
const CHARGE_HOLD = 0.65
const CHARGE_FADE = 1.5
const FACE_WAKE = 0.9
const GAZE_REST = 2.5

const BLINK_MIN = 2.4
const BLINK_MAX = 5.2
const BLINK_TWICE = 0.22
const BLINK_GAP = 0.32
const BLINK_CLOSE = 0.07
const BLINK_SHUT = 0.05
const BLINK_OPEN = 0.15
const BLINK_SQUASH_Y = 0.28
const BLINK_SWELL_X = 0.055
const EYE_TRAVEL = 22
const LOOK_MIN = 0.9
const LOOK_MAX = 3.0
const LOOK_SPRING = 13
const BROW_MIN = 3.6
const BROW_MAX = 7.5
const BROW_RISE = 15
const BROW_HOLD = 0.95
const CAP_BREATH = { x: 0.007, y: 0.018 }
const CAP_CHARGE = { x: 0.005, y: 0.014 }
const FAN_SWELL = { x: 0.012, y: 0.04 }
const FOLD_SWELL = { x: 0.006, y: 0.018 }
const CAP_LAG = 0.28
const FOLD_LAG = 0.44
const FAN_LAG = 0.65
const CAP_TIP = 0.004
const BOW_MIN = 3.1
const BOW_MAX = 4.5
const BOW_TURN = 0.065
const BOW_SWING = 0.42
const BOW_SECONDS = 1.35
const BOW_SWELL = 0.015

const fract = (x) => x - Math.floor(x)
const hash = (n) => fract(Math.sin(n * 12.9898) * 43758.5453)
const smoothstep = (edge0, edge1, x) => {
    const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)))
    return t * t * (3 - 2 * t)
}

function seededRandom(seed) {
    let state = seed >>> 0
    return () => {
        state = (state + 0x6d2b79f5) >>> 0
        let t = Math.imul(state ^ (state >>> 15), 1 | state)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

function rhythmNoise(n, salt) {
    const v = Math.sin(n * 12.9898 + salt * 78.233) * 43758.5453
    return v - Math.floor(v)
}

function arrivalTime(n) {
    return (
        Math.floor(n / RHYTHM_ARRIVALS.length) * RHYTHM_BREATH_SECONDS +
        RHYTHM_ARRIVALS[n % RHYTHM_ARRIVALS.length] +
        (rhythmNoise(n, 1) - 0.5) * 2 * ARRIVAL_JITTER
    )
}

function firstMessageAround(time) {
    return Math.max(0, (Math.floor(time / RHYTHM_BREATH_SECONDS) - 1) * RHYTHM_ARRIVALS.length)
}

function lastArrival(time) {
    let latest = Number.NEGATIVE_INFINITY
    for (let n = firstMessageAround(time); arrivalTime(n) <= time; n++) latest = arrivalTime(n)
    return latest
}

function starStart(breath) {
    return breath * RHYTHM_BREATH_SECONDS + STAR_FROM + rhythmNoise(breath, 5) * STAR_SPREAD
}

function quietAt(time) {
    const breath = Math.floor(time / RHYTHM_BREATH_SECONDS)
    const k = time - breath * RHYTHM_BREATH_SECONDS
    if (k < 0.5 || k > RHYTHM_BREATH_SECONDS - 0.5) return false
    const first = firstMessageAround(time)
    for (let n = first; n < first + RHYTHM_ARRIVALS.length * 3; n++) {
        if (Math.abs(time - arrivalTime(n)) < 0.6) return false
    }
    const star = starStart(breath)
    return time < star - 0.4 || time > star + STAR_SECONDS + 0.4
}

const DUST_SPECS = Array.from({ length: FACE_DUST_COUNT }, (_, index) => {
    const seed = hash(index + 1)
    const speed = 0.05 + 0.055 * hash(index + 17)
    const sizeScale = 0.75 + 0.5 * hash(index + 31)
    const violet = hash(index + 5) >= 0.55
    return {
        seed,
        speed,
        sizeScale,
        r: violet ? 0.86 : 0.36,
        g: violet ? 0.8 : 0.92,
        b: 1.0,
    }
})

function fillFaceDust(time, pos, meta) {
    for (let i = 0; i < FACE_DUST_COUNT; i++) {
        const spec = DUST_SPECS[i]
        const along = fract(time * spec.speed + spec.seed * 7)
        const closing = along * along
        const reach = 258 + (86 - 258) * closing
        const angle = spec.seed * TAU - closing * 7.4
        const flatX = Math.cos(angle) * reach
        const flatY = Math.sin(angle) * reach
        const scaledY = flatY * DISK_FLAT
        const spotX = DISK_COS * flatX + DISK_SIN * scaledY + DISK_CENTER_X
        const spotY = -DISK_SIN * flatX + DISK_COS * scaledY + DISK_CENTER_Y
        const behind = flatY <= 0 && Math.hypot(spotX - HOLE_X, spotY - HOLE_Y) <= HORIZON
        const life = smoothstep(0, 0.12, along) * smoothstep(1, 0.92, along)
        const weight = behind ? 0 : life
        const size = (3.6 + (1.8 - 3.6) * closing) * spec.sizeScale
        const p = i * 2
        pos[p] = spotX
        pos[p + 1] = spotY
        const m = i * 4
        meta[m] = spec.r * weight
        meta[m + 1] = spec.g * weight
        meta[m + 2] = spec.b * weight
        meta[m + 3] = weight > 0 ? size : 0
    }
}

function lid(age) {
    if (age <= 0 || age >= BLINK_CLOSE + BLINK_SHUT + BLINK_OPEN) return 1
    if (age < BLINK_CLOSE) {
        const k = age / BLINK_CLOSE
        return 1 - k * k
    }
    if (age < BLINK_CLOSE + BLINK_SHUT) return 0
    const k = (age - BLINK_CLOSE - BLINK_SHUT) / BLINK_OPEN
    return 1 - (1 - k) * (1 - k)
}

function wiggle(age) {
    if (age <= 0 || age >= BOW_SECONDS) return 0
    const k = age / BOW_SECONDS
    const ease = Math.min(1, age / (BOW_SWING * 0.5))
    return Math.sin((TAU * age) / BOW_SWING) * ease * ease * (3 - 2 * ease) * (1 - k) ** 2
}

const wiggleSwell = (age) => (age <= 0 || age >= BOW_SECONDS ? 0 : Math.sin((Math.PI * age) / BOW_SECONDS) ** 2)
const makePart = () => ({ x: 0, y: 0, scaleX: 1, scaleY: 1, turn: 0 })

function createFaceLife(random) {
    const between = (from, to) => from + (to - from) * random()

    let blinkAt = -10
    let blinkDouble = false
    let nextBlink = 0
    const scheduleBlink = (after) => {
        let at = after + between(BLINK_MIN, BLINK_MAX)
        for (let tries = 0; tries < 12 && !quietAt(at); tries++) at = after + between(BLINK_MIN, BLINK_MAX)
        nextBlink = at
    }
    scheduleBlink(0)

    let bowAt = -10
    let nextBow = 0
    const scheduleBow = (after) => {
        let at = after + between(BOW_MIN, BOW_MAX)
        for (let tries = 0; tries < 12 && !quietAt(at); tries++) at = after + between(BOW_MIN, BOW_MAX)
        nextBow = at
    }
    scheduleBow(0)

    let lookAt = 0.9
    const wander = { x: 0, y: 0 }
    const eyes = { x: 0, y: 0, vx: 0, vy: 0 }
    const air = { cap: 0, charge: 0, fold: 0, fan: 0 }
    const brow = { which: 0, at: -100, next: 2.6 }
    let last = 0

    const state = {
        eyes: [makePart(), makePart()],
        brows: [makePart(), makePart()],
        cheeks: [makePart(), makePart()],
        cap: { whole: makePart(), fan: makePart(), fold: makePart() },
        bow: makePart(),
        gaze: { x: 0, y: 0 },
        joy: 0,
        blink: 0,
    }

    return {
        blink(at) {
            if (at - blinkAt < 0.28) return false
            blinkAt = at
            blinkDouble = false
            return true
        },
        update({ time: t, wake, gaze, attention, joy, breath, charge }) {
            const step = Math.min(0.1, Math.max(0, t - last))
            last = t

            if (t >= nextBlink) {
                if (t - nextBlink < 0.5 && wake > 0.5) {
                    blinkAt = nextBlink
                    blinkDouble = random() < BLINK_TWICE
                }
                scheduleBlink(Math.max(t, nextBlink))
            }
            const age = t - blinkAt
            const shut = blinkDouble ? Math.min(lid(age), lid(age - BLINK_GAP)) : lid(age)

            if (t >= lookAt) {
                const far = random() < 0.3
                const reach = far ? 1 : 0.6
                wander.x = between(-reach, reach)
                wander.y = between(-reach * 0.7, reach * 0.7)
                lookAt = t + between(LOOK_MIN, LOOK_MAX)
                if (far && random() < 0.4 && age > 1) {
                    blinkAt = t
                    blinkDouble = false
                }
            }
            const target = gaze ?? wander
            const decay = Math.exp(-step * LOOK_SPRING)
            const pullX = (eyes.vx + LOOK_SPRING * (eyes.x - target.x)) * step
            const pullY = (eyes.vy + LOOK_SPRING * (eyes.y - target.y)) * step
            eyes.x = target.x + (eyes.x - target.x + pullX) * decay
            eyes.y = target.y + (eyes.y - target.y + pullY) * decay
            eyes.vx = (eyes.vx - LOOK_SPRING * pullX) * decay
            eyes.vy = (eyes.vy - LOOK_SPRING * pullY) * decay

            if (t >= brow.next) {
                brow.which = Math.floor(random() * 3)
                brow.at = t
                brow.next = t + between(BROW_MIN, BROW_MAX)
            }
            const since = (t - brow.at) / BROW_HOLD
            const lifted = since > 0 && since < 1 ? Math.sin(Math.PI * Math.min(1, since * 1.15)) ** 2 : 0

            const dip = 1 - shut
            const blink = dip * wake
            const softBlink = smoothstep(0, 0.85, blink)
            const gazeX = eyes.x * wake
            const gazeY = eyes.y * wake
            state.gaze.x = gazeX
            state.gaze.y = gazeY
            state.joy = joy * wake
            state.blink = blink

            state.eyes.forEach((eye, i) => {
                const breathe = 0.012 * Math.sin((TAU * t) / (6.1 + i * 1.3) + i * 2) * wake
                eye.x = gazeX * EYE_TRAVEL
                eye.y = gazeY * EYE_TRAVEL * 0.72
                eye.scaleX =
                    (1 + breathe + 0.035 * attention * wake - 0.02 * gazeX * (i === 0 ? 1 : -1) * Math.abs(gazeX)) *
                    (1 + BLINK_SWELL_X * softBlink)
                eye.scaleY =
                    (1 - breathe * 0.6 + 0.04 * attention * wake - 0.2 * state.joy) * (1 - BLINK_SQUASH_Y * softBlink)
            })
            state.brows.forEach((one, i) => {
                const alone = brow.which === 2 || brow.which === i ? lifted : 0
                const sway = Math.sin((TAU * t) / (7.3 + i * 2.1) + i * 1.7)
                one.x = (gazeX * 5 + sway * 3) * wake
                one.y =
                    (-alone * BROW_RISE -
                        attention * 8 -
                        state.joy * 6 +
                        dip * 7 +
                        gazeY * 3 +
                        1.8 * Math.sin((TAU * t) / (5.3 + i))) *
                    wake
                one.turn = (alone * 0.075 * (i === 0 ? 1 : -1) + sway * 0.018 + gazeX * 0.016) * wake
            })
            state.cheeks.forEach((one, i) => {
                const rock = Math.sin((TAU * t) / (8.7 + i * 2.3) + i * 3)
                one.x = (Math.cos((TAU * t) / (11 + i * 3)) * 3 * (i === 0 ? 1 : -1) + gazeX * 3) * wake
                one.y =
                    (Math.sin((TAU * t) / (6.7 + i * 1.4) + i) * 4 - attention * 3 - state.joy * 10 + gazeY * 2) * wake
                one.turn = rock * 0.07 * wake
            })

            const follow = (from, to, lag) => from + (to - from) * (1 - Math.exp(-step / lag))
            air.cap = follow(air.cap, breath, CAP_LAG)
            air.charge = follow(air.charge, charge, CAP_LAG)
            const filled = Math.max(air.cap, air.charge)
            air.fold = follow(air.fold, filled, FOLD_LAG)
            air.fan = follow(air.fan, filled, FAN_LAG)
            const { whole, fan, fold } = state.cap
            whole.scaleX = 1 + (CAP_BREATH.x * air.cap + CAP_CHARGE.x * air.charge) * wake
            whole.scaleY = 1 + (CAP_BREATH.y * air.cap + CAP_CHARGE.y * air.charge) * wake
            whole.turn = gazeX * CAP_TIP
            fold.scaleX = 1 + FOLD_SWELL.x * air.fold * wake
            fold.scaleY = 1 + FOLD_SWELL.y * air.fold * wake
            fan.scaleX = 1 + FAN_SWELL.x * air.fan * wake
            fan.scaleY = 1 + FAN_SWELL.y * air.fan * wake

            if (t >= nextBow) {
                if (t - nextBow < 0.5) bowAt = nextBow
                scheduleBow(Math.max(t, nextBow))
            }
            state.bow.turn = BOW_TURN * wiggle(t - bowAt) * wake
            state.bow.scaleX = state.bow.scaleY = 1 + BOW_SWELL * wiggleSwell(t - bowAt) * wake
            return state
        },
    }
}

const partRectGlsl = (name) => {
    const { left, top, width, height } = PART_BY_NAME[name]
    return `vec4(${left}.0, ${top}.0, ${width}.0, ${height}.0)`
}

const VERTEX_SHADER = `
precision highp float;
attribute vec2 aPos;
varying vec2 vUv;

void main() {
    vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
    gl_Position = vec4(aPos, 0.0, 1.0);
}
`

const FRAGMENT_SHADER = `
precision highp float;

uniform sampler2D uFar, uMist, uLens, uFlow, uViolet, uEyes, uBrows, uWaves, uWavesLight, uCrescents, uSheen, uGlass;
uniform float uTime, uWake, uGlow, uBlink;
uniform vec4 uEye[2];
uniform vec4 uBrow[2];
uniform vec4 uCheek[2];
uniform vec2 uGaze, uView, uCharge, uMistTurn;
uniform vec2 uDustPos[${FACE_DUST_COUNT}];
uniform vec4 uDustMeta[${FACE_DUST_COUNT}];
varying vec2 vUv;

const vec4 glassBox = ${partRectGlsl("glass")};
const vec4 mistBox = ${partRectGlsl("mist")};
const vec4 farBox = ${partRectGlsl("far")};
const vec4 holeBox = ${partRectGlsl("lens")};
const vec4 eyesBox = ${partRectGlsl("eyes")};
const vec4 browsBox = ${partRectGlsl("brows")};
const vec4 wavesBox = ${partRectGlsl("waves")};
const vec4 crescentsBox = ${partRectGlsl("crescents")};
const vec4 sheenBox = ${partRectGlsl("sheen")};

const vec2 hole = vec2(1050.0, 1466.5);
const float horizon = 82.0;
const vec2 diskCenter = vec2(1062.0, 1473.0);
const float diskFlat = 0.33;
const mat2 diskInvTurn = mat2(${INV_DISK_COS.toFixed(8)}, ${(-INV_DISK_SIN).toFixed(8)}, ${INV_DISK_SIN.toFixed(8)}, ${INV_DISK_COS.toFixed(8)});
const vec2 eyeCenter0 = vec2(761.5, 1080.5);
const vec2 eyeCenter1 = vec2(1268.5, 1056.5);
const vec2 headTilt = vec2(0.9989, -0.0473);
const vec2 browCenter0 = vec2(761.0, 930.0);
const vec2 browCenter1 = vec2(1269.0, 909.0);
const vec2 cheekCenter0 = vec2(684.0, 1271.0);
const vec2 cheekCenter1 = vec2(1364.0, 1271.0);
const float faceSplit = 1014.0;
const float cheekSplit = 1024.0;
const float wavesSplit = 1197.0;
const float boxPad = 6.0;

const vec3 cyan = vec3(0.36, 0.92, 1.0);
const vec3 violet = vec3(0.62, 0.42, 1.0);
const float tau = 6.28318530718;

float hash(float n) {
    return fract(sin(n * 12.9898) * 43758.5453);
}

mat2 turn(float a) {
    float c = cos(a), s = sin(a);
    return mat2(c, -s, s, c);
}

mat2 turnCS(vec2 cs) {
    return mat2(cs.x, -cs.y, cs.y, cs.x);
}

bool inBox(vec4 box, vec2 at) {
    vec2 d = at - box.xy;
    return d.x >= -boxPad && d.y >= -boxPad && d.x <= box.z + boxPad && d.y <= box.w + boxPad;
}

vec4 part(sampler2D map, vec4 box, vec2 at, float bias) {
    vec2 uv = (at - box.xy) / box.zw;
    vec2 inside = step(vec2(0.0), uv) * step(uv, vec2(1.0));
    return texture2D(map, uv, bias) * inside.x * inside.y;
}

vec4 over(vec4 under, vec4 top) {
    return top + under * (1.0 - top.a);
}

float clumps(float angle, float logRadius, float speed) {
    float big = 0.5 + 0.5 * sin(3.0 * angle + 7.0 * logRadius + uTime * speed + 1.6 * sin(2.0 * angle + 4.0 * logRadius + uTime * 0.37));
    float fine = 0.5 + 0.5 * sin(8.0 * angle + 17.0 * logRadius + uTime * speed * 1.7 + 2.1);
    return big * big * (0.45 + 0.55 * fine);
}

void main() {
    float glass = texture2D(uGlass, vUv, 0.0).a;
    if (glass <= 0.0) {
        gl_FragColor = vec4(0.0);
        return;
    }

    vec2 p = glassBox.xy + vUv * glassBox.zw;
    float wake = uWake;
    float t = uTime;

    vec2 fromHole = p - hole;
    float radius = length(fromHole);
    vec2 outward = fromHole / max(radius, 1.0);
    float holeAngle = atan(fromHole.y, fromHole.x);
    vec2 view = uView * wake;

    float pull = smoothstep(330.0, 95.0, radius) * wake;
    vec2 window = view * vec2(-13.0, -9.0);
    vec2 bend = vec2(0.0);
    vec4 far;
    if (pull > 0.0) {
        float stream = t / 7.0;
        float cycleA = fract(stream);
        float cycleB = fract(stream + 0.5);
        float weightA = 1.0 - abs(2.0 * cycleA - 1.0);
        vec2 fall = outward * 74.0 * pull;
        float wind = 0.95 * pull;
        vec2 farA = hole + turn((cycleA - 0.5) * wind) * (fromHole + fall * (cycleA - 0.5));
        vec2 farB = hole + turn((cycleB - 0.5) * wind) * (fromHole + fall * (cycleB - 0.5));
        bend = outward * pull * 2600.0 / max(radius, horizon);
        far = mix(part(uFar, farBox, farB + bend + window, -0.25), part(uFar, farBox, farA + bend + window, -0.25), weightA);
    } else {
        far = part(uFar, farBox, p + window, -0.25);
    }

    if (wake > 0.0) {
        vec3 surroundings = part(uFar, farBox, p + bend + window, 3.5).rgb;
        float standout = smoothstep(0.08, 0.34, max(max(far.r, far.g), far.b) - max(max(surroundings.r, surroundings.g), surroundings.b));
        vec2 starCell = floor(p / 40.0);
        float starSeed = hash(starCell.x * 7.0 + starCell.y * 113.0);
        far.rgb = mix(far.rgb, far.rgb * (0.82 + 0.5 * sin(t * (0.8 + 1.8 * starSeed) + starSeed * tau)), standout * wake);
    }
    vec4 color = far;

    if (wake > 0.0) {
        vec2 mistAt = (p + bend * 0.6 + view * vec2(-7.0, -5.0)) - (mistBox.xy + mistBox.zw * 0.5);
        vec4 mist = part(uMist, mistBox, turnCS(uMistTurn) * mistAt + mistBox.xy + mistBox.zw * 0.5, 0.0);
        color = over(color, mist * 0.5 * wake);
    }

    vec2 flat2 = diskInvTurn * (p - diskCenter);
    flat2.y /= diskFlat;
    float diskRadius = length(flat2);
    float diskAngle = atan(flat2.y, flat2.x);
    float diskLog = log(max(diskRadius, 8.0));
    float hotFlow = clumps(diskAngle, diskLog, 2.6);
    float side = 0.5 + 0.5 * cos(diskAngle - 3.4);
    vec3 hotColor = mix(violet, cyan, side);

    float farSide = smoothstep(14.0, -30.0, flat2.y);
    float annulus = smoothstep(104.0, 126.0, diskRadius) * smoothstep(232.0, 168.0, diskRadius);
    color.rgb += hotColor * farSide * annulus * (0.14 + 0.85 * hotFlow) * wake;

    float over_top = smoothstep(0.35, -0.75, outward.y);
    float arc = smoothstep(11.0 + 5.0 * over_top, 0.0, abs(radius - (horizon + 9.0 + 7.0 * over_top + 1.6 * sin(holeAngle * 7.0 + t * 1.2))));
    float arcFlow = 0.42 + 0.58 * clumps(holeAngle, 0.0, 2.8);
    color.rgb += mix(violet, cyan, 0.5 - 0.5 * outward.x) * arc * over_top * arcFlow * 0.95 * wake;

    vec2 tailAt = p;
    float tailRight = smoothstep(150.0, 400.0, fromHole.x);
    tailAt.y += tailRight * (6.0 * sin(fromHole.x * 0.021 + t * 1.5) + 2.4 * sin(fromHole.x * 0.05 + t * 2.4)) * wake;
    bool inTailBox = inBox(holeBox, tailAt);
    if (inTailBox) {
        color = over(color, part(uLens, holeBox, tailAt, -0.25));
    }

    if (radius < horizon) {
        color.rgb *= mix(1.0, 0.42, smoothstep(horizon - 1.0, horizon - 9.0, radius) * wake);
        float depth = smoothstep(horizon - 2.0, horizon - 22.0, radius) * smoothstep(6.0, 34.0, radius);
        float veil = clumps(holeAngle, log(max(radius, 4.0)) * 1.3, 0.95);
        color.rgb += mix(vec3(0.1, 0.34, 0.72), vec3(0.34, 0.2, 0.74), side) * veil * depth * 0.3 * wake;
        color.rgb *= 1.0 - 0.75 * smoothstep(46.0, 8.0, radius) * wake;
    }

    float ring = smoothstep(7.5, 0.5, abs(radius - (horizon + 1.5)));
    float approaching = 0.32 + 0.68 * smoothstep(0.6, -0.8, outward.x);
    float knot = pow(0.5 + 0.5 * cos(holeAngle + t * 1.9), 10.0) + 0.6 * pow(0.5 + 0.5 * cos(holeAngle * 2.0 - t * 1.1 + 1.0), 14.0);
    color.rgb += mix(vec3(0.5, 0.42, 1.0), vec3(0.82, 1.0, 1.0), approaching) * ring * (0.08 + approaching * 0.24 + knot * 0.6) * wake;
    color.rgb += cyan * smoothstep(horizon + 46.0, horizon + 3.0, radius) * step(horizon, radius) * (0.045 + 0.03 * sin(t * 0.9)) * wake;

    vec2 flowAt = p;
    float tailLeft = smoothstep(120.0, 400.0, -fromHole.x);
    flowAt.y += tailLeft * (9.0 * sin(fromHole.x * 0.017 + t * 1.25) + 3.2 * sin(fromHole.x * 0.043 + t * 2.1)) * wake;
    if (inBox(holeBox, flowAt)) {
        vec4 flow = part(uFlow, holeBox, flowAt, -0.25);
        float armFlow = 0.5 + 0.5 * sin(fromHole.x * 0.021 - t * 2.1 + 1.8 * sin(fromHole.y * 0.024 + t * 0.47));
        float through = mix(hotFlow, armFlow * armFlow, tailLeft);
        flow.rgb *= 1.0 + (0.72 * through - 0.2) * wake;
        flow.rgb += flow.a * vec3(0.5, 0.9, 1.0) * pow(through, 3.0) * 0.32 * wake;
        color = over(color, flow);
    }

    float nearSide = smoothstep(-14.0, 30.0, flat2.y);
    float nearBand = smoothstep(90.0, 108.0, diskRadius) * smoothstep(214.0, 150.0, diskRadius);
    color.rgb += hotColor * nearSide * nearBand * hotFlow * hotFlow * 0.8 * wake;

    if (inTailBox) {
        vec4 near = part(uViolet, holeBox, tailAt, -0.25);
        float violetFlow = 0.5 + 0.5 * sin(fromHole.x * 0.034 + t * 3.1 + 2.0 * sin(fromHole.y * 0.05 + t * 0.6));
        near.rgb *= 1.0 + (0.42 * violetFlow - 0.12) * wake;
        near.rgb += near.a * vec3(0.8, 0.66, 1.0) * pow(violetFlow, 4.0) * 0.2 * wake;
        color = over(color, near);
    }

    if (wake > 0.0 && abs(flat2.x) < 290.0 && abs(flat2.y) < 290.0) {
        vec3 dust = vec3(0.0);
        for (int i = 0; i < ${FACE_DUST_COUNT}; i++) {
            vec4 meta = uDustMeta[i];
            if (meta.w <= 0.0) continue;
            vec2 delta = p - uDustPos[i];
            float dist2 = dot(delta, delta);
            if (dist2 < meta.w * meta.w) {
                dust += meta.rgb * smoothstep(meta.w, meta.w * 0.2, sqrt(dist2));
            }
        }
        color.rgb += dust * 1.35 * wake;
    }

    vec2 eyeD0 = p - eyeCenter0 - uEye[0].xy;
    vec2 eyeLocal0 = uBlink > 0.0001 ? turnCS(headTilt) * eyeD0 : eyeD0;
    vec2 eyeAt0 = uBlink > 0.0001
        ? eyeCenter0 + turnCS(vec2(headTilt.x, -headTilt.y)) * ((eyeLocal0 - vec2(0.0, uBlink * 14.0)) / uEye[0].zw)
        : eyeCenter0 + eyeD0 / uEye[0].zw;
    if (inBox(eyesBox, eyeAt0) && eyeAt0.x <= faceSplit + boxPad) {
        vec4 eye0 = part(uEyes, eyesBox, eyeAt0, -0.25) * step(eyeAt0.x, faceSplit);
        vec2 glint0 = eyeCenter0 + vec2(-24.0, -34.0) + uGaze * vec2(26.0, 20.0);
        eye0.rgb += eye0.a * smoothstep(40.0, 6.0, length(eyeAt0 - glint0)) * 0.2 * wake;
        if (uBlink > 0.0001) {
            float nx0 = clamp(eyeLocal0.x / 72.0, -1.6, 1.6);
            float arch0 = 22.0 * nx0 * nx0;
            float upperY0 = mix(-185.0, 50.0, uBlink) + arch0 * (0.3 + 0.7 * uBlink);
            float lowerY0 = mix(165.0, 50.0, pow(uBlink, 1.4)) - 10.0 * nx0 * nx0 * uBlink;
            float feather0 = mix(18.0, 8.0, uBlink);
            float topMask0 = smoothstep(upperY0 - feather0, upperY0 + feather0, eyeLocal0.y);
            float botMask0 = 1.0 - smoothstep(lowerY0 - feather0, lowerY0 + feather0, eyeLocal0.y);
            float shutFade0 = 1.0 - smoothstep(0.86, 1.0, uBlink);
            float lid0 = mix(1.0, topMask0 * botMask0 * shutFade0, smoothstep(0.0, 0.08, uBlink));
            eye0 *= lid0;
        }
        color = over(color, eye0);
    }

    vec2 eyeD1 = p - eyeCenter1 - uEye[1].xy;
    vec2 eyeLocal1 = uBlink > 0.0001 ? turnCS(headTilt) * eyeD1 : eyeD1;
    vec2 eyeAt1 = uBlink > 0.0001
        ? eyeCenter1 + turnCS(vec2(headTilt.x, -headTilt.y)) * ((eyeLocal1 - vec2(0.0, uBlink * 14.0)) / uEye[1].zw)
        : eyeCenter1 + eyeD1 / uEye[1].zw;
    if (inBox(eyesBox, eyeAt1) && eyeAt1.x >= faceSplit - boxPad) {
        vec4 eye1 = part(uEyes, eyesBox, eyeAt1, -0.25) * step(faceSplit, eyeAt1.x);
        vec2 glint1 = eyeCenter1 + vec2(-24.0, -34.0) + uGaze * vec2(26.0, 20.0);
        eye1.rgb += eye1.a * smoothstep(40.0, 6.0, length(eyeAt1 - glint1)) * 0.2 * wake;
        if (uBlink > 0.0001) {
            float nx1 = clamp(eyeLocal1.x / 72.0, -1.6, 1.6);
            float arch1 = 22.0 * nx1 * nx1;
            float upperY1 = mix(-185.0, 50.0, uBlink) + arch1 * (0.3 + 0.7 * uBlink);
            float lowerY1 = mix(165.0, 50.0, pow(uBlink, 1.4)) - 10.0 * nx1 * nx1 * uBlink;
            float feather1 = mix(18.0, 8.0, uBlink);
            float topMask1 = smoothstep(upperY1 - feather1, upperY1 + feather1, eyeLocal1.y);
            float botMask1 = 1.0 - smoothstep(lowerY1 - feather1, lowerY1 + feather1, eyeLocal1.y);
            float shutFade1 = 1.0 - smoothstep(0.86, 1.0, uBlink);
            float lid1 = mix(1.0, topMask1 * botMask1 * shutFade1, smoothstep(0.0, 0.08, uBlink));
            eye1 *= lid1;
        }
        color = over(color, eye1);
    }

    vec2 cloudWobble = vec2(1.6 * sin(p.y * 0.09 + t * 0.8), 2.3 * sin(p.x * 0.05 + t * 1.05)) * wake;
    vec2 browAt0 = browCenter0 + turnCS(uBrow[0].zw) * (p - browCenter0 - uBrow[0].xy) + cloudWobble;
    if (inBox(browsBox, browAt0) && browAt0.x <= faceSplit + boxPad) {
        color = over(color, part(uBrows, browsBox, browAt0, -0.25) * step(browAt0.x, faceSplit));
    }
    vec2 browAt1 = browCenter1 + turnCS(uBrow[1].zw) * (p - browCenter1 - uBrow[1].xy) + cloudWobble;
    if (inBox(browsBox, browAt1) && browAt1.x >= faceSplit - boxPad) {
        color = over(color, part(uBrows, browsBox, browAt1, -0.25) * step(faceSplit, browAt1.x));
    }

    if (inBox(wavesBox, p)) {
        vec4 wavesSample = part(uWaves, wavesBox, p, -0.25);
        vec4 stroke1 = wavesSample * step(wavesSplit, p.y);
        vec4 stroke0 = wavesSample * step(p.y, wavesSplit);
        float along = (p.x - 878.0) / 270.0;
        float front0 = along - (uCharge.x * 1.5 - 0.25);
        float front1 = along - ((uCharge.x - 0.06) * 1.5 - 0.25);
        float filled0 = smoothstep(0.14, -0.14, front0);
        float filled1 = smoothstep(0.14, -0.14, front1);
        float running = 1.0 - smoothstep(0.8, 1.0, uCharge.x);
        float edge0 = exp(-front0 * front0 / 0.012) * running;
        float edge1 = exp(-front1 * front1 / 0.012) * running;
        stroke0.rgb *= 1.0 + filled0 * uCharge.y * (0.85 + 1.2 * smoothstep(0.5, 0.92, stroke0.r / max(stroke0.a, 0.01)));
        stroke1.rgb *= 1.0 + filled1 * uCharge.y * (0.85 + 1.2 * smoothstep(0.5, 0.92, stroke1.r / max(stroke1.a, 0.01)));
        stroke0.rgb += vec3(0.55, 0.93, 1.0) * stroke0.a * edge0 * uCharge.y * 0.45;
        stroke1.rgb += vec3(0.55, 0.93, 1.0) * stroke1.a * edge1 * uCharge.y * 0.45;
        float waveLight = part(uWavesLight, wavesBox, p, 0.0).a * smoothstep(1.0, 0.55, length((p - vec2(1013.0, 1198.0)) / vec2(180.0, 155.0)));
        color.rgb += cyan * waveLight * (uGlow * 0.65 + (0.07 + 0.04 * sin(t * 0.85)) * wake + (filled0 * 0.9 + edge0 * 0.45) * uCharge.y);
        color = over(over(color, stroke1), stroke0);
    }

    vec2 cheekAt0 = cheekCenter0 + turnCS(uCheek[0].zw) * (p - cheekCenter0 - uCheek[0].xy);
    if (inBox(crescentsBox, cheekAt0) && cheekAt0.x <= cheekSplit + boxPad) {
        vec4 cheek0 = part(uCrescents, crescentsBox, cheekAt0, -0.25) * step(cheekAt0.x, cheekSplit);
        float cross0 = (dot(cheekAt0 - cheekCenter0, vec2(0.7, 0.7)) / 56.0) - (fract(t / 6.5) * 9.0 - 3.0);
        cheek0.rgb *= 1.0 + exp(-cross0 * cross0 * 5.0) * 0.8 * wake;
        color = over(color, cheek0);
    }
    vec2 cheekAt1 = cheekCenter1 + turnCS(uCheek[1].zw) * (p - cheekCenter1 - uCheek[1].xy);
    if (inBox(crescentsBox, cheekAt1) && cheekAt1.x >= cheekSplit - boxPad) {
        vec4 cheek1 = part(uCrescents, crescentsBox, cheekAt1, -0.25) * step(cheekSplit, cheekAt1.x);
        float cross1 = (dot(cheekAt1 - cheekCenter1, vec2(-0.7, 0.7)) / 56.0) - (fract(t / 8.1 + 0.4) * 9.0 - 3.0);
        cheek1.rgb *= 1.0 + exp(-cross1 * cross1 * 5.0) * 0.8 * wake;
        color = over(color, cheek1);
    }

    vec4 sheen = part(uSheen, sheenBox, p + view * vec2(7.0, 5.0), 0.0);
    float sweep = fract(t / 11.0) * 3.4 - 1.2;
    float sweepAt = dot(vUv - 0.5, vec2(0.74, 0.5)) - sweep + 1.0;
    sheen.rgb *= 1.0 + 1.5 * exp(-sweepAt * sweepAt * 40.0) * wake;
    color.rgb += sheen.rgb * (1.0 - color.rgb);

    gl_FragColor = color * glass;
}
`

function loadImage(src) {
    const img = new Image()
    img.decoding = "async"
    img.src = src
    return img.decode().then(
        () => img,
        () => {
            if (img.complete && img.naturalWidth > 0) return img
            return new Promise((resolve, reject) => {
                img.addEventListener("load", () => resolve(img), { once: true })
                img.addEventListener("error", () => reject(new Error(`Failed to load ${src}`)), { once: true })
            })
        },
    )
}

function startShader(gl, type, source) {
    const shader = gl.createShader(type)
    if (!shader) return null
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    return shader
}

function createFaceRenderer(slot) {
    const canvas = document.createElement("canvas")
    Object.assign(canvas.style, {
        display: "block",
        width: "100%",
        height: "100%",
        pointerEvents: "none",
    })
    const gl = canvas.getContext("webgl2", {
        alpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        premultipliedAlpha: true,
    })
    if (!gl) return null

    const parallelExt = gl.getExtension("KHR_parallel_shader_compile")
    const vs = startShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER)
    const fs = startShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER)
    if (!vs || !fs) {
        if (vs) gl.deleteShader(vs)
        if (fs) gl.deleteShader(fs)
        return null
    }
    const program = gl.createProgram()
    if (!program) {
        gl.deleteShader(vs)
        gl.deleteShader(fs)
        return null
    }
    gl.attachShader(program, vs)
    gl.attachShader(program, fs)
    gl.linkProgram(program)

    let shadersDeleted = false
    const deleteShaders = () => {
        if (shadersDeleted) return
        shadersDeleted = true
        gl.deleteShader(vs)
        gl.deleteShader(fs)
    }

    let vao = null
    let buffer = null
    let loc = null
    let samplerLocs = null

    const eyeBuf = new Float32Array(8)
    const browBuf = new Float32Array(8)
    const cheekBuf = new Float32Array(8)
    const dustPos = new Float32Array(FACE_DUST_COUNT * 2)
    const dustMeta = new Float32Array(FACE_DUST_COUNT * 4)
    fillFaceDust(0, dustPos, dustMeta)

    const textures = []
    let released = false
    let ready = false
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))
    const waitProgram = () => {
        if (released || gl.isContextLost()) return Promise.resolve(false)
        if (!parallelExt) return Promise.resolve(true)
        return new Promise((resolve) => {
            const poll = () => {
                if (released || gl.isContextLost()) {
                    resolve(false)
                    return
                }
                if (gl.getProgramParameter(program, parallelExt.COMPLETION_STATUS_KHR)) {
                    resolve(true)
                    return
                }
                requestAnimationFrame(poll)
            }
            requestAnimationFrame(poll)
        })
    }

    const resize = () => {
        if (released) return
        const rect = slot.getBoundingClientRect()
        const dpr = Math.min(MAX_PIXEL_RATIO, window.devicePixelRatio || 1)
        const w = Math.max(1, Math.round(rect.width * dpr))
        const h = Math.max(1, Math.round(rect.height * dpr))
        if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w
            canvas.height = h
        }
        gl.viewport(0, 0, canvas.width, canvas.height)
    }

    return {
        canvas,
        resize,
        async load() {
            const [compiled, images] = await Promise.all([
                waitProgram(),
                Promise.all(FACE_PARTS.map((part) => loadImage(part.src))),
            ])
            if (released || !compiled || gl.isContextLost()) return false
            deleteShaders()
            if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false

            vao = gl.createVertexArray()
            buffer = gl.createBuffer()
            const aPos = gl.getAttribLocation(program, "aPos")
            gl.bindVertexArray(vao)
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
            gl.enableVertexAttribArray(aPos)
            gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0)
            loc = {
                time: gl.getUniformLocation(program, "uTime"),
                wake: gl.getUniformLocation(program, "uWake"),
                glow: gl.getUniformLocation(program, "uGlow"),
                blink: gl.getUniformLocation(program, "uBlink"),
                eye: gl.getUniformLocation(program, "uEye"),
                brow: gl.getUniformLocation(program, "uBrow"),
                cheek: gl.getUniformLocation(program, "uCheek"),
                gaze: gl.getUniformLocation(program, "uGaze"),
                view: gl.getUniformLocation(program, "uView"),
                charge: gl.getUniformLocation(program, "uCharge"),
                mistTurn: gl.getUniformLocation(program, "uMistTurn"),
                dustPos: gl.getUniformLocation(program, "uDustPos"),
                dustMeta: gl.getUniformLocation(program, "uDustMeta"),
            }
            samplerLocs = FACE_PARTS.map((part) => gl.getUniformLocation(program, part.uniform))

            gl.useProgram(program)
            gl.bindVertexArray(vao)
            gl.disable(gl.BLEND)
            gl.disable(gl.DEPTH_TEST)
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
            const CHUNK_SIZE = 3
            for (let i = 0; i < images.length; i++) {
                if (released) return false
                const tex = gl.createTexture()
                gl.activeTexture(gl.TEXTURE0 + i)
                gl.bindTexture(gl.TEXTURE_2D, tex)
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, images[i])
                gl.generateMipmap(gl.TEXTURE_2D)
                gl.uniform1i(samplerLocs[i], i)
                textures.push(tex)
                if ((i + 1) % CHUNK_SIZE === 0 && i + 1 < images.length) {
                    await nextFrame()
                    if (released) return false
                    gl.useProgram(program)
                }
            }
            gl.bindVertexArray(vao)
            ready = true
            return true
        },
        attach() {
            if (released || !ready) return
            if (!canvas.isConnected) slot.append(canvas)
            resize()
        },
        setVisible(on) {
            canvas.style.display = on ? "block" : "none"
        },
        render(frame) {
            if (released || !ready) return
            const { time, wake, state, glow, charge, chargeLevel, viewX, viewY } = frame
            gl.useProgram(program)

            gl.uniform1f(loc.time, time)
            gl.uniform1f(loc.wake, wake)
            gl.uniform1f(loc.glow, glow)
            gl.uniform1f(loc.blink, state.blink)

            const [e0, e1] = state.eyes
            eyeBuf[0] = e0.x
            eyeBuf[1] = e0.y
            eyeBuf[2] = e0.scaleX
            eyeBuf[3] = e0.scaleY
            eyeBuf[4] = e1.x
            eyeBuf[5] = e1.y
            eyeBuf[6] = e1.scaleX
            eyeBuf[7] = e1.scaleY
            gl.uniform4fv(loc.eye, eyeBuf)

            const [b0, b1] = state.brows
            browBuf[0] = b0.x
            browBuf[1] = b0.y
            browBuf[2] = Math.cos(-b0.turn)
            browBuf[3] = Math.sin(-b0.turn)
            browBuf[4] = b1.x
            browBuf[5] = b1.y
            browBuf[6] = Math.cos(-b1.turn)
            browBuf[7] = Math.sin(-b1.turn)
            gl.uniform4fv(loc.brow, browBuf)

            const [c0, c1] = state.cheeks
            cheekBuf[0] = c0.x
            cheekBuf[1] = c0.y
            cheekBuf[2] = Math.cos(-c0.turn)
            cheekBuf[3] = Math.sin(-c0.turn)
            cheekBuf[4] = c1.x
            cheekBuf[5] = c1.y
            cheekBuf[6] = Math.cos(-c1.turn)
            cheekBuf[7] = Math.sin(-c1.turn)
            gl.uniform4fv(loc.cheek, cheekBuf)

            gl.uniform2f(loc.gaze, state.gaze.x, state.gaze.y)
            gl.uniform2f(loc.view, viewX, viewY)
            gl.uniform2f(loc.charge, charge, chargeLevel)
            if (wake > 0) {
                const mistAngle = time * MIST_SPEED
                gl.uniform2f(loc.mistTurn, Math.cos(mistAngle), Math.sin(mistAngle))
                fillFaceDust(time, dustPos, dustMeta)
            } else {
                gl.uniform2f(loc.mistTurn, 1, 0)
            }
            gl.uniform2fv(loc.dustPos, dustPos)
            gl.uniform4fv(loc.dustMeta, dustMeta)

            gl.clearColor(0, 0, 0, 0)
            gl.clear(gl.COLOR_BUFFER_BIT)
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
        },
        release() {
            if (released) return
            released = true
            ready = false
            for (const tex of textures) gl.deleteTexture(tex)
            textures.length = 0
            if (vao) gl.deleteVertexArray(vao)
            if (buffer) gl.deleteBuffer(buffer)
            deleteShaders()
            gl.deleteProgram(program)
            gl.getExtension("WEBGL_lose_context")?.loseContext()
            canvas.remove()
        },
    }
}

function createCapLayer(conductor) {
    let active = false
    const makeLayer = (el, origin) => {
        Object.assign(el.style, {
            position: "absolute",
            inset: "0",
            width: "100%",
            height: "100%",
            maxWidth: "none",
            transformOrigin: origin,
            willChange: active ? "transform" : "",
            pointerEvents: "none",
        })
        return el
    }
    const box = makeLayer(document.createElement("div"), "49.7% 45%")
    box.style.zIndex = "3"
    box.dataset.fxCap = ""
    box.setAttribute("aria-hidden", "true")
    let fanEl = null
    let foldEl = null
    let released = false
    let lastBoxTf = ""
    let lastFanTf = ""
    let lastFoldTf = ""

    const tf = (part) =>
        `scale(${part.scaleX.toFixed(5)}, ${part.scaleY.toFixed(5)}) rotate(${part.turn.toFixed(5)}rad)`

    return {
        async load() {
            const [fan, fold, seat] = await Promise.all([
                loadImage(CAP_FAN_SRC),
                loadImage(CAP_FOLD_SRC),
                loadImage(CAP_SEAT_SRC),
            ])
            if (released) return false
            fan.alt = ""
            fold.alt = ""
            seat.alt = ""
            fanEl = makeLayer(fan, "49.7% 33.5%")
            foldEl = makeLayer(fold, "49.7% 33.5%")
            makeLayer(seat, "49.7% 33.5%").style.willChange = ""
            box.append(fanEl, foldEl, seat)
            return true
        },
        attach() {
            if (released || !fanEl || !foldEl) return
            if (!box.isConnected) conductor.append(box)
        },
        setVisible(on) {
            box.style.display = on ? "" : "none"
        },
        setActive(on) {
            active = on
            const wc = on ? "transform" : ""
            box.style.willChange = wc
            if (fanEl) fanEl.style.willChange = wc
            if (foldEl) foldEl.style.willChange = wc
        },
        render({ whole, fan, fold }) {
            if (released || !fanEl || !foldEl) return
            const nextBox = tf(whole)
            if (nextBox !== lastBoxTf) {
                lastBoxTf = nextBox
                box.style.transform = nextBox
            }
            const nextFan = tf(fan)
            if (nextFan !== lastFanTf) {
                lastFanTf = nextFan
                fanEl.style.transform = nextFan
            }
            const nextFold = tf(fold)
            if (nextFold !== lastFoldTf) {
                lastFoldTf = nextFold
                foldEl.style.transform = nextFold
            }
        },
        release() {
            released = true
            box.remove()
        },
    }
}

function createBowLayer(conductor, mascot) {
    const body = document.createElement("canvas")
    body.dataset.fxBowBody = ""
    body.setAttribute("aria-hidden", "true")
    Object.assign(body.style, {
        position: "absolute",
        inset: "0",
        zIndex: "1",
        width: "100%",
        height: "100%",
        pointerEvents: "none",
    })
    let bowEl = null
    let released = false
    let active = false
    let lastTransform = ""

    return {
        async load() {
            const mascotReady =
                mascot.complete && mascot.naturalWidth > 0
                    ? Promise.resolve(mascot)
                    : loadImage(mascot.currentSrc || mascot.src)
            const [painted, bowImg, underImg] = await Promise.all([
                mascotReady,
                loadImage(BOW_SRC),
                loadImage(BOW_UNDER_SRC),
            ])
            if (released) return false
            body.width = bowImg.naturalWidth
            body.height = bowImg.naturalHeight
            const pen = body.getContext("2d")
            if (!pen) return false
            pen.drawImage(painted, 0, 0, body.width, body.height)
            pen.globalCompositeOperation = "destination-out"
            pen.drawImage(bowImg, 0, 0, body.width, body.height)
            pen.globalCompositeOperation = "source-over"
            pen.drawImage(underImg, 0, 0, body.width, body.height)

            bowImg.alt = ""
            bowImg.dataset.fxBow = ""
            bowImg.setAttribute("aria-hidden", "true")
            Object.assign(bowImg.style, {
                position: "absolute",
                inset: "0",
                zIndex: "4",
                width: "100%",
                height: "100%",
                maxWidth: "none",
                transformOrigin: "49.23% 94.51%",
                willChange: active ? "transform" : "",
                pointerEvents: "none",
            })
            bowEl = bowImg
            return true
        },
        attach() {
            if (released || !bowEl) return
            if (!body.isConnected) mascot.after(body)
            if (!bowEl.isConnected) conductor.append(bowEl)
            mascot.style.visibility = "hidden"
        },
        setVisible(on) {
            body.style.display = on ? "" : "none"
            if (bowEl) bowEl.style.display = on ? "" : "none"
            mascot.style.visibility = on ? "hidden" : ""
        },
        setActive(on) {
            active = on
            if (bowEl) bowEl.style.willChange = on ? "transform" : ""
        },
        render(part) {
            if (released || !bowEl) return
            const next = `scale(${part.scaleX.toFixed(5)}, ${part.scaleY.toFixed(5)}) rotate(${part.turn.toFixed(5)}rad)`
            if (next !== lastTransform) {
                lastTransform = next
                bowEl.style.transform = next
            }
        },
        release() {
            released = true
            body.remove()
            bowEl?.remove()
            if (!conductor.querySelector("[data-fx-bow]")) mascot.style.visibility = ""
        },
    }
}

export function mountFluxerlyMascot(section) {
    const conductor = section.querySelector("[data-fx-conductor]")
    const mascot = section.querySelector("[data-fx-mascot]")
    const faceSlot = section.querySelector("[data-fx-face]")
    const visitBtn = section.querySelector(".fx-visit")
    if (!conductor || !mascot || !faceSlot) return { dispose() {} }

    const listening = new AbortController()
    const { signal } = listening
    const life = createFaceLife(seededRandom(4817))
    const face = createFaceRenderer(faceSlot)
    const cap = createCapLayer(conductor)
    const bow = createBowLayer(conductor, mascot)

    let disposed = false
    let running = false
    let paused = false
    let mounted = false
    let faceAttached = false
    let capAttached = false
    let bowAttached = false
    let attachRaf = 0
    let inView = false
    let rafId = 0
    let ptrRaf = 0
    let ptrX = 0
    let ptrY = 0
    let condRect = null
    let secRect = null
    let clockStart = -1
    let lastTime = -1
    let sceneTime = 0
    let faceFrom = Infinity
    let chargeAt = -1e9
    let joyAt = -1e9
    let pointerMoved = -1e9
    let pointerInside = false
    let headHovered = false
    let ctaHovered = false
    let glow = 0
    let viewX = 0
    let viewY = 0
    let targetViewX = 0
    let targetViewY = 0
    const gazeTarget = { x: 0, y: 0 }

    const faceMood = { time: 0, wake: 0, gaze: null, attention: 0, joy: 0, breath: 0, charge: 0 }
    const faceFrame = {
        time: 0,
        wake: 0,
        state: life.update(faceMood),
        glow: 0,
        charge: 0,
        chargeLevel: 0,
        viewX: 0,
        viewY: 0,
    }

    const invalidateRects = () => {
        condRect = null
        secRect = null
    }
    window.addEventListener("scroll", invalidateRects, { passive: true, signal })
    window.addEventListener("resize", invalidateRects, { passive: true, signal })

    const applyPointer = () => {
        ptrRaf = 0
        if (disposed) return
        if (!condRect) condRect = conductor.getBoundingClientRect()
        if (!secRect) secRect = section.getBoundingClientRect()
        const rect = condRect
        if (!rect.width || !rect.height) return
        const eyeX = rect.left + rect.width * 0.4837
        const eyeY = rect.top + rect.height * 0.5791
        const dx = (ptrX - eyeX) / (rect.width * 1.35)
        const dy = (ptrY - eyeY) / (rect.height * 0.95)
        gazeTarget.x = Math.max(-1, Math.min(1, dx))
        gazeTarget.y = Math.max(-1, Math.min(1, dy))

        const cardRect = secRect
        targetViewX = Math.max(-1, Math.min(1, ((ptrX - cardRect.left) / Math.max(1, cardRect.width)) * 2 - 1))
        targetViewY = Math.max(-1, Math.min(1, ((ptrY - cardRect.top) / Math.max(1, cardRect.height)) * 2 - 1))

        const relX = (ptrX - (rect.left + rect.width * 0.5)) / (rect.width * 0.44)
        const relY = (ptrY - (rect.top + rect.height * 0.5)) / (rect.height * 0.48)
        headHovered = relX * relX + relY * relY <= 1
        pointerInside = true
        pointerMoved = sceneTime
    }

    const updatePointer = (event) => {
        ptrX = event.clientX
        ptrY = event.clientY
        if (ptrRaf) return
        ptrRaf = requestAnimationFrame(applyPointer)
    }

    section.addEventListener("pointermove", updatePointer, { passive: true, signal })
    section.addEventListener(
        "pointerleave",
        () => {
            if (ptrRaf) {
                cancelAnimationFrame(ptrRaf)
                ptrRaf = 0
            }
            invalidateRects()
            pointerInside = false
            headHovered = false
            targetViewX = 0
            targetViewY = 0
        },
        { passive: true, signal },
    )
    conductor.addEventListener(
        "click",
        () => {
            if (!mounted || paused || !life.blink(sceneTime)) return
            chargeAt = sceneTime
            joyAt = sceneTime
        },
        { signal },
    )
    for (const on of ["pointerenter", "focus"]) {
        visitBtn?.addEventListener(
            on,
            () => {
                ctaHovered = true
                if (sceneTime - chargeAt > CHARGE_FILL + CHARGE_HOLD + CHARGE_FADE) chargeAt = sceneTime
            },
            { signal },
        )
    }
    for (const off of ["pointerleave", "blur"]) {
        visitBtn?.addEventListener(off, () => (ctaHovered = false), { signal })
    }

    const tick = (nowMs) => {
        rafId = 0
        if (disposed || !running || document.hidden || !inView) {
            stop()
            return
        }
        const now = nowMs / 1000
        if (clockStart < 0) clockStart = now
        const t = now - clockStart
        const dt = lastTime >= 0 ? Math.min(0.1, Math.max(0, t - lastTime)) : 0
        lastTime = t
        sceneTime = t

        const viewRate = pointerInside ? 7.5 : 2.6
        const viewStep = dt > 0 ? 1 - Math.exp(-dt * viewRate) : 0
        viewX += (targetViewX - viewX) * viewStep
        viewY += (targetViewY - viewY) * viewStep

        const targetGlow = headHovered || ctaHovered ? 1 : 0
        const glowStep = dt > 0 ? 1 - Math.exp(-dt * (targetGlow ? 5 : 3)) : 0
        glow += (targetGlow - glow) * glowStep

        const bob = -BOB_PIXELS * 0.5 * (1 - Math.cos((TAU * t) / BOB_SECONDS))
        const breath = 1 + BREATH_AMOUNT * 0.5 * (1 - Math.cos((TAU * t) / BREATH_SECONDS))
        const tilt = SWAY_DEGREES * Math.sin((TAU * t) / SWAY_DEGREES_SECONDS) + LEAN_DEGREES * viewX
        conductor.style.transform = `translate3d(${(-viewX * 4).toFixed(2)}px, ${bob.toFixed(2)}px, 0) rotate(${tilt.toFixed(3)}deg) scale(${breath.toFixed(5)})`

        if (t >= faceFrom) {
            const faceAge = t - faceFrom
            const wake = smoothstep(0, FACE_WAKE, faceAge)
            const arrival = faceFrom + lastArrival(faceAge)
            if (arrival > chargeAt && t - arrival < 0.25 && t - chargeAt > CHARGE_FILL + CHARGE_HOLD + CHARGE_FADE) {
                chargeAt = arrival
            }
            const charged = t - chargeAt
            const charge = smoothstep(0, CHARGE_FILL, charged)
            const chargeOut =
                1 - smoothstep(CHARGE_FILL + CHARGE_HOLD, CHARGE_FILL + CHARGE_HOLD + CHARGE_FADE, charged)
            const joy = Math.exp(-(t - joyAt) / 0.55)
            const contact = pointerInside && t - pointerMoved < GAZE_REST

            faceMood.time = t
            faceMood.wake = wake
            faceMood.gaze = contact ? gazeTarget : null
            faceMood.attention = glow
            faceMood.joy = joy
            faceMood.breath = 0.5 * (1 - Math.cos((TAU * t) / BREATH_SECONDS))
            faceMood.charge = charge * chargeOut

            const faceState = life.update(faceMood)
            faceFrame.time = t
            faceFrame.wake = wake
            faceFrame.state = faceState
            faceFrame.glow = Math.max(glow, joy * 0.85)
            faceFrame.charge = charge
            faceFrame.chargeLevel = Math.min(1, Math.max(0, charged) / 0.3) * chargeOut * wake
            faceFrame.viewX = viewX
            faceFrame.viewY = viewY

            face?.render(faceFrame)
            cap.render(faceState.cap)
            bow.render(faceState.bow)
        }

        rafId = requestAnimationFrame(tick)
    }

    const start = () => {
        if (running || disposed || paused || document.hidden || !inView) return
        running = true
        lastTime = -1
        conductor.style.willChange = "transform"
        cap.setActive(true)
        bow.setActive(true)
        rafId = requestAnimationFrame(tick)
    }

    const stop = () => {
        running = false
        if (rafId) {
            cancelAnimationFrame(rafId)
            rafId = 0
        }
        conductor.style.willChange = ""
        cap.setActive(false)
        bow.setActive(false)
    }

    const applyPaused = (on) => {
        paused = on
        if (on) {
            stop()
            conductor.style.transform = ""
            if (mounted) {
                if (faceAttached) face?.setVisible(false)
                if (capAttached) cap.setVisible(false)
                if (bowAttached) bow.setVisible(false)
                else mascot.style.visibility = ""
            }
            return
        }
        if (mounted) {
            if (faceAttached) {
                face?.setVisible(true)
                face?.resize()
                face?.render(faceFrame)
            }
            if (capAttached) cap.setVisible(true)
            if (bowAttached) bow.setVisible(true)
        }
        if (inView && !document.hidden) start()
    }

    const viewObserver = new IntersectionObserver((entries) => {
        inView = entries[entries.length - 1]?.isIntersecting ?? false
        if (inView) start()
        else stop()
    })
    viewObserver.observe(section)

    const resizeObserver = new ResizeObserver(() => {
        invalidateRects()
        face?.resize()
    })
    resizeObserver.observe(faceSlot)

    document.addEventListener(
        "visibilitychange",
        () => {
            if (document.hidden) stop()
            else start()
        },
        { signal },
    )

    void Promise.all([
        face ? face.load().catch(() => false) : Promise.resolve(false),
        cap.load().catch(() => false),
        bow.load().catch(() => false),
    ]).then(([faceOk, capOk, bowOk]) => {
        if (disposed) return
        attachRaf = requestAnimationFrame(() => {
            attachRaf = 0
            if (disposed) return
            mounted = true
            if (faceOk && face) {
                face.attach()
                faceAttached = true
                faceFrame.time = sceneTime
                faceFrame.wake = 0
                faceFrame.state = life.update(faceMood)
                faceFrame.glow = 0
                faceFrame.charge = 0
                faceFrame.chargeLevel = 0
                faceFrame.viewX = 0
                faceFrame.viewY = 0
                face.render(faceFrame)
            }
            if (capOk) {
                cap.attach()
                capAttached = true
            }
            if (bowOk) {
                bow.attach()
                bowAttached = true
            }
            faceFrom = sceneTime
            if (paused) {
                applyPaused(true)
                return
            }
            if (inView && !document.hidden) start()
        })
    })

    return {
        setPaused(on) {
            if (disposed) return
            const next = Boolean(on)
            if (next === paused) return
            applyPaused(next)
        },
        dispose() {
            if (disposed) return
            disposed = true
            if (attachRaf) {
                cancelAnimationFrame(attachRaf)
                attachRaf = 0
            }
            if (ptrRaf) {
                cancelAnimationFrame(ptrRaf)
                ptrRaf = 0
            }
            stop()
            listening.abort()
            viewObserver.disconnect()
            resizeObserver.disconnect()
            face?.release()
            cap.release()
            bow.release()
            conductor.style.transform = ""
            conductor.style.willChange = ""
        },
    }
}
