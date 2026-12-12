import { createHash } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

// Hash the search result, structured data and main content. Rebuilt bundles, deployment
// comments and navigation shared across pages should not notify the whole site.
export function pageDigest(html) {
    const main = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html)?.[1]
    if (!main) throw new Error("Missing main content for IndexNow")
    const head = html.split("</head>", 1)[0]
    const metadata = head.match(
        /<title>[\s\S]*?<\/title>|<meta name="description"[^>]*>|<script type="application\/ld\+json"[^>]*>[\s\S]*?<\/script>/gi,
    )
    const content = main
        .replace(/<!--[\s\S]*?-->|<(script|style|nav|footer)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
        .replace(/<[^>]+>/g, (tag) => tag.match(/\b(?:href|alt)="[^"]*"/gi)?.join(" ") ?? " ")
        .replace(/\s+/g, " ")
        .trim()
    return createHash("sha256")
        .update(JSON.stringify([metadata, content]))
        .digest("hex")
}

export async function changedPages(urls, origin, distDir, stateDir) {
    const previous = JSON.parse(await readFile(join(stateDir, "previous.json"), "utf8"))
    const current = {}
    for (const url of urls) {
        const { pathname } = new URL(url)
        const html = await readFile(join(distDir, pathname, "index.html"), "utf8")
        current[url] = pageDigest(html)
    }
    const changed = Object.keys(current).filter((url) => current[url] !== previous[url])
    for (const url of Object.keys(previous)) {
        const parsed = new URL(url)
        if (parsed.origin !== origin || parsed.username || parsed.password || parsed.search || parsed.hash)
            throw new Error("Unexpected URL in previous IndexNow snapshot")
        if (!Object.hasOwn(current, url)) changed.push(url)
    }
    if (changed.length > 10_000) throw new Error("Too many IndexNow changes for one request")
    // Only the workflow's successful notification step promotes this candidate to a baseline.
    await writeFile(join(stateDir, "indexnow.json"), JSON.stringify(current))
    return changed
}
