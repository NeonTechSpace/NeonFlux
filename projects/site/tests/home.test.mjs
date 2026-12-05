import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { BOX } from "../src/features.js"

// These read the build, so run them after `pnpm run build`
const dist = new URL("../dist/", import.meta.url).pathname
const assets = readdirSync(join(dist, "_astro")).map((name) => readFileSync(join(dist, "_astro", name), "utf8"))
const page = readFileSync(join(dist, "index.html"), "utf8")
const built = [page, ...assets].join("\n")

test("Every dashboard button opens the dashboard's own address", () => {
    const expectedDashboard = process.env.PUBLIC_DASHBOARD_URL?.trim() || "https://dashboard.neonflux.neontechspace.com"
    assert.ok(page.includes(`href="${expectedDashboard}"`))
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

test("The homepage avoids eager hidden art fetches, preloads the atlas and fonts, and uses canonical feature links", () => {
    assert.doesNotMatch(page, /id="art"/)
    assert.match(
        page,
        /<link rel="preload" href="\/art\/atlas\.webp" as="image" type="image\/webp" fetchpriority="high"/,
    )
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
