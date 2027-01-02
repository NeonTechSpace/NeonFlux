import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { tmpdir } from "node:os"
import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import { test } from "node:test"
import {
    buildIndexNowPayload,
    indexNowEndpoint,
    indexNowKey,
    parseIndexNowArgs,
    parseSitemapUrls,
    readIndexNowKey,
    submitIndexNow,
} from "../scripts/indexnow.mjs"
import { docsTargets, versionLinks } from "../src/docs/versions.js"
import { refuseLibraries } from "../src/licenses.mjs"
import { FE, featureDocs, featurePath } from "../src/features.js"
import {
    appendDocsNoindexHeaders,
    buildRedirects,
    buildSitemap,
    extractEarlyHintLinks,
    nonDefaultDocsPrefixes,
    routeLastmodResolver,
} from "../src/search-files.mjs"
import { normalizeGraph, organization, techArticleGraph } from "../src/seo.js"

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
const findDanglingIdRefs = (graph) => {
    const defined = new Set()
    const refs = new Set()
    const walk = (value) => {
        if (Array.isArray(value)) {
            for (const item of value) walk(item)
            return
        }
        if (!value || typeof value !== "object") return
        const keys = Object.keys(value)
        if (keys.length === 1 && keys[0] === "@id" && typeof value["@id"] === "string") {
            refs.add(value["@id"])
            return
        }
        if (typeof value["@id"] === "string" && "@type" in value) defined.add(value["@id"])
        for (const nested of Object.values(value)) walk(nested)
    }
    walk(graph)
    return [...refs].filter((id) => !defined.has(id))
}
const headerBlock = (headers, route) =>
    headers.split(/\r?\n\r?\n/).find((block) => block.startsWith(`${route}\n`) || block.startsWith(`${route}\r\n`))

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
    const robotDisallows = robots
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => /^disallow:/i.test(line))
        .map((line) => line.replace(/^disallow:\s*/i, ""))
        .sort()
    assert.deepEqual(
        robotDisallows,
        ["/cdn-cgi/", "/pagefind/"],
        "robots.txt must disallow only non-page machine paths so 404, AI text files and versioned docs stay crawlable to observe noindex",
    )
    assert.ok(!robots.includes(`/${indexNowKey}.txt`), "robots.txt must not block the IndexNow verification key file")
    assert.match(robots, new RegExp(`Sitemap: ${site}/sitemap.xml`))

    const redirects = readFileSync(join(dist, "_redirects"), "utf8")
    assert.match(redirects, /^\/docs\/latest \/docs\/ 302$/m)
    assert.match(redirects, /^\/docs\/latest\/\* \/docs\/:splat 302$/m)
})

test("Per-route lastmod resolution, redirects, noindex headers and version disallow prefixes stay accurate across releases", () => {
    const dates = new Map([
        ["projects/site/src/pages/index.astro", { last: "2026-11-10" }],
        ["projects/site/src/layouts/Home.astro", { last: "2026-11-28" }],
        ["projects/site/src/features.js", { last: "2026-11-25" }],
        ["projects/site/content/docs/nightly/index.md", { last: "2026-11-20" }],
        ["projects/site/content/docs/nightly/features/moderation.md", { first: "2026-11-01", last: "2026-11-18" }],
    ])
    const resolve = routeLastmodResolver(dates, "nightly", "2026-11-30")
    const xml = buildSitemap(
        site,
        ["/", "", "/features/moderation/", "/docs/", "/docs/features/moderation/", "/docs/features/unknown/"],
        resolve,
    )
    assert.match(xml, /<loc>https:\/\/neonflux\.neontechspace\.com\/<\/loc><lastmod>2026-11-25<\/lastmod>/)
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

    // New words move a page's date, new looks do not, and the overview of the features never takes the day of the build
    const dated = (path, file) =>
        routeLastmodResolver(new Map([...dates, [file, { last: "2026-12-02" }]]), "nightly", "2026-11-30")(path)
    for (const file of ["src/pages/index.astro", "src/areas.js", "src/components/Evening.astro"])
        assert.equal(dated("/", `projects/site/${file}`), "2026-12-02", file)
    for (const file of ["src/styles/home-critical.css", "src/scripts/flux/box.js", "src/layouts/Home.astro"])
        assert.equal(dated("/", `projects/site/${file}`), "2026-11-25", file)
    assert.equal(resolve("/features/"), "2026-11-25")
    assert.equal(dated("/features/", "projects/site/src/pages/features/index.astro"), "2026-12-02")

    assert.deepEqual(
        extractEarlyHintLinks(
            `<!doctype html><html><head>
                <link rel="preload" href="/_astro/bricolage.woff2" as="font" type="font/woff2" crossorigin>
                <link rel="stylesheet" href="/_astro/conditional.css" media="print, (max-aspect-ratio: 20/51)">
                <link rel="preload" href="/art/hero-cube.webp" as="image" type="image/webp" fetchpriority="high">
                <link rel="preload" href="/art/hero-tall.webp" media="(max-aspect-ratio: 3/4)" as="image" type="image/webp">
                <script type="module" src="/_astro/home.abc123.js"></script>
                <link id="rest-css" rel="stylesheet" href="/_astro/rest.def456.css" media="print">
                <noscript><link rel="stylesheet" href="/_astro/rest.def456.css"></noscript>
            </head><body><script type="module" src="/_astro/body.xyz789.js"></script></body></html>`,
        ),
        [
            "</_astro/bricolage.woff2>; rel=preload; as=font; type=font/woff2; crossorigin",
            "</art/hero-cube.webp>; rel=preload; as=image",
            "</_astro/home.abc123.js>; rel=preload; as=script; crossorigin",
        ],
    )
    assert.deepEqual(
        extractEarlyHintLinks(
            `<!doctype html><html><head>
                <link id="rest-css" rel="stylesheet" href="/_astro/rest.def456.css" media="all">
                <link rel="preload" href="/_astro/bricolage.woff2" as="font" type="font/woff2" crossorigin>
                <script type="module" src="/_astro/home.abc123.js"></script>
            </head></html>`,
        ),
        [
            "</_astro/rest.def456.css>; rel=preload; as=style",
            "</_astro/bricolage.woff2>; rel=preload; as=font; type=font/woff2; crossorigin",
            "</_astro/home.abc123.js>; rel=preload; as=script; crossorigin",
        ],
    )

    const multiTargets = docsTargets([
        { folder: "nightly", channel: "nightly" },
        { folder: "1000.0.0", channel: "stable" },
        { folder: "1000.1.0", channel: "stable" },
    ])
    const prefixes = nonDefaultDocsPrefixes(multiTargets)
    assert.deepEqual(prefixes, ["/docs/1000.0.0/", "/docs/1000.1.0/", "/docs/nightly/"])

    const multiRedirects = buildRedirects(multiTargets)
    assert.match(multiRedirects, /^\/docs\/latest \/docs\/ 302$/m)
    assert.match(multiRedirects, /^\/docs\/1000\.1\.0 \/docs\/ 302$/m)
    assert.match(multiRedirects, /^\/docs\/1000\.1\.0\/\* \/docs\/:splat 302$/m)
    assert.doesNotMatch(multiRedirects, /^\/docs\/nightly /m)
    assert.doesNotMatch(multiRedirects, /^\/docs\/1000\.0\.0 /m)

    const multiHeaders = appendDocsNoindexHeaders("", prefixes)
    for (const pattern of [
        "/docs/1000.0.0",
        "/docs/1000.0.0/*",
        "/docs/1000.1.0",
        "/docs/1000.1.0/*",
        "/docs/nightly",
        "/docs/nightly/*",
    ]) {
        assert.ok(
            multiHeaders.includes(`${pattern}\n  X-Robots-Tag: noindex, nofollow`),
            `Missing noindex, nofollow rule for ${pattern}`,
        )
    }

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
        const picture = new URL(content(html, /<meta property="og:image" content="([^"]*)"/)).pathname
        assert.ok(existsSync(join(dist, picture)), `${address} is shared with ${picture}, which is missing`)
        assert.equal(content(html, /<meta name="twitter:image" content="([^"]*)"/), `${site}${picture}`)
        assert.doesNotMatch(html, /name="robots"/)
    }
})

test("Every feature is shared with a picture of its own, and so are its guides", () => {
    const shared = (path) => content(pageOf(`${site}${path}`), /<meta property="og:image" content="([^"]*)"/)
    const pictures = new Set(FE.map((feature) => shared(featurePath(feature))))
    assert.equal(pictures.size, FE.length, "Two features share one picture")
    for (const feature of FE)
        for (const [guide] of featureDocs(feature)) assert.equal(shared(guide), shared(featurePath(feature)))
    // A preview drawn for another size is cut off in chats
    for (const file of pictures) {
        const jpeg = readFileSync(join(dist, new URL(file).pathname))
        let at = 2
        while (jpeg[at + 1] < 0xc0 || jpeg[at + 1] > 0xc3) at += 2 + jpeg.readUInt16BE(at + 2)
        assert.deepEqual([jpeg.readUInt16BE(at + 7), jpeg.readUInt16BE(at + 5)], [1280, 640], file)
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
        assert.ok(html.includes(`<h1>${feature.h}</h1>`), `${feature.n} has no heading`)
        assert.match(feature.h, /Fluxer$/, `${feature.n} does not say in its heading what it is for`)
        assert.ok(html.includes(feature.intro), `${feature.n} has no introduction`)
        assert.ok(html.includes(feature.f[0].replaceAll("'", "&#39;")), `${feature.n} is missing its facts`)
        assert.ok(!html.includes('id="v-home"'), `${feature.n} embeds hidden homepage markup`)
        for (const [href] of featureDocs(feature)) {
            assert.ok(html.includes(`href="${href}"`), `${feature.n} does not link ${href}`)
            assert.ok(existsSync(join(dist, href, "index.html")), `${href} is not a page`)
        }
    }
})

test("Pages kept out of search say so, and alias docs prefixes redirect instead of emitting stub HTML", () => {
    const notFoundHtml = readFileSync(join(dist, "404.html"), "utf8")
    assert.match(notFoundHtml, /name="robots" content="noindex, nofollow"/)
    assert.doesNotMatch(notFoundHtml, /<link\b[^>]*\brel="canonical"/i)
    for (const target of docsTargets()) {
        if (target.alias) {
            const aliasIndex = join(dist, target.alias.replace(/^\//, ""), "index.html")
            assert.equal(
                existsSync(aliasIndex),
                false,
                `${target.alias} should redirect via _redirects, not emit stub HTML`,
            )
        }
        if (!target.isDefault) {
            const versionIndex = join(dist, target.base.replace(/^\//, ""), "index.html")
            const versionHtml = readFileSync(versionIndex, "utf8")
            assert.match(versionHtml, /name="robots" content="noindex, nofollow"/)
            assert.doesNotMatch(versionHtml, /<link\b[^>]*\brel="canonical"/i)
        }
    }
})

test("LLM text endpoints are generated from features and docs, omitted from HTML alternate links and kept out of the sitemap", () => {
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
    for (const address of listed) {
        const html = pageOf(address)
        assert.doesNotMatch(
            html,
            /<link\b[^>]*rel="alternate"[^>]*href="\/llms\.txt"/,
            `${address} must not emit a rel="alternate" link to /llms.txt`,
        )
    }
})

// Catches: A search that ships without its license, a link that brings it in front of visitors, or a library nobody added it for
test("The docs search stands beside its license, no page links to it, and another library stops the build", () => {
    assert.match(readFileSync(join(dist, "pagefind/LICENSE.txt"), "utf8"), /Copyright \(c\) Pagefind[\s\S]*MIT License/)
    const pages = globSync("**/*.html", { cwd: dist })
    const linking = pages.filter((file) => /href="[^"]*LICENSE\.txt/.test(readFileSync(join(dist, file), "utf8")))
    assert.deepEqual(linking, [])
    const script = (id) => ({ "a.js": { type: "chunk", modules: { [id]: { renderedLength: 1 } } } })
    assert.doesNotThrow(() => refuseLibraries(script("/site/src/scripts/home.js")))
    assert.throws(
        () => refuseLibraries(script("/site/node_modules/.pnpm/gsap@3/node_modules/gsap/index.js")),
        /^Error: gsap /,
    )
})

test("Cloudflare Workers Static Assets headers set strict hashed CSP, HSTS, caching and noindex rules", () => {
    const headersPath = join(dist, "_headers")
    assert.ok(existsSync(headersPath), "_headers is missing from dist")
    const headers = readFileSync(headersPath, "utf8")
    assert.doesNotMatch(headers, /\bno-transform\b/i)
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
    const allHtmlFiles = globSync("**/*.html", { cwd: dist })
    assert.ok(allHtmlFiles.length >= listed.length, "Expected built HTML files in dist")
    for (const rel of allHtmlFiles) {
        const html = readFileSync(join(dist, rel), "utf8")
        for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi)) {
            const attrs = match[1] ?? "",
                body = match[2] ?? ""
            if (/\bsrc\s*=/i.test(attrs) || /type\s*=\s*["']?application\/ld\+json/i.test(attrs)) continue
            const digest = `'sha256-${createHash("sha256").update(body, "utf8").digest("base64")}'`
            assert.ok(scriptSrc.includes(digest), `${rel}: Missing CSP hash ${digest} for inline script`)
        }
    }
    assert.match(headers, /\/_astro\/\*\n\s+Cache-Control: public, max-age=31536000, immutable/)
    assert.match(headers, /\/art\/\*\n\s+Cache-Control: [^\n]*stale-while-revalidate/)
    const pagefindBlock = headerBlock(headers, "/pagefind/*")
    assert.ok(pagefindBlock, "Missing /pagefind/* block in _headers")
    assert.match(pagefindBlock, /^\s+Cache-Control: [^\n]*stale-while-revalidate/m)
    assert.match(pagefindBlock, /^\s+X-Robots-Tag: noindex, nofollow$/m)
    for (const route of ["/favicon*", "/icon-*.png", "/apple-touch-icon.png", "/og-image.png", "/site.webmanifest"]) {
        assert.ok(
            headers.includes(`${route}\n  Cache-Control: public, max-age=86400, stale-while-revalidate=604800`),
            `Missing icon, manifest or share image cache rule for ${route}`,
        )
    }
    const rootBlock = headerBlock(headers, "/*")
    assert.ok(rootBlock, "Missing root /* block in _headers")
    assert.doesNotMatch(rootBlock, /^\s+x-robots-tag\s*:.*noindex/im)
    assert.doesNotMatch(headers, /^\/sitemap\.xml\b/m, "sitemap.xml must not carry X-Robots-Tag: noindex")
    for (const path of [
        "/404",
        "/404.html",
        "/llms.txt",
        "/llms-full.txt",
        "/*.md",
        `/${indexNowKey}.txt`,
        "/docs/nightly",
        "/docs/nightly/*",
    ]) {
        assert.ok(
            headers.includes(`${path}\n  X-Robots-Tag: noindex, nofollow`),
            `Missing noindex, nofollow header rule for ${path}`,
        )
    }
    assert.doesNotMatch(headers, /^\s+X-Robots-Tag:\s*noindex\s*$/im, "Every noindex header must also include nofollow")
    const headerRules = headers.split(/\r?\n/).filter((line) => line.startsWith("/"))
    assert.ok(
        headerRules.length <= 100,
        `Built _headers has ${headerRules.length} rules, exceeding Cloudflare's 100-rule limit`,
    )
    assert.equal(appendDocsNoindexHeaders(headers, ["/docs/nightly/"]), headers)
})

test("The homepage links every feature page statically, pre-renders opening hero copy and highlights Fluxerly.js", () => {
    const html = pageOf(`${site}/`)
    for (const feature of FE) {
        assert.ok(html.includes(`href="${featurePath(feature)}"`), `Homepage first HTML misses ${featurePath(feature)}`)
    }
    const heading = /<h1\b[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1].replace(/<[^>]+>/g, "")
    assert.match(heading ?? "", /^NeonFlux\b.*\bFluxer bot\b/, "The heading must say what NeonFlux is")
    assert.match(html, /<p>NeonFlux is free and open source\./, "The page must say that it is free and open source")
    const mascot = /<a\b[^>]*\bdata-fx-conductor\b[^>]*>[^]*?<\/a>/.exec(html)?.[0]
    assert.ok(mascot?.includes("data-fx-mascot"), "The mascot needs a link even before its animation loads")
    assert.ok(mascot.includes('href="https://fluxerly.neontechspace.com/"'))
    const origin = /<section\b[^>]*id="fluxerly"[^>]*>[^]*?<\/section>/.exec(html)?.[0] ?? ""
    assert.ok(
        origin.includes("data-fx-conductor") && /<h2>Built on /.test(origin),
        "Fluxerly.js has a section of its own",
    )
    assert.match(origin, /<a class="alt" href="https:\/\/fluxerly\.neontechspace\.com\/"/)
    const door =
        /<a class="doorway" href="https:\/\/fluxerly\.neontechspace\.com\/"[^>]*>([^]*?)<\/a>/.exec(origin)?.[1] ?? ""
    assert.ok(
        door.includes("data-fx-conductor") && !door.includes("<a "),
        "The whole door is one link, with nobody's own link inside it",
    )
    assert.ok(existsSync(join(dist, "art/fluxerly/mascot.webp")))
    assert.ok(html.includes("data-fx-face"))
})

test("Structured data has zero dangling @id refs across every listed page and matches the schema contract", () => {
    for (const address of listed) {
        const nodes = jsonLdGraph(pageOf(address))
        assert.deepEqual(findDanglingIdRefs(nodes), [], `${address} has dangling JSON-LD @id references`)
        const ids = nodes.map((node) => node["@id"]).filter(Boolean)
        assert.equal(new Set(ids).size, ids.length, `${address} has duplicate top-level JSON-LD @id values`)
        for (const breadcrumb of nodes.filter((node) => node["@type"] === "BreadcrumbList")) {
            assert.deepEqual(
                breadcrumb.itemListElement?.[0],
                {
                    "@type": "ListItem",
                    position: 1,
                    name: "Home",
                    item: `${site}/`,
                },
                `${address} BreadcrumbList must start with Home pointing to ${site}/`,
            )
            for (const step of breadcrumb.itemListElement ?? []) {
                if (typeof step.item === "string") {
                    assert.equal(
                        isExcludedPath(new URL(step.item, site).pathname),
                        false,
                        `${address} BreadcrumbList leaks excluded URL ${step.item}`,
                    )
                }
            }
        }
    }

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
    assert.equal(org?.["@id"], "https://github.com/NeonTechSpace#organization")
    assert.equal(org?.url, "https://github.com/NeonTechSpace")
    assert.deepEqual(org?.sameAs, ["https://www.npmjs.com/org/neontechspace"])
    assert.deepEqual(org?.logo, {
        "@type": "ImageObject",
        url: "https://avatars.githubusercontent.com/u/270910665?v=4",
        width: 460,
        height: 460,
    })
    assert.equal(
        homeNodes.some((node) => node["@type"] === "FAQPage"),
        false,
        "Homepage must not emit retired FAQPage schema",
    )

    const docsIndexNodes = jsonLdGraph(pageOf(`${site}/docs/`))
    assert.ok(docsIndexNodes.some((node) => node["@type"] === "CollectionPage"))
    assert.ok(docsIndexNodes.some((node) => node["@type"] === "BreadcrumbList"))
    assert.ok(docsIndexNodes.some((node) => node["@type"] === "WebSite"))
    assert.ok(docsIndexNodes.some((node) => node["@type"] === "Organization"))

    const guideHtml = pageOf(`${site}/docs/features/moderation/`)
    const guideNodes = jsonLdGraph(guideHtml)
    const article = guideNodes.find((node) => node["@type"] === "TechArticle")
    assert.equal(article?.url, `${site}/docs/features/moderation/`)
    assert.deepEqual(article?.mainEntityOfPage, {
        "@type": "WebPage",
        "@id": `${site}/docs/features/moderation/`,
    })
    assert.match(article?.datePublished ?? "", /^\d{4}-\d{2}-\d{2}/)
    assert.match(article?.dateModified ?? "", /^\d{4}-\d{2}-\d{2}/)
    assert.match(guideHtml, /<meta property="article:published_time" content="\d{4}-\d{2}-\d{2}/)
    assert.match(guideHtml, /<meta property="article:modified_time" content="\d{4}-\d{2}-\d{2}/)
    assert.ok(guideNodes.some((node) => node["@type"] === "BreadcrumbList"))
    assert.ok(guideNodes.some((node) => node["@type"] === "WebSite"))
    assert.ok(guideNodes.some((node) => node["@type"] === "Organization"))

    const featureNodes = jsonLdGraph(pageOf(`${site}/features/moderation/`))
    assert.ok(featureNodes.some((node) => node["@type"] === "WebPage"))
    assert.ok(featureNodes.some((node) => node["@type"] === "BreadcrumbList"))
    assert.ok(featureNodes.some((node) => node["@type"] === "WebSite"))
    assert.ok(featureNodes.some((node) => node["@type"] === "Organization"))

    const normalized = normalizeGraph([
        techArticleGraph({
            title: "Example",
            description: "Example description",
            path: "/docs/example/",
            datePublished: "2026-11-01",
            dateModified: "2026-12-01",
        }),
        organization,
    ])
    assert.deepEqual(findDanglingIdRefs(normalized), [])
    assert.equal(normalized.filter((node) => node["@id"] === organization["@id"]).length, 1)
    assert.equal(normalized[0].datePublished, "2026-11-01")
    assert.equal(normalized[0].dateModified, "2026-12-01")
    const undated = techArticleGraph({ title: "Undated", description: "No dates", path: "/docs/undated/" })[0]
    assert.equal("datePublished" in undated, false)
    assert.equal("dateModified" in undated, false)
})

test("IndexNow verification file, offline notification payload and CLI modes match the built sitemap", async () => {
    const keyFile = readFileSync(join(dist, `${indexNowKey}.txt`), "utf8")
    assert.equal(keyFile.trim(), indexNowKey)
    assert.equal(
        await readIndexNowKey("key.txt", indexNowKey, { readFile: async () => `${indexNowKey}\n` }),
        indexNowKey,
    )
    await assert.rejects(
        () => readIndexNowKey("key.txt", indexNowKey, { readFile: async () => "not-a-valid-key\n" }),
        /does not match/,
    )

    assert.deepEqual(parseIndexNowArgs([]), { dryRun: false, urls: undefined })
    assert.deepEqual(parseIndexNowArgs(["--dry-run", "--urls", "/,/docs/"]), {
        dryRun: true,
        urls: ["/", "/docs/"],
    })
    assert.throws(() => parseIndexNowArgs(["--unknown"]), /Unknown IndexNow argument/)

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

    let dryRunCalled = false
    const dryRun = await submitIndexNow(
        { distDir: dist, dryRun: true },
        {
            fetch: async () => {
                dryRunCalled = true
                return { status: 200, text: async () => "" }
            },
        },
    )
    assert.equal(dryRunCalled, false)
    assert.equal(dryRun.dryRun, true)
    assert.equal(dryRun.urlCount, listed.length)
    assert.deepEqual(dryRun.payload, payload)

    let customSent = null
    const customResult = await submitIndexNow(
        { distDir: dist, urls: ["/", "/docs/features/moderation/"] },
        {
            fetch: async (_endpoint, init) => {
                customSent = JSON.parse(init.body)
                return { status: 202, text: async () => "" }
            },
        },
    )
    assert.equal(customResult.status, 202)
    assert.equal(customResult.urlCount, 2)
    assert.deepEqual(customSent.urlList, [`${site}/`, `${site}/docs/features/moderation/`])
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

function readTagAttr(attrs, name) {
    const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(attrs)
    return match?.[1] ?? match?.[2] ?? match?.[3]
}

function hasAlternateTextLink(html) {
    for (const match of html.matchAll(/<link\b([^>]*)>/gi)) {
        const attrs = match[1] ?? ""
        const relTokens = (readTagAttr(attrs, "rel") ?? "").toLowerCase().split(/\s+/)
        const href = (readTagAttr(attrs, "href") ?? "").split(/[?#]/, 1)[0] ?? ""
        if (relTokens.includes("alternate") && /(?:llms|\.(?:md|txt))$/i.test(href)) return true
    }
    return false
}

function hasRobotsNoindexNofollow(html) {
    for (const match of html.matchAll(/<meta\b([^>]*)>/gi)) {
        const attrs = match[1] ?? ""
        const name = (readTagAttr(attrs, "name") ?? "").trim().toLowerCase()
        const contentValue = (readTagAttr(attrs, "content") ?? "").trim().toLowerCase()
        if (name === "robots" && /\bnoindex\b/.test(contentValue) && /\bnofollow\b/.test(contentValue)) return true
    }
    return false
}

function isExcludedPath(pathname) {
    return (
        /^\/404(?:\.html|\/)?$/i.test(pathname) ||
        /^\/docs\/(?:nightly|latest|\d+\.\d+\.\d+(?:-[^/]+)?)(?:\/|$)/i.test(pathname) ||
        /\.(?:md|txt|json|xml)$/i.test(pathname)
    )
}

test("Every sitemap page has substantial unique main content, zero crawler leaks and zero prose orphans", () => {
    const listedSet = new Set(listed.map((address) => new URL(address).pathname))
    const shinglesByUrl = new Map()
    const mainInLinks = new Map([...listedSet].map((pathname) => [pathname, new Set()]))

    for (const address of listed) {
        const pathname = new URL(address).pathname
        const html = pageOf(address)
        assert.equal(
            hasAlternateTextLink(html),
            false,
            `${address} must not emit rel="alternate" links to llms.txt or .md/.txt files`,
        )

        for (const match of html.matchAll(/<a\b([^>]*)>/gi)) {
            const attrs = match[1] ?? ""
            const rawHref = readTagAttr(attrs, "href")
            if (!rawHref || /^(?:#|mailto:|tel:|javascript:)/i.test(rawHref)) continue
            if (/^https?:\/\//i.test(rawHref) && !/^https?:\/\/neonflux\.neontechspace\.com(?:\/|$)/i.test(rawHref)) {
                continue
            }
            let targetPath
            try {
                targetPath = new URL(rawHref, address).pathname
            } catch {
                continue
            }
            if (isExcludedPath(targetPath)) {
                const relTokens = (readTagAttr(attrs, "rel") ?? "").toLowerCase().split(/\s+/)
                assert.ok(
                    relTokens.includes("nofollow"),
                    `${pathname} links excluded target ${rawHref} without rel="nofollow"`,
                )
            }
        }

        const mainHtml = (/<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html)?.[1] ?? "")
            .replace(/<footer\b[^>]*>[\s\S]*?<\/footer>/gi, " ")
            .replace(
                /<nav\b[^>]*class="[^"]*\b(?:prose-crumbs|fcrumb|turn|nxs|foot-feats)\b[^"]*"[^>]*>[\s\S]*?<\/nav>/gi,
                " ",
            )
        const words =
            mainHtml
                .replace(/<(script|style|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
                .replace(/<[^>]+>/g, " ")
                .replace(/&[a-z0-9#]+;/gi, " ")
                .toLowerCase()
                .match(/[a-z0-9][a-z0-9_-]*/g) ?? []
        // A feature page shows a working example instead of describing it, and the docs' start is a list of names. Both
        // need fewer words than a guide
        const fewest = pathname.startsWith("/features/") || pathname === "/docs/" ? 200 : 250
        assert.ok(words.length >= fewest, `${address} is too thin for sitemap.xml (${words.length} main words)`)
        const shingles = new Set()
        for (let i = 0; i <= words.length - 5; i++) shingles.add(words.slice(i, i + 5).join(" "))
        shinglesByUrl.set(address, shingles)

        for (const match of mainHtml.matchAll(/<a\b([^>]*)>/gi)) {
            const attrs = match[1] ?? ""
            const relTokens = (readTagAttr(attrs, "rel") ?? "").toLowerCase().split(/\s+/)
            if (relTokens.includes("nofollow")) continue
            const rawHref = readTagAttr(attrs, "href")
            if (!rawHref || /^(?:#|mailto:|tel:|javascript:)/i.test(rawHref)) continue
            if (/^https?:\/\//i.test(rawHref) && !/^https?:\/\/neonflux\.neontechspace\.com(?:\/|$)/i.test(rawHref)) {
                continue
            }
            let target
            try {
                target = new URL(rawHref, address).pathname
            } catch {
                continue
            }
            if (!target.endsWith("/")) target = `${target}/`
            if (target !== pathname && mainInLinks.has(target)) {
                mainInLinks.get(target).add(pathname)
            }
        }
    }

    const entries = [...shinglesByUrl.entries()]
    for (let i = 0; i < entries.length; i++) {
        const [urlA, setA] = entries[i]
        for (let j = i + 1; j < entries.length; j++) {
            const [urlB, setB] = entries[j]
            let intersection = 0
            const [small, large] = setA.size <= setB.size ? [setA, setB] : [setB, setA]
            for (const shingle of small) {
                if (large.has(shingle)) intersection++
            }
            const union = setA.size + setB.size - intersection
            const jaccard = union > 0 ? intersection / union : 0
            const overlap = small.size > 0 ? intersection / small.size : 0
            assert.ok(
                jaccard < 0.35,
                `Near-duplicate sitemap pair (${jaccard.toFixed(3)} Jaccard): ${urlA} <-> ${urlB}`,
            )
            assert.ok(
                overlap < 0.7,
                `Subset-duplicate sitemap pair (${overlap.toFixed(3)} overlap): ${urlA} <-> ${urlB}`,
            )
        }
    }

    const orphans = [...mainInLinks.entries()]
        .filter(([pathname, sources]) => pathname !== "/" && sources.size === 0)
        .map(([pathname]) => pathname)
    assert.deepEqual(orphans, [], `Indexable sitemap pages have zero prose <main> in-links: ${orphans.join(", ")}`)

    let nonSitemapCount = 0
    for (const file of globSync(`${dist}/**/*.html`)) {
        const rel = relative(dist, file).replaceAll("\\", "/")
        const pathname =
            rel === "index.html"
                ? "/"
                : rel.endsWith("/index.html")
                  ? `/${rel.slice(0, -"index.html".length)}`
                  : `/${rel}`
        const html = readFileSync(file, "utf8")
        assert.equal(
            hasAlternateTextLink(html),
            false,
            `${pathname} must not emit rel="alternate" links to llms.txt or .md/.txt`,
        )
        if (listedSet.has(pathname)) continue
        nonSitemapCount++
        assert.equal(
            hasRobotsNoindexNofollow(html),
            true,
            `Non-sitemap page ${pathname} must carry meta robots noindex, nofollow`,
        )
        assert.doesNotMatch(
            html,
            /<link\b[^>]*\brel="canonical"/i,
            `Non-sitemap page ${pathname} must not emit rel="canonical"`,
        )
    }
    assert.ok(nonSitemapCount > 0, "Expected non-sitemap HTML files in dist/ to verify noindex, nofollow coverage")
})

test("Deployment notifications compare actual content, skip unchanged builds and retry unacknowledged changes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "indexnow-state-"))
    const origin = "https://example.test"
    const opts = { origin, distDir: dir, stateDir: dir }
    const root = origin + "/"
    const docs = origin + "/docs/"
    const page = (text, asset) =>
        '<html><head><title>Guide</title><script src="' +
        asset +
        '"></script></head><body><main>' +
        text +
        "</main></body></html>"
    const initial = join(dir, "previous.json")
    const accept = () => writeFileSync(initial, readFileSync(join(dir, "indexnow.json")))
    const posted = []
    const send = async () =>
        submitIndexNow(opts, {
            fetch: async (_url, init) => {
                posted.push(JSON.parse(init.body).urlList)
                return new Response("", { status: 200 })
            },
        })
    try {
        mkdirSync(join(dir, "docs"))
        writeFileSync(join(dir, indexNowKey + ".txt"), indexNowKey)
        writeFileSync(initial, "{}")
        const sitemap = join(dir, "sitemap.xml")
        const entry = (url) => "<url><loc>" + url + "</loc><lastmod>2020-01-01</lastmod></url>"
        writeFileSync(sitemap, "<urlset>" + entry(root) + entry(docs) + "</urlset>")
        writeFileSync(join(dir, "index.html"), page("Home", "old.js"))
        writeFileSync(join(dir, "docs/index.html"), page("Guide", "old.js"))
        await send()
        assert.deepEqual(posted.shift(), [root, docs])
        accept()
        writeFileSync(join(dir, "index.html"), page("Home", "new.js"))
        assert.equal((await send()).skipped, true)
        assert.equal(posted.length, 0)
        writeFileSync(join(dir, "docs/index.html"), page("New content", "new.js"))
        await assert.rejects(submitIndexNow(opts, { fetch: async () => new Response("", { status: 503 }) }), /503/)
        await send()
        assert.deepEqual(posted.shift(), [docs])
        accept()
        writeFileSync(sitemap, "<urlset>" + entry(root) + "</urlset>")
        await send()
        assert.deepEqual(posted.shift(), [docs])
        accept()
        assert.equal((await send()).skipped, true)
        writeFileSync(initial, JSON.stringify({ "https://other.example/": "unknown" }))
        await assert.rejects(send(), /Unexpected URL/)
        assert.equal(posted.length, 0)
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})
