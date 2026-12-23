import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { runInNewContext } from "node:vm"
import { BOX, FE, PROOF_CARDS, featurePath } from "../src/features.js"
import { heroScrollAction, heroTargetDeadline } from "../src/scripts/hero-scroll.js"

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
    const footer = /<footer class="foot pad">[\s\S]*?<\/footer>/.exec(page)?.[0]
    assert.ok(footer, "Homepage footer is missing")
    assert.ok(footer.includes(`href="${expectedDashboard}"`), "Homepage footer is missing the dashboard link")
    assert.doesNotMatch(built, /href=\\?["']\/dashboard/)
})

test("The auto-playing week feed does not interrupt screen readers as a permanent live region", () => {
    const feedTag = /<div\b[^>]*\bid="feed"[^>]*>/.exec(page)?.[0]
    assert.ok(feedTag, "Homepage week feed container is missing")
    assert.doesNotMatch(feedTag, /\baria-live=/)
})

test("Every art and font file the page names is in the build", () => {
    const files = new Set(built.match(/\/(?:art|fonts)\/[\w./-]+\.(?:webp|woff2)/g))
    assert.ok(files.size > 0)
    for (const file of files) assert.ok(existsSync(join(dist, file)), `${file} is missing`)
})

test("The build keeps the space between a word and the inline tag after it", () => {
    assert.match(page, /fill in\s+<code/)
})

test("The opening box gets as many features as its shader draws", () => {
    assert.equal(BOX.length, 12)
    assert.match(built, /for\(int i=0;i<12;i\+\+\)/)
})

test("Every tile links a docs page that exists", () => {
    const links = [...page.matchAll(/<article class="tile[^]*?<\/article>/g)].map(
        ([tile]) => /<h3><a href="([^"]+)"/.exec(tile)?.[1],
    )
    assert.ok(links.length > 0)
    for (const href of links) {
        assert.ok(href, "A tile has no docs link")
        assert.ok(existsSync(join(dist, href, "index.html")), `${href} is not a page`)
    }
})

test("The homepage avoids eager hidden art fetches, avoids eager atlas preload, preloads fonts, and uses canonical feature links", () => {
    assert.doesNotMatch(page, /id="art"/)
    assert.doesNotMatch(page, /rel="alternate"[^>]*href="\/llms\.txt"/)
    assert.doesNotMatch(page, /<link\b[^>]*rel="preload"[^>]*href="\/art\/atlas\.webp"/)
    assert.match(page, /localStorage\.getItem\("nf\.motion"\)/)
    const docsPage = readFileSync(join(dist, "docs/index.html"), "utf8")
    const lostPage = readFileSync(join(dist, "404.html"), "utf8")
    for (const html of [page, docsPage, lostPage]) {
        assert.match(html, /<link rel="preload" href="\/fonts\/bricolage\.woff2" as="font"/)
        assert.match(html, /<link rel="preload" href="\/fonts\/atkinson\.woff2" as="font"/)
    }
    assert.doesNotMatch(built, /href=\\?["']#f-/)
    assert.doesNotMatch(built, /\.toDataURL\(/)
    assert.doesNotMatch(built, /CURRENT_PROGRAM/)
})

test("Homepage renders h1 first, keeps it visible before WebGL, visibly links all 13 features, and pre-renders proof cards", () => {
    const firstHeading = /<h([1-6])\b[^>]*>/.exec(page)
    assert.equal(firstHeading?.[1], "1", `Expected first heading to be h1, got h${firstHeading?.[1]}`)
    assert.match(page, /<p class="calm-h">/)
    assert.match(page, /<p class="calmna-h">/)
    const allHomeCss = `${page}\n${cssAssets}`
    assert.match(allHomeCss, /\.gl-ready \.h-word\{[^}]*color:transparent/)
    assert.doesNotMatch(allHomeCss, /@keyframes lt\{[^}]*opacity:0/)
    assert.doesNotMatch(allHomeCss, /@keyframes factIn\{[^}]*opacity:0/)

    const footer = /<footer class="foot pad">[\s\S]*?<\/footer>/.exec(page)?.[0]
    assert.ok(footer, "Homepage footer is missing")
    for (const feature of FE) {
        assert.ok(
            footer.includes(`href="${featurePath(feature)}"`),
            `Homepage footer is missing visible link to ${featurePath(feature)}`,
        )
    }

    const proof = /<div class="pf" id="pf">([\s\S]*?)<\/div>\s*<\/section>/.exec(page)?.[1]
    assert.ok(proof, "Homepage #pf container is missing")
    for (const card of PROOF_CARDS) {
        assert.ok(proof.includes(`<h3>${card.title}</h3>`), `Homepage #pf misses SSR card ${card.title}`)
    }
})

test("A tall page bounds the scroll track and lays out its unscrolled sections at full opacity", () => {
    const tall = /@media [^{]*\(aspect-ratio\s*<=\s*\d+\s*\/\s*\d+\)[^{]*\{([^@]+)/g
    const rules = (css) => Array.from(css.matchAll(tall), (match) => match[1]).join("\n")
    const critical = rules(page)
    assert.match(critical, /\.page \.pin\{[^}]*--pin-width:min\([^)]*px\)/)
    assert.match(critical, /\.page \.stick\{[^}]*height:var\(--pin-height\)/)
    const sections = rules(cssAssets)
    assert.match(sections, /\.rv\{[^}]*opacity:1\b/)
    assert.match(sections, /#try \.stage:empty\{[^}]*min-height:[1-9]/)
    assert.match(cssAssets, /@media [^{]*scripting:none[^{]*\{\.rv\{[^}]*opacity:1\b/)
})

test("Tall viewports choose the Still layout before first paint when WebGL is unavailable", () => {
    const boot = /<canvas id="gl"[^>]*><\/canvas>\s*<script>([\s\S]*?)<\/script>/.exec(page)?.[1]
    assert.ok(boot)
    const media = /<link id="rest-css"[^>]*media="([^"]+)"/.exec(page)?.[1]
    assert.ok(media)
    const grid = /<div [^>]*id="cg"[^>]*>([\s\S]*?)<\/div>/.exec(page)?.[1]
    for (const feature of FE) assert.ok(grid?.includes(`href="${featurePath(feature)}"`))

    function initialLayout(width, height, webgl, still = false) {
        const flags = new Set(still ? ["data-still"] : [])
        const canvas = {
            dataset: {},
            getContext(type, options) {
                assert.equal(type, "webgl2")
                assert.ok(options.alpha && options.preserveDrawingBuffer)
                flags.add("requested")
                return webgl ? {} : null
            },
        }
        runInNewContext(boot, {
            document: {
                documentElement: {
                    hasAttribute: (name) => flags.has(name),
                    setAttribute: (name) => flags.add(name),
                    classList: { add: (name) => flags.add(name) },
                },
                getElementById: (id) => (id === "gl" ? canvas : null),
            },
            matchMedia(query) {
                assert.ok(media.includes(query))
                const [, x, y] = /max-aspect-ratio:\s*(\d+)\s*\/\s*(\d+)/.exec(query)
                return { matches: width / height <= Number(x) / Number(y) }
            },
        })
        if ("noGl" in canvas.dataset) flags.add("unavailable")
        return [...flags].sort()
    }

    assert.deepEqual(initialLayout(412, 915, false), [])
    assert.deepEqual(initialLayout(412, 10000, true, true), ["data-still"])
    assert.deepEqual(initialLayout(412, 10000, true), ["requested"])
    assert.deepEqual(initialLayout(412, 10000, false), ["data-still", "requested", "still", "unavailable"])
})

test("All 13 feature pages render enriched SSR content, unique descriptions, below-overview demo mounts, Prev/Next and full footers", () => {
    const descriptions = new Set()
    for (const [index, feature] of FE.entries()) {
        const html = readFileSync(join(dist, featurePath(feature), "index.html"), "utf8")
        assert.doesNotMatch(html, /rel="alternate"[^>]*href="\/llms\.txt"/)
        const firstHeading = /<h([1-6])\b[^>]*>/.exec(html)
        assert.equal(firstHeading?.[1], "1", `${feature.d} first heading is h${firstHeading?.[1]}`)

        const description = /<meta name="description" content="([^"]*)"/.exec(html)?.[1]
        assert.ok(
            description && description.length >= 115 && description.length <= 155,
            `${feature.d} description length is ${description?.length}`,
        )
        assert.ok(!descriptions.has(description), `${feature.d} duplicates a meta description`)
        descriptions.add(description)
        assert.doesNotMatch(description, /Part of NeonFlux, an open-source Fluxer bot|[\u2014;]|\.$/)

        assert.doesNotMatch(html, />All the commands for this</)
        assert.doesNotMatch(html, />Read the code</)

        const overviewPos = html.indexOf('class="sec pad fov"')
        const coversPos = html.indexOf('class="sec pad fcv"')
        const demoPos = html.indexOf('id="f-demo"')
        assert.ok(overviewPos > 0 && coversPos > overviewPos && demoPos > coversPos, `${feature.d} demo mount order`)

        const prev = FE[(index - 1 + FE.length) % FE.length]
        const next = FE[(index + 1) % FE.length]
        const prevNext = /<nav class="nxs pad"[\s\S]*?<\/nav>/.exec(html)?.[0]
        assert.ok(prevNext, `${feature.d} misses SSR Prev/Next nav`)
        assert.ok(prevNext.includes(`href="${featurePath(prev)}"`), `${feature.d} misses previous link`)
        assert.ok(prevNext.includes(`href="${featurePath(next)}"`), `${feature.d} misses next link`)

        const footer = /<footer class="foot pad">[\s\S]*?<\/footer>/.exec(html)?.[0]
        assert.ok(footer, `${feature.d} misses SSR footer`)
        assert.ok(footer.includes('href="/docs/"'), `${feature.d} footer misses Docs`)
        assert.ok(
            footer.includes('href="https://github.com/NeonTechSpace/NeonFlux"'),
            `${feature.d} footer misses GitHub`,
        )
        assert.ok(
            footer.includes('href="https://fluxerly.neontechspace.com/"'),
            `${feature.d} footer misses Fluxerly.js`,
        )
        for (const item of FE) {
            assert.ok(footer.includes(`href="${featurePath(item)}"`), `${feature.d} footer misses ${item.d}`)
        }

        const mainHtml = /<main id="main"[\s\S]*?<\/main>/.exec(html)?.[0] ?? ""
        const bodyOnly = mainHtml
            .replace(/<nav\b[\s\S]*?<\/nav>/g, " ")
            .replace(/<footer\b[\s\S]*?<\/footer>/g, " ")
            .replace(/<section class="pad fdm">[\s\S]*?<\/section>/g, " ")
            .replace(/<[^>]+>/g, " ")
            .replace(/&[a-z#0-9]+;/gi, " ")
            .trim()
        const words = bodyOnly.split(/\s+/).filter(Boolean).length
        assert.ok(words >= 240, `${feature.d} SSR body has only ${words} words`)
    }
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

test("Homepage FAQ keeps viewport scroll stationary across viewports and avoids scroll-anchoring jumps", () => {
    const homeBelowAsset = assetFiles.find((name) => /^home-below\.[^.]+\.js$/.test(name))
    assert.ok(homeBelowAsset, "Built home-below bundle is missing")
    const homeBelowJs = readFileSync(join(astroDir, homeBelowAsset), "utf8")
    assert.doesNotMatch(homeBelowJs, /\bscrollBy\s*\(/, "Homepage FAQ script must not call scrollBy")

    const allHomeCss = `${page}\n${cssAssets}`
    assert.match(allHomeCss, /#faq\{[^}]*overflow-anchor:none/, "#faq must disable browser scroll anchoring")
    assert.match(
        allHomeCss,
        /#faq \.qs\{[^}]*min-height:var\(--faq-min-h,auto\)[^}]*overflow-anchor:none|#faq \.qs\{[^}]*overflow-anchor:none[^}]*min-height:var\(--faq-min-h,auto\)/,
        "#faq .qs must reserve --faq-min-h at all viewport widths and disable browser scroll anchoring",
    )
    assert.match(allHomeCss, /#run\{contain-intrinsic-block-size:auto 554px\}/)
    assert.match(allHomeCss, /#fluxerly\{contain-intrinsic-block-size:auto 476px\}/)
})

test("The first wheel input that crosses the week boundary goes straight to the last hero step", () => {
    const action = (y, delta) => heroScrollAction(y, delta, 2513.25, 3587.25, null)
    assert.equal(action(3637, -120), "hero")
    assert.equal(action(3587, -1), "hero")
    assert.equal(action(3039, -120), "hero")
    assert.equal(action(3039, 120), "rest")
    assert.equal(action(3587, 120), "native")
    assert.equal(action(3900, -120), "native")
    assert.equal(action(4000, -2200), "native", "A fling past the hero must not bounce back")
    assert.equal(action(2514, -120), "step")
})

test("Neither direction can interrupt a crossing or queue a second jump before it lands", () => {
    for (const delta of [-120, 120]) {
        for (const y of [3637, 3587, 3039, 2522]) {
            assert.equal(heroScrollAction(y, delta, 2513.25, 3587.25, 3), "hold")
        }
        for (const y of [2513, 3039, 3580]) {
            assert.equal(heroScrollAction(y, delta, 2513.25, 3587.25, 4), "hold")
        }
    }
    assert.equal(heroScrollAction(2513, -120, 2513.25, 3587.25, 3), "step")
    assert.equal(heroScrollAction(3587, -120, 2513.25, 3587.25, 4), "hero")
    assert.equal(heroScrollAction(3587, 120, 2513.25, 3587.25, 4), "native")
})

test("A slow first frame cannot release a crossing while the browser is still moving", () => {
    const afterDelay = (target, from, y, delta) => {
        const deadline = heroTargetDeadline(target, from, 2513, 900)
        return heroScrollAction(y, delta, 2513, 3587, 1150 < deadline ? target : null)
    }
    assert.equal(afterDelay(3, 3637, 3612, 120), "hold")
    assert.equal(afterDelay(3, 3637, 3612, -120), "hold")
    assert.equal(afterDelay(4, 2513, 3039, -120), "hold")
    assert.equal(afterDelay(3, 3637, 2513, 120), "step")
    assert.equal(afterDelay(3, 1675, 3587, 120), "native", "Ordinary steps still expire")
})

test("Homepage hero avoids mandatory scroll-snap bounces, offscreen canvas hiding and blank headline flashes", () => {
    const allHomeCss = `${page}\n${cssAssets}`
    assert.doesNotMatch(
        allHomeCss,
        /scroll-snap-type:\s*y\s+mandatory/,
        "Homepage must not enable mandatory vertical scroll-snap that bounces fast upward scrolls back down",
    )
    assert.doesNotMatch(
        allHomeCss,
        /scroll-snap-align:\s*start/,
        "Homepage hero marks and rest section must not define vertical snap targets that trap upward momentum",
    )
    assert.match(
        allHomeCss,
        /\.stk\[data-instant="1"\]>\*\{[^}]*transition:none!important/,
        "Hero copy stacks must support instant swap mode so rapid step changes never overlap or flash blank",
    )
    assert.match(
        allHomeCss,
        /\.h-claim>\.was i\{[^}]*transform:none/,
        "Outgoing hero headlines must stay in place while fading out instead of snapping clipped on frame 0",
    )
    assert.match(
        allHomeCss,
        /\.hit span\{[^}]*opacity:0/,
        "Hero tool label pills must start at opacity 0 so they never flash bare before icon art or open threshold",
    )
    assert.match(
        allHomeCss,
        /\.hit:focus-visible span\{[^}]*opacity:1!important/,
        "Focused hero tool labels must remain visible on keyboard focus even while artwork is still loading",
    )

    const homeAsset = assetFiles.find((name) => /^Home\.astro_astro_type_script_index_0_lang\.[^.]+\.js$/.test(name))
    assert.ok(homeAsset, "Built homepage entry script bundle is missing")
    const homeJs = readFileSync(join(astroDir, homeAsset), "utf8")
    assert.doesNotMatch(
        homeJs,
        /rootMargin:\s*["'`]-2px 0px -2px 0px["'`]/,
        "Hero observer must not use a negative margin that hides the canvas until after re-entry",
    )
    assert.match(
        homeJs,
        /rootMargin:\s*["'`]100% 0px 100% 0px["'`]/,
        "Hero observer must use a positive pre-warm lookahead margin before re-entry",
    )
    assert.doesNotMatch(
        homeJs,
        /\.style\.visibility=[^;]*["'`]hidden["'`]/,
        "Hero script must not hide the WebGL canvas offscreen via visibility: hidden",
    )
    assert.match(
        homeJs,
        /alpha:\s*(?:!0|true)\s*,[^}]*preserveDrawingBuffer:\s*(?:!0|true)/,
        "Hero alpha WebGL2 context must preserve its drawing buffer across offscreen pauses",
    )
    assert.match(
        homeJs,
        /Math\.max\(-0?\.5,\s*Math\.min\(0?\.5,/,
        "Hero pointer parallax must clamp normalized pointer coordinates so offscreen pointermove cannot invert the 3D cube",
    )
})

test("Direct feature visits offer a local sample and a hosting plan before sign-in", () => {
    for (const feature of FE) {
        const html = readFileSync(join(dist, featurePath(feature), "index.html"), "utf8")
        const header = html.slice(html.indexOf('<main id="main"'), html.indexOf('class="sec pad fov"'))
        assert.ok(header.includes('href="/docs/self-hosting/overview/#install"'))
        assert.ok(header.includes('href="#sample"') && html.includes('id="sample"'))
        assert.doesNotMatch(html, /<(?:link|script)[^>]+(?:hero-render|home-demos)\./)
    }
})
