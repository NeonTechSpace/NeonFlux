import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import {
    buildIndexNowPayload,
    indexNowEndpoint,
    indexNowKey,
    parseSitemapUrls,
    submitIndexNow,
} from "../scripts/indexnow.mjs"
import { docsTargets, versionLinks } from "../src/docs/versions.js"
import { FE, featureDocs, featurePath, homeFaqs, homeHero } from "../src/features.js"
import {
    appendDocsNoindexHeaders,
    buildSitemap,
    nonDefaultDocsPrefixes,
    routeLastmodResolver,
} from "../src/search-files.mjs"

// These read the build, so run them after `pnpm run build`
const dist = new URL("../dist/", import.meta.url).pathname
const site = "https://neonflux.neontechspace.com"
const sitemap = readFileSync(join(dist, "sitemap.xml"), "utf8")
const listed = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1])
const pageOf = (address) => readFileSync(join(dist, new URL(address).pathname, "index.html"), "utf8")
const content = (html, pattern) => pattern.exec(html)?.[1]
const jsonLdGraph = (html) => {
    const raw = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)?.[1]
    assert.ok(raw, "Missing application/ld+json script")
    return JSON.parse(raw)["@graph"]
}

test("The sitemap lists the homepage, every feature page and the docs, with lastmod dates and nothing kept out of search", () => {
    for (const path of ["/", "/docs/", "/docs/self-hosting/bot/", ...FE.map(featurePath)]) {
        assert.ok(listed.includes(new URL(path, site).href), `${path} is missing`)
    }
    assert.deepEqual(
        listed.filter((address) => /\/docs\/nightly\/|\/404/.test(address)),
        [],
    )
    const lastmods = [...sitemap.matchAll(/<url><loc>[^<]+<\/loc><lastmod>(\d{4}-\d{2}-\d{2})<\/lastmod><\/url>/g)]
    assert.equal(lastmods.length, listed.length, "Every sitemap URL must carry a YYYY-MM-DD lastmod")
    assert.doesNotMatch(sitemap, /<changefreq>|<priority>/)

    const robots = readFileSync(join(dist, "robots.txt"), "utf8")
    assert.match(robots, /Disallow: \/pagefind\//)
    assert.match(robots, /Disallow: \/docs\/nightly\//)
    assert.match(robots, new RegExp(`Sitemap: ${site}/sitemap.xml`))

    const redirects = readFileSync(join(dist, "_redirects"), "utf8")
    assert.match(redirects, /^\/docs\/latest \/docs\/ 302$/m)
    assert.match(redirects, /^\/docs\/latest\/\* \/docs\/:splat 302$/m)
})

test("Per-route lastmod resolution and version disallow prefixes stay accurate across releases", () => {
    const dates = new Map([
        ["projects/site/src/pages/index.astro", "2026-11-10"],
        ["projects/site/src/layouts/Home.astro", "2026-11-28"],
        ["projects/site/src/features.js", "2026-11-25"],
        ["projects/site/content/docs/nightly/index.md", "2026-11-20"],
        ["projects/site/content/docs/nightly/features/moderation.md", "2026-11-18"],
    ])
    const resolve = routeLastmodResolver(dates, "nightly", "2026-11-30")
    const xml = buildSitemap(
        site,
        ["/", "", "/features/moderation/", "/docs/", "/docs/features/moderation/", "/docs/features/unknown/"],
        resolve,
    )
    assert.match(xml, /<loc>https:\/\/neonflux\.neontechspace\.com\/<\/loc><lastmod>2026-11-28<\/lastmod>/)
    assert.match(
        xml,
        /<loc>https:\/\/neonflux\.neontechspace\.com\/features\/moderation\/<\/loc><lastmod>2026-11-25<\/lastmod>/,
    )
    assert.match(xml, /<loc>https:\/\/neonflux\.neontechspace\.com\/docs\/<\/loc><lastmod>2026-11-20<\/lastmod>/)
    assert.match(
        xml,
        /<loc>https:\/\/neonflux\.neontechspace\.com\/docs\/features\/moderation\/<\/loc><lastmod>2026-11-18<\/lastmod>/,
    )
    assert.match(
        xml,
        /<loc>https:\/\/neonflux\.neontechspace\.com\/docs\/features\/unknown\/<\/loc><lastmod>2026-11-30<\/lastmod>/,
    )
    assert.equal([...xml.matchAll(/<loc>https:\/\/neonflux\.neontechspace\.com\/<\/loc>/g)].length, 1)

    const multiTargets = docsTargets([
        { folder: "nightly", channel: "nightly" },
        { folder: "1000.0.0", channel: "stable" },
        { folder: "1000.1.0", channel: "stable" },
    ])
    assert.deepEqual(nonDefaultDocsPrefixes(multiTargets), ["/docs/1000.0.0/", "/docs/1000.1.0/", "/docs/nightly/"])
    const slugs = new Map([
        ["1000.1.0", new Set(["index"])],
        ["1000.0.0", new Set(["index"])],
        ["nightly", new Set(["index"])],
    ])
    assert.deepEqual(
        versionLinks(multiTargets, slugs, multiTargets[0], "index").map((link) => [link.href, link.isDefault]),
        [
            ["/docs/", true],
            ["/docs/1000.0.0/", false],
            ["/docs/nightly/", false],
        ],
    )
})

test("Every listed page has its own title, a clean description, its own address and a share picture", () => {
    const titles = new Map()
    for (const address of listed) {
        const html = pageOf(address)
        const title = content(html, /<title>([^<]*)<\/title>/)
        assert.ok(title, `${address} has no title`)
        assert.equal(titles.get(title), undefined, `${address} shares the title "${title}"`)
        titles.set(title, address)
        const description = content(html, /<meta name="description" content="([^"]*)"/)
        assert.ok(
            description && description.length >= 60 && description.length <= 170,
            `${address} has a description of ${description?.length}`,
        )
        assert.doesNotMatch(description, /[\u2014;]|\.$/, `${address} description violates prose rules`)
        assert.equal(content(html, /<link rel="canonical" href="([^"]*)"/), address)
        assert.match(html, /<meta property="og:image" content="https:\/\/neonflux\.neontechspace\.com\/og-image\.png"/)
        assert.doesNotMatch(html, /name="robots"/)
    }
})

test("The icons and preview files the pages name are in the build", () => {
    const html = pageOf(`${site}/`)
    const named = [...html.matchAll(/<link rel="(?:icon|apple-touch-icon|manifest)" href="([^"]+)"/g)].map(
        (match) => match[1],
    )
    assert.ok(named.length >= 4)
    const manifest = JSON.parse(readFileSync(join(dist, "site.webmanifest"), "utf8"))
    for (const file of [...named, "/og-image.png", ...manifest.icons.map((icon) => icon.src)]) {
        assert.ok(existsSync(join(dist, file)), `${file} is missing`)
    }
})

test("A feature page has its words in its first HTML, omits hidden homepage DOM, and links its docs", () => {
    for (const feature of FE) {
        const html = pageOf(new URL(featurePath(feature), site).href)
        assert.ok(html.includes(`<h1>${feature.n}</h1>`), `${feature.n} has no heading`)
        assert.ok(html.includes(feature.f[0].replaceAll("'", "&#39;")), `${feature.n} is missing its facts`)
        assert.ok(!html.includes('id="v-home"'), `${feature.n} embeds hidden homepage markup`)
        for (const [href] of featureDocs(feature)) {
            assert.ok(html.includes(`href="${href}"`), `${feature.n} does not link ${href}`)
            assert.ok(existsSync(join(dist, href, "index.html")), `${href} is not a page`)
        }
    }
})

test("Pages kept out of search say so", () => {
    assert.match(readFileSync(join(dist, "404.html"), "utf8"), /name="robots" content="noindex"/)
    assert.match(readFileSync(join(dist, "docs/nightly/index.html"), "utf8"), /name="robots" content="noindex"/)
})

test("LLM text endpoints are generated from features and docs, linked from layouts and kept out of the sitemap", () => {
    const summary = readFileSync(join(dist, "llms.txt"), "utf8")
    const full = readFileSync(join(dist, "llms-full.txt"), "utf8")
    assert.match(summary, /^# NeonFlux\n/)
    assert.match(summary, /https:\/\/neonflux\.neontechspace\.com\/llms-full\.txt/)
    for (const feature of FE) {
        assert.ok(summary.includes(new URL(featurePath(feature), site).href), `llms.txt missing ${feature.d}`)
        assert.ok(full.includes(`### ${feature.n}`), `llms-full.txt missing ${feature.n}`)
    }
    assert.ok(summary.includes(`${site}/docs/features/first-steps/`))
    assert.ok(summary.includes(`${site}/docs/self-hosting/overview/`))
    assert.ok(full.includes(`URL: ${site}/docs/features/moderation/`))
    assert.doesNotMatch(full, /\]\(\.\/[^)]+\.md/)
    assert.ok(!summary.includes("\u2014"))
    assert.ok(!full.includes("\u2014"))
    assert.deepEqual(
        listed.filter((address) => /\/llms(?:-full)?\.txt/.test(address)),
        [],
    )
    for (const path of ["/", "/docs/"]) {
        const html = pageOf(new URL(path, site).href)
        assert.match(html, /<link rel="alternate" type="text\/plain" href="\/llms\.txt"/)
    }
})

test("Cloudflare Pages headers set strict hashed CSP, HSTS, caching and noindex rules", () => {
    const headersPath = join(dist, "_headers")
    assert.ok(existsSync(headersPath), "_headers is missing from dist")
    const headers = readFileSync(headersPath, "utf8")
    assert.match(headers, /^\/\*\n[\s\S]*Strict-Transport-Security: max-age=31536000; includeSubDomains/m)
    assert.match(headers, /^\/\*\n[\s\S]*X-Content-Type-Options: nosniff/m)
    assert.match(headers, /Referrer-Policy: strict-origin-when-cross-origin/)
    assert.match(headers, /X-Frame-Options: DENY/)
    const scriptSrc = /script-src ([^;\n]+)/.exec(headers)?.[1]
    assert.ok(scriptSrc, "script-src directive is missing")
    assert.ok(!scriptSrc.includes("'unsafe-inline'"), "script-src must not allow unsafe-inline")
    assert.ok(!scriptSrc.includes("__INLINE_SCRIPT_HASHES__"), "script-src placeholder was not expanded")
    assert.ok(scriptSrc.includes("'wasm-unsafe-eval'"), "script-src must retain wasm-unsafe-eval for Pagefind")
    assert.match(headers, /Content-Security-Policy: .*upgrade-insecure-requests/)
    for (const html of [
        pageOf(`${site}/`),
        pageOf(`${site}/docs/`),
        readFileSync(join(dist, "404.html"), "utf8"),
        ...FE.map((feature) => pageOf(new URL(featurePath(feature), site).href)),
    ]) {
        for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
            const attrs = match[1] ?? "",
                body = match[2] ?? ""
            if (/\bsrc\s*=/i.test(attrs) || /type\s*=\s*["']?application\/ld\+json/i.test(attrs)) continue
            const digest = `'sha256-${createHash("sha256").update(body, "utf8").digest("base64")}'`
            assert.ok(scriptSrc.includes(digest), `Missing CSP hash ${digest} for inline script`)
        }
    }
    assert.match(headers, /\/_astro\/\*\n\s+Cache-Control: public, max-age=31536000, immutable/)
    assert.match(headers, /\/fonts\/\*\n\s+Cache-Control: public, max-age=31536000, immutable/)
    assert.match(headers, /\/art\/\*\n\s+Cache-Control: [^\n]*stale-while-revalidate/)
    assert.match(headers, /\/pagefind\/\*\n\s+Cache-Control: [^\n]*stale-while-revalidate/)
    for (const route of ["/favicon*", "/icon-*.png", "/apple-touch-icon.png", "/og-image.png"]) {
        assert.ok(
            headers.includes(`${route}\n  Cache-Control: public, max-age=86400, stale-while-revalidate=604800`),
            `Missing icon or share image cache rule for ${route}`,
        )
    }
    const rootBlock = headers
        .split(/\r?\n\r?\n/)
        .find((block) => block.startsWith("/*\n") || block.startsWith("/*\r\n"))
    assert.ok(rootBlock, "Missing root /* block in _headers")
    assert.doesNotMatch(rootBlock, /^\s+x-robots-tag\s*:.*noindex/im)
    for (const path of [
        "/404.html",
        "/sitemap.xml",
        "/llms.txt",
        "/llms-full.txt",
        `/${indexNowKey}.txt`,
        "/docs/nightly/*",
    ]) {
        assert.ok(headers.includes(`${path}\n  X-Robots-Tag: noindex`), `Missing noindex header rule for ${path}`)
    }
    assert.equal(appendDocsNoindexHeaders(headers, ["/docs/nightly/"]), headers)
})

test("The homepage links every feature page statically, pre-renders opening hero copy and highlights Fluxerly.js", () => {
    const html = pageOf(`${site}/`)
    for (const feature of FE) {
        assert.ok(html.includes(`href="${featurePath(feature)}"`), `Homepage first HTML misses ${featurePath(feature)}`)
    }
    const escapeHtml = (value) => value.replaceAll('"', "&quot;").replaceAll("'", "&#39;")
    assert.ok(html.includes(`<p class="on">${escapeHtml(homeHero.claim)}</p>`), "Homepage misses SSR hero claim")
    assert.ok(html.includes(`<p class="on">${escapeHtml(homeHero.sub)}</p>`), "Homepage misses SSR hero subtext")
    assert.match(html, /id="fluxerly"/)
    assert.ok(html.includes('href="https://fluxerly.neontechspace.com/"'))
    assert.ok(html.includes('href="https://github.com/NeonTechSpace/Fluxerly.js"'))
    assert.ok(html.includes('href="https://www.npmjs.com/package/@neontechspace/fluxerly"'))
    assert.ok(existsSync(join(dist, "art/fluxerly/mascot.webp")))
    assert.ok(html.includes("data-fx-conductor"))
    assert.ok(html.includes("data-fx-face"))
})

test("Structured data covers homepage FAQPage, docs CollectionPage and TechArticle, and feature WebPage graphs", () => {
    const homeNodes = jsonLdGraph(pageOf(`${site}/`))
    assert.ok(homeNodes.some((node) => node["@type"] === "WebSite"))
    const app = homeNodes.find(
        (node) =>
            Array.isArray(node["@type"]) &&
            node["@type"].includes("SoftwareApplication") &&
            node["@type"].includes("SoftwareSourceCode"),
    )
    assert.ok(app, "Homepage misses multi-typed SoftwareApplication / SoftwareSourceCode node")
    assert.equal(app.offers?.price, "0")
    const org = homeNodes.find((node) => node["@type"] === "Organization")
    assert.ok(org?.logo && Array.isArray(org.sameAs) && org.sameAs.length >= 2)
    const faq = homeNodes.find((node) => node["@type"] === "FAQPage")
    assert.equal(faq?.mainEntity?.length, homeFaqs.length)

    const docsIndexNodes = jsonLdGraph(pageOf(`${site}/docs/`))
    assert.ok(docsIndexNodes.some((node) => node["@type"] === "CollectionPage"))
    assert.ok(docsIndexNodes.some((node) => node["@type"] === "BreadcrumbList"))

    const guideNodes = jsonLdGraph(pageOf(`${site}/docs/features/moderation/`))
    const article = guideNodes.find((node) => node["@type"] === "TechArticle")
    assert.equal(article?.url, `${site}/docs/features/moderation/`)
    assert.equal(article?.mainEntityOfPage, `${site}/docs/features/moderation/`)
    assert.ok(guideNodes.some((node) => node["@type"] === "BreadcrumbList"))
    assert.ok(guideNodes.some((node) => node["@type"] === "Organization"))

    const featureNodes = jsonLdGraph(pageOf(`${site}/features/moderation/`))
    assert.ok(featureNodes.some((node) => node["@type"] === "WebPage"))
    assert.ok(featureNodes.some((node) => node["@type"] === "BreadcrumbList"))
})

test("IndexNow verification file and offline notification payload match the built sitemap", async () => {
    const keyFile = readFileSync(join(dist, `${indexNowKey}.txt`), "utf8")
    assert.equal(keyFile, indexNowKey)
    const urls = parseSitemapUrls(sitemap)
    assert.deepEqual(urls, listed)
    const payload = buildIndexNowPayload(site, indexNowKey, urls)
    assert.equal(payload.host, "neonflux.neontechspace.com")
    assert.equal(payload.keyLocation, `${site}/${indexNowKey}.txt`)

    let sent = null
    const result = await submitIndexNow(
        { distDir: dist },
        {
            fetch: async (endpoint, init) => {
                sent = { endpoint, init }
                return { status: 200, text: async () => "" }
            },
        },
    )
    assert.equal(sent.endpoint, indexNowEndpoint)
    assert.equal(sent.init.method, "POST")
    assert.deepEqual(JSON.parse(sent.init.body), payload)
    assert.equal(result.status, 200)
    assert.equal(result.urlCount, listed.length)
})

test("The homepage and feature pages each have one h1 and a skip link to main", () => {
    for (const path of ["/", ...FE.map(featurePath)]) {
        const html = pageOf(new URL(path, site).href)
        const h1s = [...html.matchAll(/<h1\b[^>]*>/g)]
        assert.equal(h1s.length, 1, `${path} has ${h1s.length} h1 elements`)
        assert.match(html, /<a class="skip-link" href="#main">Skip to content<\/a>/)
        assert.match(html, /<main id="main"/)
    }
})
