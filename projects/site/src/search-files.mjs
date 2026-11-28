import { createHash } from "node:crypto"
import { readdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

async function collectHtmlFiles(root) {
    const out = []
    for (const entry of await readdir(root, { withFileTypes: true })) {
        const full = join(root, entry.name)
        if (entry.isDirectory()) out.push(...(await collectHtmlFiles(full)))
        else if (entry.name.endsWith(".html")) out.push(full)
    }
    return out
}

// Hash every executable inline script (skipping external scripts and JSON-LD data blocks) so Cloudflare Pages can serve
// a strict script-src CSP without 'unsafe-inline'
function collectInlineScriptTokens(htmlFiles, contents) {
    const hashes = new Set()
    let hasSpeculationRules = false
    const pattern = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi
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

// Writes sitemap.xml, robots.txt and hashed CSP _headers after every build. The sitemap lists the pages that were built
// and allowed in search, so no page is ever listed by hand, and redirects, the 404 page and docs versions other than
// the main one stay out
export default function searchFiles() {
    let site = ""
    return {
        name: "neonflux-search-files",
        hooks: {
            "astro:config:done": ({ config }) => {
                site = config.site
            },
            "astro:build:done": async ({ dir, pages }) => {
                const listed = []
                for (const { pathname } of pages) {
                    const file = new URL(`${pathname.replace(/^\//, "")}index.html`, dir)
                    const html = await readFile(file, "utf8").catch(() => "")
                    if (html && !/<meta name="robots" content="noindex"/.test(html))
                        listed.push(new URL(pathname, site).href)
                }
                const entries = listed.toSorted().map((address) => `    <url><loc>${address}</loc></url>`)
                await writeFile(
                    new URL("sitemap.xml", dir),
                    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join("\n")}\n</urlset>\n`,
                )
                await writeFile(
                    new URL("robots.txt", dir),
                    `User-agent: *\nDisallow: /pagefind/\n\nSitemap: ${new URL("sitemap.xml", site).href}\n`,
                )
                const distPath = fileURLToPath(dir)
                const htmlFiles = await collectHtmlFiles(distPath)
                const contents = await Promise.all(htmlFiles.map((file) => readFile(file, "utf8")))
                const tokens = collectInlineScriptTokens(htmlFiles, contents)
                const headersUrl = new URL("_headers", dir)
                const headers = await readFile(headersUrl, "utf8")
                await writeFile(headersUrl, headers.replace("__INLINE_SCRIPT_HASHES__", tokens.join(" ")))
            },
        },
    }
}
