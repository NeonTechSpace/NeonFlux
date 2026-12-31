import { createHash } from "node:crypto"
import {
    MOTION_CAPTCHA_FPS,
    MOTION_CAPTCHA_GRID,
    SPARK_CHECK_MS,
    SPARK_FIRST_LIGHT,
    SPARK_KEY_SPEED,
    SPARK_PLAY_SPEED,
    SPARK_RIDE_MS,
    SPARK_SAMPLE_MS,
    SPARK_START,
    VERIFICATION_ATTEMPTS,
    WHIRL_RADIUS,
    type SparkSample,
} from "@neonflux/contracts/motion-captcha"
import {
    leavesTheStart,
    motionRandom,
    moveWhirl,
    restingWhirl,
    rideOn,
    SPARK_DRAIN,
    SPARK_FILL,
    SPARK_TOLERANCE,
    whirlAt,
    whirlWay,
    type SparkRide,
    type Whirl,
    type WhirlWay,
} from "../convex/motionCaptcha.ts"

// Offline players of the visual check. Each one rides a real way through the backend's own check, one request for every 400 ms, and gets back
// only the light that the page gets
export const TRIES = VERIFICATION_ATTEMPTS
const STEP = 1 / MOTION_CAPTCHA_FPS,
    TAU = Math.PI * 2
export const seedFor = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32)
type Point = { x: number; y: number }
/** Where a player holds the spark at a moment. `lights` are the answers so far and `way` is read only by players that see the dots */
type Player = (ms: number, lights: readonly number[], way: WhirlWay) => Point
const within = (value: number) => Math.max(0, Math.min(MOTION_CAPTCHA_GRID - 1, value))

/** The way a ride would use. The flash guard is left out, since it refuses ways by where the dots are and not by how they are played */
function chosenWay(seed: string, attempt: number) {
    let draw = 0
    while (!leavesTheStart(whirlWay(seed, attempt, draw))) draw++
    return draw
}
export function playTry(seed: string, attempt: number, player: Player): { won: boolean; seconds: number } {
    const draw = chosenWay(seed, attempt),
        way = whirlWay(seed, attempt, draw),
        lights: number[] = [SPARK_FIRST_LIGHT]
    let ride: SparkRide = { from: 0, field: 0, way: draw, startedAt: 0, t: 0, ...SPARK_START, light: SPARK_FIRST_LIGHT }
    for (let t = 0; t < SPARK_RIDE_MS;) {
        const path: SparkSample[] = []
        for (const until = t + SPARK_CHECK_MS; t < until;) {
            t += SPARK_SAMPLE_MS
            const { x, y } = player(t, lights, way)
            path.push({ x: within(x), y: within(y), t })
        }
        const result = rideOn(seed, attempt, ride, path, t)
        if (result.end) return { won: result.end === "won", seconds: result.ride.t / 1000 }
        ride = result.ride
        lights.push(Math.round(ride.light * 100) / 100)
    }
    return { won: false, seconds: SPARK_RIDE_MS / 1000 }
}

/** How a person plays: What they see comes late, is off by a slowly wandering error, and is carried out by a hand or keys that lag too */
export type Person = {
    /** Grid units the seen middle of the whirl is off, as a standard deviation in each direction */
    blur: number
    /** Seconds from the picture to the hand, and before they first react */
    delay: number
    react: number
    /** How much of the delay they make up for by seeing where the whirl goes */
    foresight: number
    /** Grid units of a shake at four to eight times a second */
    tremor?: number
    keys?: boolean
}
export const PEOPLE = {
    steady: { blur: 5, delay: 0.2, react: 0.4, foresight: 0.6 },
    ordinary: { blur: 7, delay: 0.26, react: 0.7, foresight: 0.5, tremor: 1 },
    touch: { blur: 9, delay: 0.28, react: 0.7, foresight: 0.4, tremor: 2 },
    keys: { blur: 6, delay: 0.3, react: 0.7, foresight: 0.5, keys: true },
    "strong tremor": { blur: 8, delay: 0.3, react: 0.8, foresight: 0.4, tremor: 7 },
    "slow device": { blur: 7, delay: 0.42, react: 1, foresight: 0.4, tremor: 1 },
    "weak sight": { blur: 11, delay: 0.36, react: 1.1, foresight: 0.3, tremor: 1 },
    "weak sight and a strong tremor": { blur: 11, delay: 0.36, react: 1.1, foresight: 0.3, tremor: 8 },
    careless: { blur: 10, delay: 0.32, react: 1.2, foresight: 0.3, tremor: 1.5 },
} satisfies Record<string, Person>
export function person(
    { blur, delay, react, foresight, tremor = 0, keys = false }: Person,
    random: () => number,
): Player {
    const chance = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(TAU * random()),
        shake = 4 + random() * 4,
        phase = random() * TAU
    let hand: Point = { ...SPARK_START },
        spark: Point = hand,
        before: Point = hand,
        off: Point = { x: 0, y: 0 },
        go: Point = { x: 0, y: 0 },
        frame = 0
    return (ms, _lights, way) => {
        for (; frame * STEP * 1000 < ms; frame++) {
            const t = frame * STEP * 1000,
                fade = STEP / 0.6,
                turn = (shake * TAU * t) / 1000 + phase,
                x = hand.x + tremor * Math.sin(turn) - spark.x,
                y = hand.y + tremor * Math.cos(turn * 1.13) - spark.y,
                // The page lets the spark follow the hand only this fast
                part = Math.min(1, (SPARK_PLAY_SPEED * STEP) / (Math.hypot(x, y) || 1))
            before = spark
            spark = { x: spark.x + x * part, y: spark.y + y * part }
            off = {
                x: off.x * (1 - fade) + blur * Math.sqrt(2 * fade) * chance(),
                y: off.y * (1 - fade) + blur * Math.sqrt(2 * fade) * chance(),
            }
            if (t < react * 1000) continue
            const seen = whirlAt(way, t - delay * 1000),
                earlier = whirlAt(way, t - delay * 1000 - 200),
                aim = {
                    x: seen.x + ((seen.x - earlier.x) * foresight * delay) / 0.2 + off.x - hand.x,
                    y: seen.y + ((seen.y - earlier.y) * foresight * delay) / 0.2 + off.y - hand.y,
                }
            if (keys) {
                // A new decision about every eighth of a second, in eight directions
                if (frame % 4 === 0)
                    go = {
                        x: Math.abs(aim.x) > 7 ? Math.sign(aim.x) : 0,
                        y: Math.abs(aim.y) > 7 ? Math.sign(aim.y) : 0,
                    }
                const reach = (SPARK_KEY_SPEED * STEP) / (Math.hypot(go.x, go.y) || 1)
                hand = { x: hand.x + go.x * reach, y: hand.y + go.y * reach }
            } else {
                const far = Math.hypot(aim.x, aim.y),
                    reach = Math.min(1, Math.min(SPARK_PLAY_SPEED, far / 0.12) * (STEP / (far || 1)))
                hand = { x: hand.x + aim.x * reach, y: hand.y + aim.y * reach }
            }
        }
        const part = 1 - (frame - ms / 1000 / STEP)
        return { x: before.x + (spark.x - before.x) * part, y: before.y + (spark.y - before.y) * part }
    }
}

/** The path that passed the check before this one: Along three waves from the left edge to the goal on the right */
function oldWave(random: () => number): Player {
    const waves = [30, 18, 10].map((base, index) => ({
        turns: index + 1,
        height: base + random() * 6,
        phase: random() * TAU,
    }))
    return (ms) => {
        const part = Math.min(1, ms / 10000)
        return {
            x: 24 + 208 * part,
            y:
                128 +
                Math.sin(Math.PI * part) ** 2 *
                    waves.reduce(
                        (sum, wave) => sum + wave.height * Math.sin(wave.turns * Math.PI * part + wave.phase),
                        0,
                    ),
        }
    }
}
/**
 * The strongest player without eyes. It knows this code, keeps a thousand whirls that fit the light it was told so far, and holds the
 * spark where most of them will be in the next moment
 */
export function feelingItsWay(random: () => number, count = 1000): Player {
    let whirls: Whirl[] = Array.from({ length: count }, () => restingWhirl(random)),
        spark: Point = { ...SPARK_START },
        aim: Point = spark,
        told = 0,
        frame = 0
    const frames = Math.round((SPARK_CHECK_MS / 1000) * MOTION_CAPTCHA_FPS),
        reach = (SPARK_PLAY_SPEED * SPARK_CHECK_MS) / 1000
    let paths: Float64Array[] = []
    const along = (from: Point, to: Point, at: number) => {
        const far = Math.hypot(to.x - from.x, to.y - from.y),
            part = far ? Math.min(1, (at * STEP * SPARK_PLAY_SPEED) / far) : 1
        return { x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part }
    }
    const holds = (path: Float64Array, at: number, place: Point) =>
        (path[at * 2]! - place.x) ** 2 + (path[at * 2 + 1]! - place.y) ** 2 <= SPARK_TOLERANCE ** 2
    return (ms, lights) => {
        if (lights.length > told) {
            if (told) {
                // Whirls that do not explain the change of the light are replaced by ones that do
                const change = lights[told]! - lights[told - 1]!,
                    drain = -SPARK_CHECK_MS / 1000 / SPARK_DRAIN,
                    fill = SPARK_CHECK_MS / 1000 / SPARK_FILL,
                    inside = (change - drain) / (fill - drain),
                    weights = paths.map((path) => {
                        let held = 0
                        for (let at = 1; at <= frames; at++) held += Number(holds(path, at - 1, along(spark, aim, at)))
                        return Math.exp(-(((held / frames - inside) * frames) ** 2) / 2) + 1e-6
                    }),
                    all = weights.reduce((sum, weight) => sum + weight, 0)
                let at = 0,
                    sum = weights[0]!
                const pick = random() * (all / count)
                whirls = Array.from({ length: count }, (_, index) => {
                    while (sum < pick + (index * all) / count && at < count - 1) sum += weights[++at]!
                    const kept = whirls[at]!
                    return {
                        ...kept,
                        x: kept.x + random() * 2 - 1,
                        y: kept.y + random() * 2 - 1,
                        heading: kept.heading + (random() - 0.5) * 0.2,
                    }
                })
                spark = along(spark, aim, frames)
            }
            told = lights.length
            paths = whirls.map((whirl) => {
                const path = new Float64Array(frames * 2)
                for (let at = 0; at < frames; at++) {
                    moveWhirl(whirl, frame + at, random)
                    path[at * 2] = whirl.x
                    path[at * 2 + 1] = whirl.y
                }
                return path
            })
            frame += frames
            let best = -1
            for (let choice = 0; choice < 50; choice++) {
                const path = paths[Math.floor(random() * count)]!,
                    other = paths[choice % 2 ? Math.floor(random() * count) : paths.indexOf(path)]!,
                    at = Math.floor(frames / 2 + (random() * frames) / 2),
                    x = choice ? (path[at * 2]! + other[at * 2]!) / 2 : spark.x,
                    y = choice ? (path[at * 2 + 1]! + other[at * 2 + 1]!) / 2 : spark.y,
                    far = Math.hypot(x - spark.x, y - spark.y),
                    short = far > reach ? reach / far : 1,
                    place = { x: spark.x + (x - spark.x) * short, y: spark.y + (y - spark.y) * short },
                    early = along(spark, place, 3)
                let held = 0
                for (let index = 0; index < count; index += 2)
                    held += Number(holds(paths[index]!, 2, early)) + Number(holds(paths[index]!, frames - 1, place))
                if (held > best) {
                    best = held
                    aim = place
                }
            }
        }
        return along(spark, aim, (ms / 1000 - (frame - frames) * STEP) / STEP)
    }
}
/** Players that do not see the dots */
export const BLIND = {
    "resting spark": () => () => SPARK_START,
    "straight drag": (random) => {
        const heading = random() * TAU,
            speed = 15 + random() * 35
        return (ms) => {
            const far = Math.max(0, ms / 1000 - 1) * speed
            return { x: SPARK_START.x + Math.cos(heading) * far, y: SPARK_START.y + Math.sin(heading) * far }
        }
    },
    circle: (random) => {
        const from = random() * TAU,
            radius = 15 + random() * 60,
            turn = ((random() < 0.5 ? -1 : 1) * (15 + random() * 30)) / radius
        return (ms) => ({
            x: SPARK_START.x + radius * (Math.cos(from + (turn * ms) / 1000) - Math.cos(from)),
            y: SPARK_START.y + radius * (Math.sin(from + (turn * ms) / 1000) - Math.sin(from)),
        })
    },
    "old wave": oldWave,
    "another ride replayed": (random) => {
        const way = whirlWay(seedFor("replayed-" + random()), 1)
        return (ms) => whirlAt(way, ms)
    },
    "along the outside": (random) => {
        const side = random() * TAU
        return (ms, _lights, way) => {
            const whirl = whirlAt(way, ms)
            return {
                x: whirl.x + Math.cos(side) * (WHIRL_RADIUS + 2),
                y: whirl.y + Math.sin(side) * (WHIRL_RADIUS + 2),
            }
        }
    },
    "feeling its way by the light": (random) => feelingItsWay(random),
} satisfies Record<string, (random: () => number) => Player>

/** Plays links from one number to another. A link is won when any of its tries is */
export function playLinks(name: string, from: number, to: number) {
    const people: Record<string, Person> = PEOPLE,
        blind: Record<string, (random: () => number) => Player> = BLIND
    let tries = 0,
        triesWon = 0,
        linksWon = 0
    const seconds: number[] = []
    for (let link = from; link < to; link++) {
        const seed = seedFor("spark-link-" + link)
        for (let attempt = 1; attempt <= TRIES; attempt++) {
            const random = motionRandom(seedFor(`player-${name}-${link}-${attempt}`)),
                result = playTry(seed, attempt, people[name] ? person(people[name], random) : blind[name]!(random))
            tries++
            if (!result.won) continue
            triesWon++
            linksWon++
            seconds.push(result.seconds)
            break
        }
    }
    return { name, links: to - from, linksWon, tries, triesWon, seconds }
}
