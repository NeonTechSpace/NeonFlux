// Draws the pictures a chat shows for a shared page: `node scripts/previews.mjs`. A feature page gets its own art and headline, every other
// page the robot. Run it after a headline, a short line or a picture changed. It needs the Chromium of the dashboard's browser tests
import { mkdirSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { FE, featureArea } from "../src/features.js"
import { OBJECTS } from "../src/pictures.js"
import { featureShare, shareImage } from "../src/seo.js"

const root = new URL("..", import.meta.url)
const { chromium } = createRequire(new URL("../web/package.json", root))("playwright")
const inline = (path, type) => `data:${type};base64,${readFileSync(new URL(path, root)).toString("base64")}`
const font = (name, file) =>
    `@font-face { font-family: ${name}; src: url(${inline(`src/fonts/${file}.woff2`, "font/woff2")}); font-weight: 200 800 }`
const styles = `
${font("Bricolage", "bricolage")}
${font("Atkinson", "atkinson")}
* { box-sizing: border-box; margin: 0 }
body { position: relative; display: grid; grid-template-columns: 690px 1fr; width: 1280px; height: 640px; overflow: hidden;
    background: radial-gradient(620px 520px at 985px 340px, rgb(var(--c-rgb) / 0.3), transparent), #0a0b16; color: #f2f3fa }
.flow { position: absolute; left: 836px; top: -330px; width: 300px; height: 1300px; rotate: 9deg; opacity: 0.85;
    background: linear-gradient(90deg, #6ea0ff, var(--c) 42%, #a884ff 88%);
    mask: url(${inline("public/art/flow.webp", "image/webp")}) center top / 300px 600px repeat-y }
.words { position: relative; display: flex; flex-direction: column; padding: 66px 0 62px 78px }
.name { display: flex; align-items: center; gap: 16px; font: 700 42px/1 Bricolage; letter-spacing: -0.024em }
.name img { height: 46px }
.name b { font-weight: inherit; background: linear-gradient(90deg, #6ea0ff, #b07fff 58%, #ff7ac0); background-clip: text; color: transparent }
h1 { margin: auto 0 24px; font: 640 88px/0.98 Bricolage; letter-spacing: -0.04em; text-wrap: balance }
p { max-width: 21em; color: #c9cce4; font: 400 30px/1.36 Atkinson; text-wrap: balance }
.at { margin: auto 0 0; color: var(--c); font: 600 25px/1 Atkinson }
.thing { position: relative; display: grid; place-items: center; padding-right: 60px }
.thing img { max-width: 440px; max-height: 440px; filter: drop-shadow(0 30px 50px rgb(3 4 14 / 0.6)) }
.home h1 { margin: auto 0 20px; font-size: 132px; line-height: 0.95 }
.home h1 b { font-weight: inherit; background: linear-gradient(90deg, #6ea0ff, #b07fff 58%, #ff7ac0); background-clip: text; color: transparent }
.home p { font-size: 34px }
.home .thing img { max-width: 500px; max-height: 520px }`

const browser = await chromium.launch()
try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 640 } })
    mkdirSync(new URL("public/previews/", root), { recursive: true })
    const draw = async ({ color, rgb, words, thing, kind = "" }, share, file) => {
        await page.setContent(`<!doctype html><style>${styles}</style><body class="${kind}" style="--c:${color};--c-rgb:${rgb}">
            <div class="flow"></div>
            <div class="words">${words}<div class="at">neonflux.neontechspace.com</div></div>
            <div class="thing"><img src="${inline(`public/art/${thing}.webp`, "image/webp")}"></div>`)
        await page.evaluate(() =>
            Promise.all([document.fonts.ready, ...[...document.images].map((image) => image.decode())]),
        )
        await page.screenshot({ path: new URL(`public${share.path}`, root).pathname, ...file })
    }
    for (const feature of FE) {
        const words = `<div class="name"><img src="${inline("public/brand-mark.webp", "image/webp")}"><span>Neon<b>Flux</b></span></div>
            <h1>${feature.h}</h1>
            <p>${feature.l}</p>`
        await draw({ ...featureArea(feature), words, thing: `big/${OBJECTS[feature.k]}` }, featureShare(feature), {
            type: "jpeg",
            quality: 84,
        })
    }
    const words = "<h1>Neon<b>Flux</b></h1><p>The open-source Fluxer bot for your whole server</p>"
    await draw({ color: "#8f9bff", rgb: "124 120 255", words, thing: "bot", kind: "home" }, shareImage, { type: "png" })
} finally {
    await browser.close()
}
