import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readdir, readFile, writeFile } from "node:fs/promises"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { docsTargets } from "./docs/versions.js"

const isoDate = /^\d{4}-\d{2}-\d{2}$/
const datedPaths = [":/projects/site/src", ":/projects/site/content/docs"]
// The files that hold a page's words. A search engine stops trusting dates that move with every change of the looks
const homeSourceFiles = [
    "projects/site/src/pages/index.astro",
    "projects/site/src/features.js",
    "projects/site/src/areas.js",
    "projects/site/src/scripts/evening.js",
    "projects/site/src/components/Evening.astro",
]
const featureSourceFiles = ["projects/site/src/pages/features/[feature].astro", "projects/site/src/features.js"]
const overviewSourceFiles = [
    "projects/site/src/pages/features/index.astro",
    "projects/site/src/features.js",
    "projects/site/src/areas.js",
]

function isValidIsoDate(value) {
    if (typeof value !== "string" || !isoDate.test(value)) return false
    const parsed = new Date(`${value}T00:00:00Z`)
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

function compareStrings(a, b) {
    return a < b ? -1 : a > b ? 1 : 0
}

export function nonDefaultDocsPrefixes(targets = docsTargets()) {
    const prefixes = new Set()
    for (const target of targets) {
        if (target.alias) prefixes.add(target.alias)
        if (!target.isDefault && target.base) prefixes.add(target.base)
    }
    return [...prefixes].toSorted(compareStrings)
}

export const defaultRobotsDisallows = ["/cdn-cgi/", "/pagefind/"]

export function buildRobotsTxt(site, disallows = [...defaultRobotsDisallows]) {
    const rules = [...new Set(disallows.filter(Boolean))].map((prefix) => `Disallow: ${prefix}`)
    const lines = ["User-agent: *", ...rules]
    return `${lines.join("\n")}\n\nSitemap: ${new URL("sitemap.xml", site).href}\n`
}

/** Old addresses of the docs, and every page of `pathnames` without the slash at its end, which leads to the page for good */
export function buildRedirects(targets = docsTargets(), pathnames = []) {
    const lines = ["/docs/latest /docs/ 302", "/docs/latest/* /docs/:splat 302"]
    const seen = new Set(["/docs/latest"])
    for (const target of targets) {
        if (!target.alias || !target.base) continue
        const source = target.alias.replace(/\/$/, "")
        if (!source || seen.has(source)) continue
        seen.add(source)
        const destination = target.base.endsWith("/") ? target.base : `${target.base}/`
        lines.push(`${source} ${destination} 302`, `${source}/* ${destination}:splat 302`)
    }
    for (const pathname of pathnames) {
        const path = pathname.replace(/^\/|\/$/g, "")
        if (path) lines.push(`/${path} /${path}/ 301`)
    }
    return `${lines.join("\n")}\n`
}

function newestDate(fileDates, files) {
    if (!fileDates) return undefined
    let best = ""
    for (const file of files) {
        const date = fileDates.get(file)?.last
        if (isValidIsoDate(date) && date > best) best = date
    }
    return best || undefined
}

export function routeLastmodResolver(fileDates, defaultDocsFolder, fallback) {
    if (!fileDates?.size) return () => fallback
    return (pathname) => {
        const clean = pathname.replace(/^\/|\/$/g, "")
        if (!clean) return newestDate(fileDates, homeSourceFiles) ?? fallback
        if (clean === "features") return newestDate(fileDates, overviewSourceFiles) ?? fallback
        if (clean.startsWith("features/")) return newestDate(fileDates, featureSourceFiles) ?? fallback
        if (clean === "docs")
            return newestDate(fileDates, [`projects/site/content/docs/${defaultDocsFolder}/index.md`]) ?? fallback
        if (clean.startsWith("docs/")) {
            const slug = clean.slice("docs/".length)
            return newestDate(fileDates, [`projects/site/content/docs/${defaultDocsFolder}/${slug}.md`]) ?? fallback
        }
        return fallback
    }
}

export function buildSitemap(site, pathnames, lastmod) {
    const resolveDate = typeof lastmod === "function" ? lastmod : () => lastmod
    const byLoc = new Map()
    for (const pathname of pathnames) {
        const loc = new URL(pathname, site).href
        if (!byLoc.has(loc)) byLoc.set(loc, pathname)
    }
    const entries = [...byLoc.entries()]
        .toSorted(([a], [b]) => compareStrings(a, b))
        .map(([loc, pathname]) => {
            const date = resolveDate(pathname)
            const stamp = isValidIsoDate(date) ? `<lastmod>${date}</lastmod>` : ""
            return `    <url><loc>${loc.replaceAll("&", "&amp;")}</loc>${stamp}</url>`
        })
    const body = entries.length ? `${entries.join("\n")}\n` : ""
    return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}</urlset>\n`
}

function hasNoindexRule(headersText, pattern) {
    let inBlock = false
    for (const rawLine of headersText.split(/\r?\n/)) {
        const trimmed = rawLine.trim()
        if (!trimmed) {
            inBlock = false
            continue
        }
        if (trimmed.startsWith("#")) continue
        if (!/^\s/.test(rawLine)) {
            inBlock = trimmed === pattern
            continue
        }
        if (inBlock && /^x-robots-tag\s*:\s*noindex\b/i.test(trimmed)) return true
    }
    return false
}

export function appendDocsNoindexHeaders(headersText, prefixes = nonDefaultDocsPrefixes()) {
    const blocks = []
    const added = new Set()
    for (const prefix of prefixes) {
        if (!prefix) continue
        const bare = prefix.replace(/\/$/, "")
        const wildcard = `${prefix.endsWith("/") ? prefix : `${prefix}/`}*`
        for (const pattern of [bare, wildcard]) {
            if (!pattern || added.has(pattern) || hasNoindexRule(headersText, pattern)) continue
            added.add(pattern)
            blocks.push(`${pattern}\n  X-Robots-Tag: noindex, nofollow`)
        }
    }
    const base = headersText.trimEnd()
    if (!blocks.length) return base ? `${base}\n` : ""
    return base ? `${base}\n\n${blocks.join("\n\n")}\n` : `${blocks.join("\n\n")}\n`
}

// The build loads this file twice, for its configuration and for its pages, and both share what one git pass found
const datesKey = Symbol.for("neonflux.gitFileDates")

/**
 * The first and the last commit date (YYYY-MM-DD) of every tracked file under the site source and docs paths, as
 * { first, last } by its path in the repository. Null on shallow checkouts or git errors
 */
export function gitFileDates() {
    if (globalThis[datesKey] === undefined) globalThis[datesKey] = readGitFileDates()
    return globalThis[datesKey]
}

function readGitFileDates(warn = console.warn) {
    try {
        // This file moves when the pages are built, so git finds the repository from where the build runs
        const cwd = process.cwd()
        const isShallow = execFileSync("git", ["rev-parse", "--is-shallow-repository"], {
            cwd,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
        }).trim()
        if (isShallow === "true") {
            warn("Sitemap lastmod: Shallow git checkout, falling back to build date")
            return null
        }
        const log = execFileSync("git", ["log", "HEAD", "--format=DATE:%cs", "--name-only", "--", ...datedPaths], {
            cwd,
            encoding: "utf8",
            maxBuffer: 16 * 1024 * 1024,
            stdio: ["ignore", "pipe", "pipe"],
        })
        const dates = new Map()
        let current = ""
        for (const raw of log.split("\n")) {
            const line = raw.trim()
            if (!line) continue
            if (line.startsWith("DATE:")) {
                current = line.slice(5)
            } else if (isValidIsoDate(current)) {
                // The newest commit comes first
                dates.set(line, { first: current, last: dates.get(line)?.last ?? current })
            }
        }
        if (!dates.size) {
            warn("Sitemap lastmod: Git log returned no matching file dates, falling back to build date")
            return null
        }
        return dates
    } catch (error) {
        const rawStderr = error && typeof error === "object" && "stderr" in error ? error.stderr : ""
        const stderr = (
            typeof rawStderr === "string" ? rawStderr : Buffer.isBuffer(rawStderr) ? rawStderr.toString("utf8") : ""
        ).trim()
        const reason = stderr || (error instanceof Error ? error.message : String(error))
        warn(`Sitemap lastmod: Unable to read git dates (${reason}), falling back to build date`)
        return null
    }
}

async function collectHtmlFiles(root) {
    const out = []
    for (const entry of await readdir(root, { withFileTypes: true })) {
        const full = join(root, entry.name)
        if (entry.isDirectory()) out.push(...(await collectHtmlFiles(full)))
        else if (entry.name.endsWith(".html")) out.push(full)
    }
    return out
}

const htmlAttrPatterns = {
    rel: /\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i,
    href: /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i,
    as: /\bas\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i,
    media: /\bmedia\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i,
    src: /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i,
    type: /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i,
}

function readHtmlAttr(attrs, name) {
    const match = htmlAttrPatterns[name].exec(attrs)
    return (match?.[1] ?? match?.[2] ?? match?.[3] ?? "").trim()
}

export function extractEarlyHintLinks(html) {
    const headMatch = /<head\b[^>]*>([\s\S]*?)<\/head>/i.exec(html)
    const scope = (headMatch ? headMatch[1] : html).replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, "")
    const styles = []
    const fonts = []
    const images = []
    const scripts = []
    const seen = new Set()
    const add = (bucket, value) => {
        if (seen.has(value)) return
        seen.add(value)
        bucket.push(value)
    }
    for (const match of scope.matchAll(/<link\b([^>]*)>/gi)) {
        const attrs = match[1] ?? ""
        const rel = readHtmlAttr(attrs, "rel").toLowerCase()
        const href = readHtmlAttr(attrs, "href")
        if (!href) continue
        if (
            rel === "stylesheet" &&
            ["", "all"].includes(readHtmlAttr(attrs, "media").toLowerCase()) &&
            /^\/_astro\/[^/]+\.css$/.test(href)
        ) {
            add(styles, `<${href}>; rel=preload; as=style`)
        } else if (
            rel === "preload" &&
            readHtmlAttr(attrs, "as").toLowerCase() === "font" &&
            /^\/_astro\/[^/]+\.woff2$/.test(href)
        ) {
            add(fonts, `<${href}>; rel=preload; as=font; type=font/woff2; crossorigin`)
        } else if (
            rel === "preload" &&
            readHtmlAttr(attrs, "as").toLowerCase() === "image" &&
            // A picture for certain screens only is left to the page, since a header would load it on every one
            !readHtmlAttr(attrs, "media") &&
            /^\/art\/[\w./-]+\.(?:webp|png|avif|jpe?g)$/.test(href)
        ) {
            add(images, `<${href}>; rel=preload; as=image`)
        }
    }
    for (const match of scope.matchAll(/<script\b([^>]*)>/gi)) {
        const attrs = match[1] ?? ""
        const type = readHtmlAttr(attrs, "type").toLowerCase()
        const src = readHtmlAttr(attrs, "src")
        if (type === "module" && /^\/_astro\/[^/]+\.js$/.test(src)) {
            add(scripts, `<${src}>; rel=preload; as=script; crossorigin`)
        }
    }
    return [...styles, ...fonts, ...images, ...scripts]
}

export function appendEarlyHintHeaders(headersText, routeHints) {
    const blocks = []
    for (const { pattern, links } of routeHints) {
        if (!pattern || !links?.length) continue
        blocks.push(`${pattern}\n${links.map((link) => `  Link: ${link}`).join("\n")}`)
    }
    const base = headersText.trimEnd()
    if (!blocks.length) return base ? `${base}\n` : ""
    return base ? `${base}\n\n${blocks.join("\n\n")}\n` : `${blocks.join("\n\n")}\n`
}

// Hash every executable inline script (skipping external scripts and JSON-LD data blocks) so Cloudflare Workers Static
// Assets can serve a strict script-src CSP without 'unsafe-inline'
function collectInlineScriptTokens(htmlFiles, contents) {
    const hashes = new Set()
    let hasSpeculationRules = false
    const pattern = /<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi
    for (let i = 0; i < htmlFiles.length; i++) {
        for (const match of contents[i].matchAll(pattern)) {
            const attrs = match[1] ?? "",
                body = match[2] ?? ""
            if (/\bsrc\s*=/i.test(attrs)) continue
            const typeMatch = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs)
            const type = (typeMatch?.[1] ?? typeMatch?.[2] ?? typeMatch?.[3] ?? "").trim().toLowerCase()
            if (type === "application/ld+json") continue
            if (type === "speculationrules") hasSpeculationRules = true
            hashes.add(`'sha256-${createHash("sha256").update(body, "utf8").digest("base64")}'`)
        }
    }
    const tokens = [...hashes].toSorted((a, b) => a.localeCompare(b))
    if (hasSpeculationRules) tokens.push("'inline-speculation-rules'")
    return tokens
}

function hasNoindexMeta(html) {
    for (const match of html.matchAll(/<meta\b([^>]*)>/gi)) {
        const attrs = match[1] ?? ""
        const name = /\bname\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs)
        const content = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs)
        const nameValue = (name?.[1] ?? name?.[2] ?? name?.[3] ?? "").trim().toLowerCase()
        const contentValue = (content?.[1] ?? content?.[2] ?? content?.[3] ?? "").toLowerCase()
        if (nameValue === "robots" && /\bnoindex\b/.test(contentValue)) return true
    }
    return false
}

// Writes sitemap.xml, robots.txt, _redirects and hashed CSP _headers after every build. The sitemap lists the pages
// that were built and allowed in search, so no page is ever listed by hand, and redirects, the 404 page and docs
// versions other than the main one stay out
export default function searchFiles() {
    let site = ""
    return {
        name: "neonflux-search-files",
        hooks: {
            "astro:config:done": ({ config }) => {
                site = config.site ?? ""
            },
            "astro:build:done": async ({ dir, pages }) => {
                if (!site) throw new Error("The search files integration needs `site` in astro.config.mjs")
                const pageChecks = await Promise.all(
                    pages.map(async ({ pathname }) => {
                        const file = new URL(`${pathname.replace(/^\//, "")}index.html`, dir)
                        const html = await readFile(file, "utf8").catch(() => "")
                        return html && !hasNoindexMeta(html) ? pathname : null
                    }),
                )
                const listedPathnames = pageChecks.filter((pathname) => pathname !== null)
                const forcedDate = isValidIsoDate(process.env.SITE_BUILD_DATE) ? process.env.SITE_BUILD_DATE : undefined
                const fallback = forcedDate ?? new Date().toISOString().slice(0, 10)
                const fileDates = forcedDate ? null : gitFileDates()
                const targets = docsTargets()
                const defaultDocsFolder = targets.find((target) => target.isDefault)?.folder ?? "nightly"
                const nonDefaultPrefixes = nonDefaultDocsPrefixes(targets)
                const resolveLastmod = routeLastmodResolver(fileDates, defaultDocsFolder, fallback)

                await writeFile(new URL("sitemap.xml", dir), buildSitemap(site, listedPathnames, resolveLastmod))
                await writeFile(new URL("robots.txt", dir), buildRobotsTxt(site, [...defaultRobotsDisallows]))
                await writeFile(new URL("_redirects", dir), buildRedirects(targets, listedPathnames))

                const distPath = fileURLToPath(dir)
                const htmlFiles = await collectHtmlFiles(distPath)
                const contents = await Promise.all(htmlFiles.map((file) => readFile(file, "utf8")))
                const tokens = collectInlineScriptTokens(htmlFiles, contents)
                const htmlByRel = new Map(
                    htmlFiles.map((file, i) => [relative(distPath, file).replaceAll("\\", "/"), contents[i]]),
                )
                const homeHtml = htmlByRel.get("index.html") ?? ""
                const docsHtml = htmlByRel.get("docs/index.html") ?? ""
                const featureHtmls = [...htmlByRel.entries()]
                    .filter(([rel]) => /^features\/[^/]+\/index\.html$/.test(rel))
                    .toSorted(([a], [b]) => compareStrings(a, b))
                    .map(([, html]) => html)
                let featureLinks = []
                if (featureHtmls.length > 0) {
                    const sets = featureHtmls.slice(1).map((html) => new Set(extractEarlyHintLinks(html)))
                    featureLinks = extractEarlyHintLinks(featureHtmls[0]).filter((link) =>
                        sets.every((set) => set.has(link)),
                    )
                }
                const earlyHints = [
                    { pattern: "/", links: extractEarlyHintLinks(homeHtml) },
                    { pattern: "/docs/*", links: extractEarlyHintLinks(docsHtml) },
                    // Not the overview itself, which has a stylesheet and a script of its own
                    { pattern: "/features/:feature/", links: featureLinks },
                ]
                const headersUrl = new URL("_headers", dir)
                const headers = await readFile(headersUrl, "utf8")
                const renderedHeaders = appendEarlyHintHeaders(
                    appendDocsNoindexHeaders(
                        headers.replace("__INLINE_SCRIPT_HASHES__", tokens.join(" ")),
                        nonDefaultPrefixes,
                    ),
                    earlyHints,
                )
                await writeFile(headersUrl, renderedHeaders)
            },
        },
    }
}
