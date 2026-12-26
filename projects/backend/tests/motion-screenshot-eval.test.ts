import assert from "node:assert/strict"
import { test } from "node:test"
import { mkdtemp, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
    evaluateCase,
    encodePng,
    outputDirectory,
    wilson,
    screenshotScores,
    PLACE_GUESSES,
} from "../scripts/motion-screenshot-eval.ts"
import { BLIND, PEOPLE, playLinks } from "../scripts/motion-play-eval.ts"

test("single-frame attacks use public raster pixels and controls expose planted density and motion", () => {
    let density = 0,
        motion = 0
    for (let i = 0; i < 16; i++) {
        const result = evaluateCase(i)
        assert.equal(result.pixels.length, 320 * 320)
        assert.ok(Object.values(result.guesses).every((guess) => guess >= 0 && guess < PLACE_GUESSES))
        density += Number(result.control === result.answer)
        motion += Number(result.recording === result.answer)
        if (i === 0) {
            const image = encodePng(result.pixels)
            assert.equal(image.subarray(1, 4).toString(), "PNG")
            assert.equal(image.readUInt32BE(16), 320)
        }
    }
    assert.ok(density >= 14, density + " density controls")
    assert.ok(motion >= 8, motion + " motion controls")
    assert.deepEqual(screenshotScores(new Uint8Array(320 * 320), [{ x: 128, y: 128 }]), [
        { density: 0, contrast: 0, edges: 0 },
    ])
})
test("people who see the whirl keep the spark in it, also with weak sight, a tremor, a finger, keys or a slow device", () => {
    for (const name of Object.keys(PEOPLE)) {
        const { links, linksWon } = playLinks(name, 0, 20)
        assert.ok(linksWon >= (name === "weak sight and a strong tremor" ? 14 : 18), `${name}: ${linksWon} of ${links}`)
    }
})
test("nobody gets in without seeing it: Resting, dragging, circling, old or copied ways, riding along the outside or feeling for it", () => {
    for (const name of Object.keys(BLIND)) {
        const { links, linksWon } = playLinks(name, 0, name.startsWith("feeling") ? 20 : 100)
        assert.ok(linksWon <= 1, `${name}: ${linksWon} of ${links}`)
    }
})
test("Wilson intervals retain sampling uncertainty", () => {
    const [low, high] = wilson(25, 200)
    assert.ok(low < 0.125 && high > 0.125)
})
test("the output folder is created with its missing parent and an existing one is never reused", async () => {
    const root = await mkdtemp(join(tmpdir(), "neonflux-screenshots-"))
    try {
        const parent = join(root, "web", ".local"),
            time = new Date(0)
        const directory = await outputDirectory(parent, time)
        assert.ok((await stat(directory)).isDirectory())
        await assert.rejects(outputDirectory(parent, time), { code: "EEXIST" })
    } finally {
        await rm(root, { recursive: true, force: true })
    }
})
