import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { test } from "node:test"
import {
    DUST,
    FALLING,
    LAYERS,
    MOUTH,
    PARTS,
    SPARK_CALM,
    fallIn,
    gulp,
    mountFluxerlyMascot,
} from "../src/scripts/fluxerly-mascot.js"

const HOLE = { x: 1050, y: 1466.5, radius: 82 }
const at = (age, from = MOUTH) => {
    const path = new Float32Array(FALLING * 4)
    const look = new Float32Array(FALLING * 4)
    fallIn(20, age, { ...from, color: [245, 185, 98] }, path, look)
    const sizes = Array.from({ length: FALLING }, (_, i) => look[i * 4 + 3])
    const [flare, , light, swell] = gulp(age)
    return { sizes, shown: sizes.filter((size) => size > 0).length, head: path.slice(DUST * 4), flare, light, swell }
}
const ages = Array.from({ length: 200 }, (_, i) => i * 0.02)

test("The black hole is quiet before a spark and calm again after it", () => {
    for (const age of [-1e9, -1, 0, SPARK_CALM, 1e9]) {
        const { shown, flare, light, swell } = at(age)
        assert.deepEqual([shown, flare, light, swell], [DUST, 0, 0, 0], `at ${age} s`)
    }
})

test("The shader, which stops at the first hidden piece, misses none that show", () => {
    for (const from of [MOUTH, { x: 600, y: 860 }])
        for (const age of ages) {
            const { sizes, shown } = at(age, from)
            assert.ok(
                sizes.slice(0, shown).every((size) => size > 0),
                `at ${age.toFixed(2)} s`,
            )
        }
})

test("A spark sets off from where it was dropped, and the disk flares only once it has reached the hole", () => {
    for (const from of [MOUTH, { x: 700, y: 1000 }, { x: 1450, y: 1250 }]) {
        const away = (age) => {
            const { head } = at(age, from)
            return [Math.hypot(head[0] - from.x, head[1] - from.y), Math.hypot(head[0] - HOLE.x, head[1] - HOLE.y)]
        }
        const first = ages.find((age) => at(age, from).shown > DUST)
        assert.ok(away(first)[0] < 12, `It starts ${away(first)[0].toFixed(0)} away from ${from.x}, ${from.y}`)
        const flares = ages.map((age) => at(age, from).flare)
        const lit = flares.findIndex((flare) => flare > 0)
        assert.ok(away(ages[lit])[1] < HOLE.radius * 1.5, "The disk flares before the spark is there")
        // Once at its brightest the light sinks without a jump
        const brightest = flares.indexOf(Math.max(...flares))
        assert.ok(flares[brightest] > 0.8)
        for (let i = brightest + 1; i < flares.length; i++)
            assert.ok(flares[i] <= flares[i - 1] && flares[i - 1] - flares[i] < 0.1, `at ${ages[i].toFixed(2)} s`)
    }
})

// Without one of them the conductor would silently stay a picture
test("Every picture the living conductor loads is there", () => {
    const art = new URL("../public/art/fluxerly/", import.meta.url)
    const files = ["mascot.webp", ...LAYERS.map((name) => `${name}.avif`)]
    for (const name of Object.keys(PARTS)) files.push(`face/${name}.${name === "glass" ? "webp" : "avif"}`)
    for (const file of files) assert.ok(existsSync(new URL(file, art)), file)
})

test("A page without the conductor's parts mounts nothing and can still be paused", () => {
    mountFluxerlyMascot({ querySelector: () => null }).setPaused(true)
})
