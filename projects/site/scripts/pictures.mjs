// Makes the smaller pictures from public/art/big/ after one of those was added or redrawn: `node scripts/pictures.mjs`
//
//   things/  400 px AVIF, for the homepage's stage and the docs
//   small/   176 px WebP, for menus
//
// A source is 640 px on its longer side, which is enough for the 300 px an object gets on its own page
import { mkdirSync, readdirSync } from "node:fs"
import { createRequire } from "node:module"
import { OBJECTS } from "../src/pictures.js"

const art = new URL("../public/art/", import.meta.url).pathname
const require = createRequire(import.meta.url)
// Astro brings the encoder along
const sharp = createRequire(require.resolve("astro/package.json"))("sharp")

for (const folder of ["things", "small"]) mkdirSync(`${art}${folder}`, { recursive: true })
for (const file of readdirSync(`${art}big`).filter((name) => name.endsWith(".webp"))) {
    const name = file.replace(".webp", "")
    const fit = (size) => sharp(`${art}big/${file}`).resize(size, size, { fit: "inside", withoutEnlargement: true })
    await fit(400).avif({ quality: 58, effort: 6 }).toFile(`${art}things/${name}.avif`)
    // Only the object of a feature stands in the menus
    if (Object.values(OBJECTS).includes(name))
        await fit(176).webp({ quality: 82, alphaQuality: 90 }).toFile(`${art}small/${name}.webp`)
}
