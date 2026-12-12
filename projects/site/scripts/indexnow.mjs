import { changedPages } from "./indexnow-state.mjs"
import { execFileSync } from "node:child_process"
import { appendFile, readFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { docsTargets } from "../src/docs/versions.js"
import { siteUrl } from "../src/seo.js"

export const indexNowEndpoint = "https://api.indexnow.org/indexnow"
export const indexNowKey = "550cfdbc3630a3c0cee3732ddb52cd67"

const defaultDistDir = fileURLToPath(new URL("../dist", import.meta.url))
const repoRoot = fileURLToPath(new URL("../../..", import.meta.url))
const validKeyPattern = /^[a-f0-9]{32}$/
const maxUrlsPerRequest = 10_000

const homeAndFeatureFiles = new Set([
    "projects/site/src/features.js",
    "projects/site/src/layouts/Home.astro",
    "projects/site/src/scripts/home.js",
    "projects/site/src/styles/home.css",
    "projects/site/src/styles/home-critical.css",
])
const homeOnlyFiles = new Set(["projects/site/src/pages/index.astro", "projects/site/src/scripts/fluxerly-mascot.js"])
const docsSharedFiles = new Set([
    "projects/site/src/layouts/Docs.astro",
    "projects/site/src/styles/docs.css",
    "projects/site/src/scripts/docs.js",
])
const siteWideFiles = new Set([
    "projects/site/src/seo.js",
    "projects/site/src/dashboard-url.js",
    "projects/site/astro.config.mjs",
    "projects/site/public/og-image.png",
])

export function parseSitemapUrls(xml, origin = siteUrl) {
    const expectedOrigin = new URL(origin).origin
    const urls = []
    const seen = new Set()
    for (const match of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
        const raw = match[1]?.trim()
        if (!raw) continue
        let parsed
        try {
            parsed = new URL(raw)
        } catch {
            continue
        }
        if (parsed.origin !== expectedOrigin) continue
        if (seen.has(parsed.href)) continue
        seen.add(parsed.href)
        urls.push(parsed.href)
    }
    if (!urls.length) throw new Error("No site URLs were found in dist/sitemap.xml")
    if (urls.length > maxUrlsPerRequest)
        throw new Error(`Sitemap URL count ${urls.length} exceeds the IndexNow limit of ${maxUrlsPerRequest}`)
    return urls
}

export function parseUrlList(entries, origin = siteUrl) {
    const expectedOrigin = new URL(origin).origin
    const rawList = Array.isArray(entries) ? entries : String(entries ?? "").split(",")
    const urls = []
    const seen = new Set()
    for (const entry of rawList) {
        const raw = String(entry ?? "").trim()
        if (!raw) continue
        let parsed
        try {
            parsed = raw.startsWith("/") ? new URL(raw, expectedOrigin) : new URL(raw)
        } catch {
            throw new Error(`Invalid IndexNow URL "${raw}"`)
        }
        if (parsed.origin !== expectedOrigin)
            throw new Error(`IndexNow URL "${parsed.href}" does not belong to ${expectedOrigin}`)
        if (seen.has(parsed.href)) continue
        seen.add(parsed.href)
        urls.push(parsed.href)
    }
    if (!urls.length) throw new Error("No valid URLs were provided for IndexNow")
    if (urls.length > maxUrlsPerRequest)
        throw new Error(`URL count ${urls.length} exceeds the IndexNow limit of ${maxUrlsPerRequest}`)
    return urls
}

export function parseIndexNowArgs(argv = []) {
    let dryRun = false
    let urls
    let changedSince
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (arg === "--dry-run") {
            dryRun = true
        } else if (arg === "--urls" || arg.startsWith("--urls=")) {
            const value = arg === "--urls" ? argv[++i] : arg.slice("--urls=".length)
            if (!value || value.startsWith("--")) throw new Error("Missing comma-separated value after --urls")
            urls = value
                .split(",")
                .map((item) => item.trim())
                .filter(Boolean)
            if (!urls.length) throw new Error("Expected at least one URL after --urls")
        } else if (arg === "--changed-since" || arg.startsWith("--changed-since=")) {
            const value = arg === "--changed-since" ? argv[++i] : arg.slice("--changed-since=".length)
            if (!value || value.startsWith("-")) throw new Error("Missing valid git ref after --changed-since")
            changedSince = value.trim()
        } else {
            throw new Error(`Unknown IndexNow argument "${arg}". Expected: --dry-run, --urls or --changed-since`)
        }
    }
    if (urls && changedSince) throw new Error("Use either --urls or --changed-since, not both")
    return { dryRun, urls, changedSince }
}

export function readGitChangedFiles(ref) {
    const cleanRef = String(ref ?? "").trim()
    if (!cleanRef || cleanRef.startsWith("-")) throw new Error(`Invalid git ref "${cleanRef}" for --changed-since`)
    const output = execFileSync("git", ["diff", "--name-only", cleanRef, "--", "projects/site"], {
        cwd: repoRoot,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
    })
    return output
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
}

export function changedUrlsFromFiles(
    changedFiles,
    sitemapUrls,
    origin = siteUrl,
    defaultDocsFolder = docsTargets().find((target) => target.isDefault)?.folder ?? "nightly",
) {
    const expectedOrigin = new URL(origin).origin
    const docsPrefix = `projects/site/content/docs/${defaultDocsFolder}/`
    const docsMetaPath = `${docsPrefix}meta.json`
    const affected = new Set()
    let allSite = false
    let allDocs = false
    let allFeatures = false

    for (const rawFile of changedFiles) {
        const file = String(rawFile ?? "").replaceAll("\\", "/")
        if (!file) continue
        if (
            siteWideFiles.has(file) ||
            file.startsWith("projects/site/src/components/") ||
            file.startsWith("projects/site/public/fonts/")
        ) {
            allSite = true
            break
        }
        if (homeAndFeatureFiles.has(file) || file.startsWith("projects/site/public/art/")) {
            affected.add(new URL("/", expectedOrigin).href)
            allFeatures = true
            continue
        }
        if (homeOnlyFiles.has(file)) {
            affected.add(new URL("/", expectedOrigin).href)
            continue
        }
        if (file.startsWith("projects/site/src/pages/features/")) {
            allFeatures = true
            continue
        }
        if (
            file === docsMetaPath ||
            docsSharedFiles.has(file) ||
            file.startsWith("projects/site/src/docs/") ||
            file.startsWith("projects/site/src/pages/docs/")
        ) {
            allDocs = true
            continue
        }
        if (file.startsWith(docsPrefix) && file.endsWith(".md")) {
            const rel = file.slice(docsPrefix.length)
            const path = rel === "index.md" ? "/docs/" : `/docs/${rel.slice(0, -".md".length)}/`
            affected.add(new URL(path, expectedOrigin).href)
        }
    }

    if (allSite) return [...sitemapUrls]
    return sitemapUrls.filter((url) => {
        if (affected.has(url)) return true
        const pathname = new URL(url).pathname
        if (allDocs && (pathname === "/docs/" || pathname.startsWith("/docs/"))) return true
        if (allFeatures && pathname.startsWith("/features/")) return true
        return false
    })
}

export async function readIndexNowKey(keyFilePath, expectedKey = indexNowKey, io = {}) {
    const read = io.readFile ?? readFile
    const content = (await read(keyFilePath, "utf8")).trim()
    if (!validKeyPattern.test(content) || content !== expectedKey)
        throw new Error("The built IndexNow key file does not match the configured key")
    return content
}

export function buildIndexNowPayload(origin, key, urls) {
    const parsedOrigin = new URL(origin)
    return {
        host: parsedOrigin.host,
        key,
        keyLocation: new URL(`/${key}.txt`, parsedOrigin.origin).href,
        urlList: urls,
    }
}

export async function submitIndexNow(options = {}, io = {}) {
    if (options.urls && options.changedSince) throw new Error("Use either urls or changedSince, not both")
    const origin = options.origin ?? siteUrl
    const key = options.key ?? indexNowKey
    const endpoint = options.endpoint ?? indexNowEndpoint
    const distDir = options.distDir ?? defaultDistDir
    const timeoutMs = options.timeoutMs ?? 15_000
    const dryRun = Boolean(options.dryRun)
    const read = io.readFile ?? readFile
    const request = io.fetch ?? fetch
    const readChanged = io.readChangedFiles ?? readGitChangedFiles

    const verifiedKey = await readIndexNowKey(join(distDir, `${key}.txt`), key, { readFile: read })
    let urls
    if (options.urls) {
        urls = parseUrlList(options.urls, origin)
    } else {
        const sitemapXml = await read(join(distDir, "sitemap.xml"), "utf8")
        const sitemapUrls = parseSitemapUrls(sitemapXml, origin)
        if (options.stateDir) {
            urls = await changedPages(sitemapUrls, origin, distDir, options.stateDir)
        } else if (options.changedSince) {
            const changedFiles = await readChanged(options.changedSince)
            urls = changedUrlsFromFiles(changedFiles, sitemapUrls, origin, options.defaultDocsFolder)
        } else {
            urls = sitemapUrls
        }
    }

    const parsedOrigin = new URL(origin)
    const keyLocation = new URL(`/${verifiedKey}.txt`, parsedOrigin.origin).href
    if (!urls.length) {
        return {
            status: 0,
            urlCount: 0,
            host: parsedOrigin.host,
            keyLocation,
            dryRun,
            skipped: true,
        }
    }

    const payload = buildIndexNowPayload(origin, verifiedKey, urls)
    if (dryRun) {
        return {
            status: 0,
            urlCount: urls.length,
            host: payload.host,
            keyLocation: payload.keyLocation,
            dryRun: true,
            skipped: false,
            payload,
        }
    }

    const response = await request(endpoint, {
        method: "POST",
        headers: {
            "content-type": "application/json; charset=utf-8",
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
    })

    if (response.status !== 200 && response.status !== 202) {
        const rawBody = typeof response.text === "function" ? await response.text().catch(() => "") : ""
        const body = rawBody.trim().slice(0, 200)
        const suffix = body ? ` (${body})` : ""
        throw new Error(`IndexNow rejected the notification with HTTP ${response.status}${suffix}`)
    }

    return {
        status: response.status,
        urlCount: urls.length,
        host: payload.host,
        keyLocation: payload.keyLocation,
        dryRun: false,
        skipped: false,
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const args = parseIndexNowArgs(process.argv.slice(2))
        const result = await submitIndexNow({ ...args, stateDir: process.env.INDEXNOW_STATE_DIR })
        if (result.skipped) {
            if (process.env.GITHUB_OUTPUT) {
                await appendFile(process.env.GITHUB_OUTPUT, "status=skipped\nurl_count=0\n")
            }
            console.log("IndexNow skipped: No changed pages")
        } else if (result.dryRun) {
            if (process.env.GITHUB_OUTPUT) {
                await appendFile(process.env.GITHUB_OUTPUT, `status=dry-run\nurl_count=${result.urlCount}\n`)
            }
            console.log(`IndexNow dry run: ${result.urlCount} URLs for ${result.host}`)
            for (const url of result.payload.urlList) console.log(url)
        } else {
            if (process.env.GITHUB_OUTPUT) {
                await appendFile(
                    process.env.GITHUB_OUTPUT,
                    `status=submitted\nurl_count=${result.urlCount}\nhttp_status=${result.status}\n`,
                )
            }
            console.log(`IndexNow accepted ${result.urlCount} URLs for ${result.host} (HTTP ${result.status})`)
        }
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (process.env.GITHUB_OUTPUT) {
            await appendFile(process.env.GITHUB_OUTPUT, "status=failed\n")
        }
        console.error(`IndexNow notification failed: ${message}`)
        process.exitCode = 1
    }
}
