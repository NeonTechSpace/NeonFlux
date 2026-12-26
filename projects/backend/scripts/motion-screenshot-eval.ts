import { mkdir, writeFile } from "node:fs/promises"
import { resolve, join } from "node:path"
import { crc32, deflateSync } from "node:zlib"
import { pathToFileURL } from "node:url"
import {
    fieldFrame,
    leavesTheStart,
    motionField,
    motionRandom,
    rasterizeMotionFrame,
    whirlWay,
    MOTION_CAPTCHA_PALETTE,
} from "../convex/motionCaptcha.ts"
import { WHIRL_RADIUS } from "@neonflux/contracts/motion-captcha"
import { BLIND, PEOPLE, playLinks, seedFor, TRIES } from "./motion-play-eval.ts"

export const PLACE_GUESSES = 8
/** The share of links that people with a hard time must win at least. All others must win nearly every one */
const HARD_FOR: Record<string, number> = { careless: 0.95, "weak sight": 0.93, "weak sight and a strong tremor": 0.75 }
export function wilson(hits: number, total: number): [number, number] {
    const z = 1.96,
        p = hits / total,
        divisor = 1 + (z * z) / total,
        center = (p + (z * z) / (2 * total)) / divisor
    const radius = (z / divisor) * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total))
    return [Math.max(0, center - radius), Math.min(1, center + radius)]
}
type Place = { x: number; y: number }
const SCALE = 1.25,
    WIDTH = 320
/** What one picture says about each place: How much of it is lit, how bright it is and how many edges it has */
export function screenshotScores(pixels: Uint8Array, places: Place[]) {
    const radius = Math.floor(WHIRL_RADIUS * SCALE)
    return places.map((place) => {
        let density = 0,
            contrast = 0,
            edges = 0,
            cells = 0
        for (let dy = -radius; dy <= radius; dy++)
            for (let dx = -radius; dx <= radius; dx++) {
                if (dx * dx + dy * dy > radius * radius) continue
                const at = Math.round(place.y * SCALE + dy) * WIDTH + Math.round(place.x * SCALE + dx),
                    value = pixels[at]!
                density += Number(value > 0)
                contrast +=
                    value > 0
                        ? MOTION_CAPTCHA_PALETTE[value * 3]! +
                          MOTION_CAPTCHA_PALETTE[value * 3 + 1]! +
                          MOTION_CAPTCHA_PALETTE[value * 3 + 2]!
                        : 0
                edges += Number(value !== pixels[at + 1]!)
                cells++
            }
        return { density: density / cells, contrast: contrast / cells, edges: edges / cells }
    })
}
/** What two pictures say: Whether the lit pixels around a place turn about it from one to the other */
function motionScores(before: Uint8Array, after: Uint8Array, places: Place[], turn: number) {
    const radius = Math.floor(WHIRL_RADIUS * SCALE)
    const turned = (place: Place, angle: number) => {
        let score = 0,
            cells = 0
        for (let dy = -radius; dy <= radius; dy++)
            for (let dx = -radius; dx <= radius; dx++) {
                const far = dx * dx + dy * dy
                if (far > radius * radius || far < (radius * radius) / 9) continue
                const x = place.x * SCALE + dx,
                    y = place.y * SCALE + dy,
                    value = before[Math.round(y) * WIDTH + Math.round(x)]!
                if (!value) continue
                const toX = place.x * SCALE + dx * Math.cos(angle) - dy * Math.sin(angle),
                    toY = place.y * SCALE + dx * Math.sin(angle) + dy * Math.cos(angle)
                cells++
                score += Number(after[Math.round(toY) * WIDTH + Math.round(toX)] === value)
            }
        return cells ? score / cells : 0
    }
    return places.map((place) => Math.max(turned(place, turn), turned(place, -turn)))
}
const rank = (scores: number[], random: () => number) =>
    scores.map((score, index) => ({ score: score + random() * 1e-9, index })).sort((a, b) => b.score - a.score)[0]!
        .index
export function evaluateCase(index: number) {
    const random = motionRandom(seedFor("whirl-evaluation-" + index)),
        answer = Math.floor(random() * PLACE_GUESSES),
        // Late enough that the whirl can be anywhere
        frame = 120 + Math.floor(random() * 240),
        ways = Array.from({ length: PLACE_GUESSES }, (_, guess) => {
            const seed = seedFor("whirl-candidate-" + index + "-" + guess)
            let draw = 0
            while (!leavesTheStart(whirlWay(seed, 1, draw))) draw++
            return { seed, way: whirlWay(seed, 1, draw) }
        }),
        places = ways.map(({ way }) => ({ x: way.x[frame]!, y: way.y[frame]! })),
        { seed, way } = ways[answer]!,
        field = motionField(seed),
        picture = (at: number) =>
            rasterizeMotionFrame(fieldFrame(field, at, { x: way.x[at]!, y: way.y[at]! }), SCALE).pixels
    const pixels = picture(frame),
        scores = screenshotScores(pixels, places)
    const guesses = Object.fromEntries(
        ["density", "contrast", "edges"].map((name) => [
            name,
            rank(
                scores.map((score) => score[name as keyof typeof score]),
                random,
            ),
        ]),
    )
    const planted = pixels.slice(),
        place = places[answer]!
    for (let dy = -20; dy <= 20; dy++)
        for (let dx = -20; dx <= 20; dx++)
            planted[Math.round(place.y * SCALE + dy) * WIDTH + Math.round(place.x * SCALE + dx)] = 1
    const control = rank(
        screenshotScores(planted, places).map((score) => score.density),
        random,
    )
    const recording = rank(motionScores(pixels, picture(frame + 1), places, (Math.PI * 4) / 120), random)
    return { answer, guesses, control, recording, pixels }
}
export function encodePng(pixels: Uint8Array): Buffer {
    const chunk = (name: string, data: Buffer) => {
        const body = Buffer.concat([Buffer.from(name), data]),
            length = Buffer.alloc(4),
            crc = Buffer.alloc(4)
        length.writeUInt32BE(data.length)
        crc.writeUInt32BE(crc32(body))
        return Buffer.concat([length, body, crc])
    }
    const header = Buffer.alloc(13)
    header.writeUInt32BE(320, 0)
    header.writeUInt32BE(320, 4)
    header[8] = 8
    header[9] = 2
    const rows = Buffer.alloc(320 * (1 + 320 * 3))
    for (let y = 0; y < 320; y++)
        for (let x = 0; x < 320; x++)
            for (let color = 0; color < 3; color++)
                rows[y * 961 + 1 + x * 3 + color] = MOTION_CAPTCHA_PALETTE[pixels[y * 320 + x]! * 3 + color]!
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk("IHDR", header),
        chunk("IDAT", deflateSync(rows)),
        chunk("IEND", Buffer.alloc(0)),
    ])
}
/** Creates a new output folder in the given parent, which is missing on a fresh clone. An existing folder is never reused */
export async function outputDirectory(parent: string, time: Date) {
    const directory = join(parent, "spark-evaluation-" + time.toISOString().replace(/[:.]/g, "-"))
    await mkdir(parent, { recursive: true })
    await mkdir(directory, { recursive: false })
    return directory
}
const share = (hits: number, total: number) => ({ hits, total, rate: hits / total, interval95: wilson(hits, total) })
async function main() {
    const count = Number(process.argv[2] ?? 200)
    if (!Number.isInteger(count) || count < 16 || count > 5000) throw new Error("Use 16 to 5000 screenshots and links")
    const directory = await outputDirectory(resolve("../web/.local"), new Date())
    const hits: Record<string, number> = { density: 0, contrast: 0, edges: 0, densityControl: 0, consecutiveFrames: 0 }
    for (let i = 0; i < count; i++) {
        const result = evaluateCase(i)
        for (const [name, guess] of Object.entries(result.guesses)) hits[name]! += Number(guess === result.answer)
        hits.densityControl! += Number(result.control === result.answer)
        hits.consecutiveFrames! += Number(result.recording === result.answer)
        if (i < 8) await writeFile(join(directory, "frame-" + i + ".png"), encodePng(result.pixels))
    }
    console.log("Evaluated " + count + " screenshots")
    const play = (name: string) => {
        const { links, linksWon, tries, triesWon, seconds } = playLinks(name, 0, count)
        seconds.sort((a, b) => a - b)
        console.log("Played " + count + " links as " + name)
        return {
            links: share(linksWon, links),
            tries: share(triesWon, tries),
            ...(seconds.length ? { medianSeconds: seconds[Math.floor(seconds.length / 2)] } : {}),
        }
    }
    const results = Object.fromEntries(Object.entries(hits).map(([name, value]) => [name, share(value, count)])),
        people = Object.fromEntries(Object.keys(PEOPLE).map((name) => [name, play(name)])),
        blind = Object.fromEntries(Object.keys(BLIND).map((name) => [name, play(name)]))
    const report = {
        chance: 1 / PLACE_GUESSES,
        placeGuesses: PLACE_GUESSES,
        results,
        triesPerLink: TRIES,
        people,
        blind,
        limits: "Offline raster attacks against eight places and simulated players against the backend's own check. No human trial and no external screenshot solver. Consecutive frames are outside the single-screenshot threat model",
    }
    await writeFile(join(directory, "report.json"), JSON.stringify(report, null, 2) + "\n")
    console.log(JSON.stringify(report, null, 2))
    console.log(directory)
    const best = Math.max(...["density", "contrast", "edges"].map((name) => results[name]!.rate)),
        upperChance = 1 / PLACE_GUESSES + 3 * Math.sqrt(((1 / PLACE_GUESSES) * (1 - 1 / PLACE_GUESSES)) / count),
        // Only a rate whose interval lies above one percent counts, so a small run does not fail by chance
        guessed = Object.values(blind).some(({ links }) => links.interval95[0] > 0.01),
        kept = Object.entries(people).some(([name, { links }]) => links.interval95[1] < (HARD_FOR[name] ?? 0.98))
    if (
        best > upperChance ||
        guessed ||
        kept ||
        results.densityControl!.rate < 0.8 ||
        results.consecutiveFrames!.rate < 0.5
    )
        process.exitCode = 1
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main()
