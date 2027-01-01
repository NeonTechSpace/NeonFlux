import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { AREAS } from "../src/areas.js"
import { cut, readClaims } from "../src/excerpts.js"
import { BOX, FE, featureArea, featureDocs, featurePath } from "../src/features.js"
import { markAt } from "../src/scripts/place.js"
import { movedTo } from "../src/scripts/moved.js"
import { drawnTo, nextStep, settle } from "../src/scripts/steps.js"
import { readSize, SHARPNESS } from "../src/pictures.js"
import { along, fillRows } from "../src/scripts/flux/current.js"
import { boxPose, createSway } from "../src/scripts/flux/box.js"
import { BIRTH, birthAt, doorAt, LEAVES, openDoorAt } from "../src/scripts/flux/door.js"
import { EYE } from "../src/scripts/flux/space.js"
import { fieldFor, float, lanes } from "../src/scripts/flux/things.js"

// These read the build, so run them after `pnpm run build`
const dist = new URL("../dist/", import.meta.url).pathname
const astroDir = join(dist, "_astro")
const assetFiles = readdirSync(astroDir)
const assets = assetFiles.map((name) => readFileSync(join(astroDir, name), "utf8"))
const cssAssets = assetFiles
    .filter((name) => name.endsWith(".css"))
    .map((name) => readFileSync(join(astroDir, name), "utf8"))
    .join("\n")
const page = readFileSync(join(dist, "index.html"), "utf8")
const built = [page, ...assets].join("\n")

test("Dashboard links use the configured address or the public setup guide", () => {
    const expectedDashboard = process.env.PUBLIC_DASHBOARD_URL?.trim() || "/docs/self-hosting/dashboard/"
    assert.ok(page.includes(`href="${expectedDashboard}"`))
    const target = new URL(expectedDashboard, "https://neonflux.neontechspace.com").href
    for (const file of ["llms.txt", "llms-full.txt"]) assert.ok(readFileSync(join(dist, file), "utf8").includes(target))
    if (!process.env.PUBLIC_DASHBOARD_URL?.trim()) {
        assert.ok(existsSync(join(dist, expectedDashboard, "index.html")))
        for (const file of readdirSync(dist, { recursive: true }).filter((name) => name.endsWith(".html"))) {
            assert.ok(
                !readFileSync(join(dist, file), "utf8").includes("https://dashboard.neonflux.neontechspace.com"),
                file,
            )
        }
    }
    const footer = /<footer class="foot">[\s\S]*?<\/footer>/.exec(page)?.[0]
    assert.ok(footer, "Homepage footer is missing")
    assert.ok(footer.includes(`href="${expectedDashboard}"`), "Homepage footer is missing the dashboard link")
    assert.doesNotMatch(built, /href=\\?["']\/dashboard/)
})

test("Every art and font file the page names is in the build", () => {
    const files = new Set(built.match(/\/(?:art|_astro)\/[\w./-]+\.(?:webp|avif|woff2)/g))
    assert.ok(files.size > 0)
    for (const file of files) assert.ok(existsSync(join(dist, file)), `${file} is missing`)
})

test("Every feature is one thing in the box, with its own place in the lanes", () => {
    assert.deepEqual(new Set(BOX.map(({ k }) => k)), new Set(FE.map(({ k }) => k)))
    const places = lanes(BOX.length).map(({ lane, start }) => `${lane} ${start.toFixed(3)}`)
    assert.equal(new Set(places).size, BOX.length, "Two things would float in the same place")
    for (const { k } of BOX) {
        const link = page.match(new RegExp(`<a [^>]*data-key="${k}"[^>]*>`))?.[0]
        assert.ok(link?.includes(`href="${featurePath(FE.find((feature) => feature.k === k))}"`), `${k} leads nowhere`)
    }
})

test("The things come out one after the other, stay on the screen and go back in the same way", () => {
    const order = lanes(BOX.length)
    for (const [width, height] of [
        [1920, 900],
        [2560, 1100],
        [390, 700],
        [344, 740],
        [690, 690],
        [414, 640],
    ]) {
        const field = fieldFor({ width, height })
        const at = (out, clock = 0) =>
            float({
                things: BOX.map((thing, i) => ({ ...thing, lane: order[i] })),
                field,
                mouth: { x: width / 2, y: height / 2, wide: 100 },
                inside: () => ({ x: width / 2, y: height * 0.6, size: 30, depth: 0 }),
                out,
                clock,
                time: clock,
            })
        assert.ok(at(0).every(({ boxed, gone }) => boxed && gone === 0))
        const half = at(0.5).map(({ gone }) => gone)
        assert.deepEqual(
            half,
            half.toSorted((a, b) => b - a),
            "A later thing overtakes an earlier one",
        )
        assert.ok(half[0] > 0.9 && half.at(-1) === 0)
        for (let clock = 0; clock < 400; clock += 7) {
            for (const { x, y, size, gone } of at(1, clock)) {
                assert.equal(gone, 1)
                assert.ok(x > 0 && x < width && y > 0 && y < height, `${width}x${height}: ${x} ${y} is off the screen`)
                assert.ok(size > 34 && size < 262, `${size} is not a calm size`)
            }
        }
    }
})

test("The current keeps to its way: Smooth between its points, steady past them and never darker than nothing", () => {
    const points = [
        { y: 0, x: 100, wide: 40, strong: 0, r: 1, g: 0, b: 0 },
        { y: 100, x: 300, wide: 60, strong: 1, r: 0, g: 1, b: 0 },
        { y: 300, x: 50, wide: 20, strong: 0, r: 0, g: 0, b: 1 },
    ]
    assert.equal(along(points, -50, "x"), 100)
    assert.equal(along(points, 100, "x"), 300)
    assert.equal(along(points, 900, "x"), 50)
    const before = along(points, 99.9, "x"),
        after = along(points, 100.1, "x")
    assert.ok(Math.abs(before - after) < 1)
    const rows = fillRows(new Float32Array(96 * 2 * 4), points, -100, 600)
    for (let i = 0; i < 96; i++) assert.ok(rows[i * 4 + 2] >= 0 && rows[i * 4 + 1] > 0)
})

test("No page shows a picture larger than its own pixels divided by one and a half", () => {
    const sizes = new Map()
    const pixels = (src) => {
        if (!sizes.has(src)) sizes.set(src, readSize(readFileSync(join(dist, src)).subarray(0, 4096)))
        return sizes.get(src)
    }
    let seen = 0
    const files = readdirSync(dist, { recursive: true }).map(String)
    for (const file of files.filter((name) => name.endsWith(".html"))) {
        const html = readFileSync(join(dist, file), "utf8")
        for (const [tag, src] of html.matchAll(/<img\b[^>]*\bsrc="(\/art\/[^"]+)"[^>]*>/g)) {
            // A lamp's light has no edge that could blur, and it is as large as the object under it
            if (src.startsWith("/art/lights/")) continue
            const [width, height] = pixels(src).map(Number)
            const real = `${src} has ${String(width)} by ${String(height)} pixels`
            seen++
            assert.match(tag, new RegExp(`\\bwidth="${String(width)}"`), `${file}: ${real}`)
            assert.match(tag, new RegExp(`\\bheight="${String(height)}"`), `${file}: ${real}`)
            const most = /max-width:min\(100%,(\d+)px\);max-height:(\d+)px/.exec(tag)
            assert.ok(most, `${file}: ${src} has no limit. Use components/Picture.astro`)
            assert.ok(Number(most[1]) <= width / SHARPNESS && Number(most[2]) <= height / SHARPNESS, `${file}: ${src}`)
        }
        for (const [tag, src, most] of html.matchAll(/<a\b[^>]*data-art="([^"]+)"[^>]*data-most="(\d+)"[^>]*>/g))
            assert.ok(Number(most) <= Math.max(...pixels(src)) / SHARPNESS, tag)
    }
    assert.ok(seen > 300)
    // A style that lifts the limit would undo it
    assert.doesNotMatch(`${page}\n${cssAssets}`, /max-(?:width|height):[^;}]*!important/)
})

test("The homepage avoids eager hidden art fetches, never preloads the things in the box, preloads fonts, and uses canonical feature links", () => {
    assert.doesNotMatch(page, /id="art"/)
    assert.doesNotMatch(page, /rel="alternate"[^>]*href="\/llms\.txt"/)
    assert.doesNotMatch(page, /<link\b[^>]*rel="preload"[^>]*href="\/art\/things\//)
    assert.match(page, /localStorage\.getItem\("nf\.motion"\)/)
    const docsPage = readFileSync(join(dist, "docs/index.html"), "utf8")
    const lostPage = readFileSync(join(dist, "404.html"), "utf8")
    for (const html of [page, docsPage, lostPage]) {
        const asked = [...html.matchAll(/<link rel="preload" href="([^"]+\.woff2)" as="font"/g)].map(([, href]) => href)
        assert.ok(asked.length >= 2)
        // A browser only profits when the styles name the same file, and only a name made from its content may be kept for good
        for (const href of asked) {
            assert.match(href, /^\/_astro\//)
            assert.ok(`${html}\n${cssAssets}`.includes(`url(${href})`), `${href} is asked for and not used`)
        }
    }
    assert.doesNotMatch(built, /href=\\?["']#f-/)
    assert.doesNotMatch(built, /\.toDataURL\(/)
    assert.doesNotMatch(built, /CURRENT_PROGRAM/)
})

test("A very tall window does not stretch the stage, and without scripts everything below it shows", () => {
    const css = page.replace(/\s/g, "")
    assert.match(css, /\.pin\{[^}]*--screen:min\(100svh,255vw\)/)
    assert.match(css, /\.pin\{[^}]*height:var\(--screen\)/)
    assert.match(page, /<noscript><link rel="stylesheet"/)
})

test("Every image across the homepage, feature pages and 404 page declares explicit width and height", () => {
    const pages = [
        ["/", page],
        ["/404.html", readFileSync(join(dist, "404.html"), "utf8")],
        ...FE.map((feature) => [
            featurePath(feature),
            readFileSync(join(dist, featurePath(feature), "index.html"), "utf8"),
        ]),
    ]
    for (const [route, html] of pages) {
        const imgs = [...html.matchAll(/<img\b[^>]*>/g)].map((m) => m[0])
        assert.ok(imgs.length > 0, `${route} rendered no images`)
        for (const tag of imgs) {
            assert.match(tag, /\bwidth="\d+"/, `${route} image missing width: ${tag}`)
            assert.match(tag, /\bheight="\d+"/, `${route} image missing height: ${tag}`)
        }
    }
})

test("The opening is short, and the box glides from the conductor's mouth to its place in one movement, without a jerk or a step back", () => {
    assert.ok(BIRTH <= 2.2, "People come back to this page")
    for (const [tall, side, high] of [
        [false, 4.9, 1.9],
        [true, 2, 2.6],
    ]) {
        const at = (seconds) => doorAt({ birth: birthAt(seconds), tall, room: { side, high } })
        const long = (step) => Math.hypot(...step)
        assert.ok(at(LEAVES).grown < 0.05)
        const places = Array.from(
            { length: Math.ceil((BIRTH - LEAVES) * 60) + 1 },
            (_, i) => at(Math.min(BIRTH, LEAVES + i / 60)).from,
        )
        const steps = places.slice(1).map((place, i) => place.map((way, k) => way - places[i][k]))
        assert.ok(
            steps.every((step, i) => i === 0 || long(step.map((way, k) => way - steps[i - 1][k])) < 0.03),
            "No jerk",
        )
        const end = steps.slice(steps.length / 2)
        assert.ok(
            end.every((step, i) => step[2] > 0 && (i === 0 || long(step) < long(end[i - 1]))),
            "Slower and slower, never back",
        )
        assert.ok(long(places.at(-1)) < 1e-9)
    }
    const { turn, here, high, light } = birthAt(BIRTH)
    assert.deepEqual([turn, here, high, light], [0, 1, 0, 0])
})
test("What stands behind the door moves against it as the door turns, the far more than the near", () => {
    // Where a look through the middle of the door ends in the place behind it, this far away
    const seen = (turned, far) => {
        const { frame, world, middle } = openDoorAt({ turned }).door,
            eye = [0, 0, EYE].map((side, i) => side - middle[i]),
            along = (from, way) => way.reduce((sum, side, i) => sum + side * frame[from + i], 0),
            look = [0, 3, 6].map((from) => -along(from, eye)),
            [x, , z] = [0, 1, 2].map((i) => look.reduce((sum, side, k) => sum + side * world[k * 3 + i], 0))
        return (x / -z) * far
    }
    assert.ok(Math.abs(seen(0, 9)) < 1e-6, "At rest one looks straight at the conductor")
    const [near, far] = [1.7, 13].map((away) => Math.abs(seen(0.1, away)))
    assert.ok(near > 0.1 && far > near * 5)
})
/** The water in a box that turns as the hand says, sixty times a second */
const waterOf = (seconds, turned) => {
    const swing = createSway()
    return Array.from({ length: seconds * 60 }, (_, i) => {
        const yaw = -0.5 + turned(i / 60)
        return swing(1 / 60, { at: [0, 0, 0], yaw, tip: 0, q: boxPose({ open: 0, yaw, pitch: 0.4 }).q })
    })
}
test("Left alone, the hole in the box sips: The rope of water grows up, is swallowed, tears and comes back", () => {
    const states = waterOf(26, () => 0),
        peaks = states.map(({ pull }) => pull[1]),
        torn = states.map(({ gap }) => gap[0] < 1),
        whole = states.filter(({ gap }) => gap[0] >= 1)
    assert.ok(Math.max(...peaks) > Math.min(...peaks) * 4, "The peak under it climbs and sinks")
    assert.equal(
        torn.filter((is, i) => i > 5 * 60 && is && !torn[i - 1]).length,
        states.filter(({ since }, i) => i > 5 * 60 && i < 25 * 60 && since < states[i - 1].since).length,
        "The rope tears after each time it swallows",
    )
    assert.ok(whole.length > states.length * 0.3, "And is whole for a good part of the time")
    assert.ok(Math.max(...states.map(({ pull }) => pull[2])) < 2.5, "It never drinks much by itself")
    assert.ok(
        states.every(({ down }, i) => i === 0 || down > states[i - 1].down),
        "Its inside never stands still",
    )
})
test("Whoever moves the box makes the hole drink, and it swallows, lets go and rests as soon as the box stands still", () => {
    const from = 7,
        to = 9,
        states = waterOf(15, (time) => (time > from ? 0.17 * Math.sin((Math.min(time, to) - from) * 7) : 0)),
        between = (a, b) => states.slice(a * 60, b * 60),
        flow = (list) => list.map(({ pull }) => pull[2])
    assert.ok(Math.max(...flow(between(from, from + 0.6))) > 3.4, "The rope gets thick at once")
    assert.ok(Math.min(...flow(between(from + 0.6, to))) > 3, "And stays so while the box is on its way")
    assert.ok(
        between(to, to + 1.2).some(({ since }) => since < 0.2),
        "It swallows once the box stands still",
    )
    assert.ok(Math.max(...flow(between(to + 1.4, to + 4))) < 1, "And does not go on by itself")
    assert.ok(
        between(to + 1, to + 2).some(({ gap }) => gap[0] < 1),
        "The rope tears",
    )
})
test("The door keeps clear of the words above it and the side of the screen, and the box still fits through", () => {
    const birth = { wide: 1, high: 1, left: 0 }
    for (const [tall, side, above] of [
        [false, 4.9, 1.9],
        [true, 2, 2.6],
        [false, 2.9, 2.1],
        [true, 1.9, 2],
    ]) {
        const { door } = doorAt({ birth, tall, room: { side, high: above } })
        assert.ok(
            door.pane.every((half) => half >= 1.5),
            `${side} ${above} leaves room for the box`,
        )
        for (const x of [-1, 1]) {
            const [px, py, pz] = [0, 1, 2].map(
                (i) => door.middle[i] + door.frame[i] * door.pane[0] * x + door.frame[i + 3] * door.pane[1],
            )
            assert.ok(
                (px * EYE) / (EYE - pz) <= side + 0.1 && (py * EYE) / (EYE - pz) <= above + 0.1,
                `${side} ${above} fits`,
            )
        }
    }
})
test("The first scroll opens the box and moves nothing, the next one leads to the evening, and nothing stays halfway", () => {
    const stops = [0, 1400]
    assert.equal(nextStep(0, 100, false, stops), "open")
    assert.equal(nextStep(0, 100, true, stops), 1400)
    assert.equal(nextStep(1400, 100, true, stops), null, "Below, the browser scrolls")
    assert.equal(nextStep(1400, -100, true, stops), 0, "One scroll up leads back to the open box")
    assert.equal(nextStep(1460, -100, true, stops), 0, "Also from a little further down")
    assert.equal(nextStep(2600, -100, true, stops), null)
    assert.equal(nextStep(0, -100, true, stops), "close", "And one more closes it")
    assert.equal(nextStep(0, -100, false, stops), null)
    assert.deepEqual(
        [600, 600, 0, 1400, 2000].map((y, i) => settle(y, i === 1 ? -1 : 1, stops)),
        [1400, 0, null, null, null],
    )
    assert.doesNotMatch(`${page}\n${cssAssets}`, /scroll-snap-type:\s*y\s+mandatory/)
})

test("The way between the box and the evening takes the same time on every screen, never goes too far and turns back softly", () => {
    const travel = (away, speed, rate, seconds) => {
        const way = [[away, speed]]
        for (let i = 0; i < seconds * rate; i++) way.push(drawnTo(...way.at(-1), 1 / rate))
        return way
    }
    const [slow, fast] = [20, 240].map((rate) => travel(-900, 0, rate, 0.3).at(-1))
    assert.ok(Math.abs(slow[0] - fast[0]) < 0.01 && Math.abs(slow[1] - fast[1]) < 0.01)
    const way = travel(-900, 0, 60, 1).map(([away]) => away)
    assert.ok(Math.abs(way.at(-1)) < 0.5, "It is there within a second")
    assert.ok(way.every((away, i) => away <= 0 && (i === 0 || away > way[i - 1])))
    // Somebody turns back while it is at its fastest
    const [away, speed] = travel(-900, 0, 60, 0.1).at(-1),
        back = travel(900 + away, speed, 60, 1)
    assert.ok(speed > 0 && Math.abs(back[1][1] - speed) < speed, "It slows down before it turns")
    assert.ok(back.every(([left]) => left >= 0) && back.at(-1)[0] < 0.5)
})

test("The name of a thing stays hidden until someone points at it, taps it or reaches it with the keyboard", () => {
    const css = page.replace(/\s+/g, " ")
    assert.match(css, /\.things span ?\{[^}]*opacity: ?0/)
    assert.match(css, /\.things :is\(\.held, ?a:focus-visible\) span ?\{[^}]*opacity: ?1/)
    for (const feature of FE) assert.ok(page.includes(`<span>${feature.n}</span>`), `${feature.n} is not in the page`)
})

test("The homepage's heading, its opening line and an evening on a server are there before any script runs", () => {
    const main = page.slice(page.indexOf('<main id="main"'))
    assert.equal(/<h([1-6])\b[^>]*>/.exec(main)?.[1], "1")
    assert.match(main, /<p[^>]*id="claim"[^>]*>Most bots just say (?:"|&quot;)trust me(?:"|&quot;)<\/p>/)
    const log = /<div class="log"[\s\S]*?<\/form>/.exec(main)?.[0] ?? ""
    assert.ok((log.match(/class="say/g) ?? []).length >= 5, "The window opens empty")
    assert.match(log, /Welcome <strong>@Riley<\/strong>/)
    const footer = /<footer class="foot">[\s\S]*?<\/footer>/.exec(page)?.[0]
    for (const feature of FE) assert.ok(footer?.includes(`href="${featurePath(feature)}"`), feature.d)
    for (const html of [page, readFileSync(join(dist, "docs/index.html"), "utf8")])
        assert.match(html, /<a[^>]*href="\/features\/"/, "The page with every feature is not linked")
})

test("Every part an example's script asks for is in the markup it starts on", () => {
    const pageWith = new Map(
        FE.map((feature) => [feature.k, readFileSync(join(dist, featurePath(feature), "index.html"), "utf8")]),
    )
    const folder = new URL("../src/scripts/examples/", import.meta.url)
    for (const file of readdirSync(folder).filter((name) => name !== "kit.js")) {
        const key = file.replace(".js", "")
        const html = pageWith.get(key)
        assert.ok(html, `${key} belongs to no feature`)
        const markup = html.slice(
            html.indexOf(`data-ex="${key}"`),
            html.indexOf("</section>", html.indexOf(`data-ex="${key}"`)),
        )
        const script = readFileSync(new URL(file, folder), "utf8")
        const asked = [
            ...[...script.matchAll(/root\.querySelector(?:All)?\(["'`]([^$]+?)["'`]\)/g)].map((match) => match[1]),
            ...[...script.matchAll(/\$\("([a-z-]+)"\)/g)].map((match) => `[data-${match[1]}]`),
        ]
        assert.ok(asked.length > 0, `${file} asks for nothing`)
        for (const selector of asked) {
            for (const [, name] of selector.matchAll(/\.([a-z][a-z-]*)/g))
                assert.match(markup, new RegExp(`class="[^"]*\\b${name}\\b`), `${file} asks for ${selector}`)
            for (const [, name] of selector.matchAll(/\[([a-z-]+)/g))
                assert.match(markup, new RegExp(`\\s${name}[\\s=>]`), `${file} asks for ${selector}`)
        }
    }
})

test("The page with everything links each feature or its guide once, and each guide sits in one area", () => {
    const everything = readFileSync(join(dist, "features/index.html"), "utf8")
    const list = /<div class="areas">([\s\S]*?)<p class="none"/.exec(everything)?.[1] ?? ""
    const links = [...list.matchAll(/href="([^"]+)"/g)].map((match) => match[1])
    assert.equal(new Set(links).size, links.length)
    for (const href of links) assert.ok(existsSync(join(dist, href, "index.html")), `${href} is not a page`)
    const guides = readdirSync(join(dist, "docs/features")).filter((name) => name !== "first-steps")
    assert.deepEqual(new Set(AREAS.flatMap((area) => area.guides.map(([slug]) => slug))), new Set(guides))
    assert.ok(links.includes("/docs/features/first-steps/"), "The setup check and the presets are missing")
    assert.equal(links.length, guides.length + 1, "src/areas.js and the guides disagree")
})

test("The claims to check show the project's real code, and a lost excerpt stops the build", () => {
    const claims = readClaims()
    assert.ok(claims.length >= 3)
    for (const { claim, code } of claims) {
        assert.ok(page.includes(claim))
        assert.ok(code.split("\n").length <= 14, `${claim} is too long to read at a glance`)
    }
    assert.deepEqual(cut("a\n    b(\n        c\n    )\nd", "b(", ")"), { code: "b(\n    c\n)", first: 2, count: 3 })
    assert.equal(cut("nothing here", "b(", ")"), undefined)
})

test("Phones that report a hinge put the two halves of a scene on the two halves of the screen", () => {
    const css = `${page}\n${cssAssets}`
    for (const media of ["horizontal-viewport-segments:2", "vertical-viewport-segments:2"]) {
        const blocks = css.split("@media").filter((block) => block.replace(/\s/g, "").startsWith(`(${media})`))
        assert.ok(blocks.length >= 3, `${media} is handled in the opening, the scenes and the docs`)
        assert.ok(blocks.every((block) => /viewport-segment-|--fold-|--half/.test(block)))
    }
})

test("The place under the reader's eyes is the smallest block there, or the nearest one", () => {
    const box = (element, top, height) => ({ element, top, height })
    const inside = markAt(300, [box("section", 0, 900), box("paragraph", 260, 80), box("next", 360, 80)])
    assert.equal(inside.element, "paragraph")
    assert.equal(inside.part, 0.5)
    assert.equal(markAt(300, [box("above", 0, 200), box("below", 340, 80)]).element, "below")
    assert.equal(markAt(300, [box("gone", 280, 0)]), null)
})

test("Every lamp is in a page, and a light never comes without its object", () => {
    const files = readdirSync(dist, { recursive: true }).map(String)
    const html = files
        .filter((name) => name.endsWith(".html"))
        .map((name) => readFileSync(join(dist, name), "utf8"))
        .join("\n")
    const used = new Set()
    for (const [, before, src] of html.matchAll(
        /(<span class="lamplit[^>]*>\s*<img\b[^>]*>)?\s*<img\b[^>]*\bsrc="\/art\/lights\/([\w-]+)\.avif"/g,
    )) {
        assert.ok(before, `The light ${src} has no object under it`)
        used.add(src)
    }
    const lights = join(dist, "art/lights"),
        drawn = existsSync(lights) ? readdirSync(lights).map((name) => name.replace(".avif", "")) : []
    assert.deepEqual(used, new Set(drawn))
})
test("Every feature page has its object, one working example, what to type, what to know and the way on", () => {
    const descriptions = new Set()
    for (const feature of FE) {
        const html = readFileSync(join(dist, featurePath(feature), "index.html"), "utf8")
        const main = /<main id="main"[\s\S]*?<\/main>/.exec(html)?.[0] ?? ""
        const head = main.slice(0, main.indexOf('id="sample"'))
        assert.equal(/<h([1-6])\b[^>]*>/.exec(main)?.[1], "1", feature.d)
        assert.match(head, /class="(?:lamplit )?f-art"/, `${feature.d} shows no object`)
        const guide = featureDocs(feature)[0][0]
        assert.ok(head.includes(`href="${guide}"`) && head.includes('href="/docs/self-hosting/overview/#install"'))
        assert.ok(main.includes(featureArea(feature).color), `${feature.d} does not wear its area's color`)
        assert.equal((main.match(/data-ex="/g) ?? []).length, 1, `${feature.d} needs exactly one example`)
        for (const [command] of feature.type) assert.ok(main.includes("<code>") && command.startsWith("!"), command)
        const links = /<nav class="nxs"[\s\S]*?<\/nav>/.exec(html)?.[0] ?? ""
        assert.equal(new Set(links.match(/href="\/features\/[^"]+"/g)).size, 2, `${feature.d} needs a way on`)
        const footer = /<footer class="foot">[\s\S]*?<\/footer>/.exec(html)?.[0] ?? ""
        for (const href of [
            "/docs/",
            "https://github.com/NeonTechSpace/NeonFlux",
            "https://fluxerly.neontechspace.com/",
            ...FE.map(featurePath),
        ])
            assert.ok(footer.includes(`href="${href}"`), `${feature.d} footer misses ${href}`)

        const description = /<meta name="description" content="([^"]*)"/.exec(html)?.[1]
        assert.ok(description?.length >= 115 && description.length <= 155, `${feature.d}: ${description?.length}`)
        assert.ok(!descriptions.has(description), `${feature.d} repeats a description`)
        descriptions.add(description)
        assert.doesNotMatch(description, /[\u2014;]|\.$/)
        assert.doesNotMatch(html, /<(?:link|script)[^>]+(?:hero-render|fluxerly-mascot)\./)
    }
})

test("Every command a feature page suggests is explained in that feature's guides", () => {
    const guides = (feature) =>
        [
            ...(feature.docs?.map(([slug]) => slug) ?? [feature.d]),
            ...(feature.links ?? []).map(([href]) => href.split("/")[3]),
        ]
            .map((slug) =>
                readFileSync(new URL(`../content/docs/nightly/features/${slug}.md`, import.meta.url), "utf8"),
            )
            .join("\n")
    for (const feature of FE) {
        const text = guides(feature)
        for (const [command] of feature.type) {
            const start = command
                .split(" ")
                .slice(0, 2)
                .filter((word) => /^!?[a-z]+$/.test(word))
                .join(" ")
            assert.ok(text.includes(start), `${feature.d} suggests ${command}, and its guides do not mention ${start}`)
        }
    }
})

test("The questions people ask first have a page of their own in the docs, and the homepage does not repeat them", () => {
    const questions = readFileSync(join(dist, "docs/questions/index.html"), "utf8")
    assert.ok((questions.match(/<h2[^>]*>[^<]*\?/g) ?? []).length >= 7)
    assert.doesNotMatch(page, /<details/)
})

test("Links to parts of the former homepage still lead somewhere", () => {
    const links = [...page.matchAll(/<a [^>]*href="(\/features\/[^"]+)"[^>]*data-key="([^"]+)"/g)].map(
        ([, pathname, key]) => ({ pathname, dataset: { key } }),
    )
    assert.equal(movedTo("#f-mod", links), "/features/moderation/")
    assert.equal(movedTo("#f-leveling", links), "/features/leveling/")
    assert.equal(movedTo("#f-guard", links), "/features/protection/")
    assert.equal(movedTo("#f-nothing", links), undefined)
    assert.equal(movedTo("#proof", links), undefined)
    for (const old of ["#wk", "#guard", "#end", "#try", "#board", "#more", "#faq"]) {
        const now = movedTo(old, links)
        if (now.startsWith("#")) assert.ok(page.includes(`id="${now.slice(1)}"`), `${old} leads nowhere`)
        else assert.ok(existsSync(join(dist, now, "index.html")), `${old} leads nowhere`)
    }
})
