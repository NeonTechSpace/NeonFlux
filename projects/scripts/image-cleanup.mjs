// Removes older nightly images from GitHub's container registry after a new nightly was published, with everything that only
// belonged to them. The current nightly, every Stable, the build caches and their signatures and attestations stay.
// Usage, from projects/: GH_TOKEN=... node scripts/image-cleanup.mjs --dry-run
// lists what would go. The workflow runs it without the flag and names the digests it just published
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { nightlyDay } from "./image-release.mjs"
import { createRegistry, packages } from "./registry.mjs"

const attestationTag = /^sha256-([0-9a-f]{64})$/

/**
 * The versions of one image that nothing kept needs, with older nightlies before their parts. A version is kept when it
 * is `current`, when it has any tag other than a nightly's version and commit, or when a kept version names it or it signs one.
 * `contents` holds the manifest of every version by digest
 */
export function leftovers({ versions, contents, current }) {
    if (!versions.some((version) => version.digest === current))
        throw new Error(`The registry does not list the current nightly ${current} yet, so nothing is removed`)
    const isKept = ({ digest, tags }) => {
        const named = contents.get(digest).annotations?.["org.opencontainers.image.version"]
        const own = tags.filter((tag) => !attestationTag.test(tag))
        const ofNightly = (tag) =>
            tag === "nightly" || /^sha-[0-9a-f]{7,40}$/.test(tag) || nightlyDay(tag) !== undefined
        if (digest === current || !own.every(ofNightly)) return true
        // Only a nightly's own index may go with its tags. An index that names another version, or none, was not made by one
        return named === undefined ? own.length > 0 : nightlyDay(named) === undefined
    }
    const kept = new Set(versions.filter(isKept).map((version) => version.digest))
    // The set grows while it is read: parts of a kept version, then what signs it, then the parts of that
    for (const digest of kept) {
        for (const part of contents.get(digest)?.manifests ?? []) kept.add(part.digest)
        for (const version of versions)
            if (
                contents.get(version.digest).subject?.digest === digest ||
                version.tags.some((tag) => tag === digest.replace(":", "-"))
            )
                kept.add(version.digest)
    }
    const parts = (version) => contents.get(version.digest).manifests?.length ?? 0
    return versions.filter((version) => !kept.has(version.digest)).toSorted((a, b) => parts(b) - parts(a))
}

async function github(path, token, method = "GET") {
    const response = await fetch(`https://api.github.com/orgs/neontechspace/packages/container/${path}`, {
        method,
        headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(20_000),
    })
    if (response.ok) return method === "GET" ? response.json() : undefined
    const { message } = await response.json().catch(() => ({}))
    throw new Error(`HTTP ${response.status} ${message ?? ""}`.trim())
}

async function versionsOf(name, token) {
    const versions = []
    for (let page = 1; ; page++) {
        const found = await github(`${name}/versions?per_page=100&page=${page}`, token)
        for (const { id, name: digest, metadata } of found)
            versions.push({ id, digest, tags: metadata?.container?.tags ?? [] })
        if (found.length < 100) return versions
    }
}

async function clean(name, { token, actor, published, dryRun }) {
    const registry = createRegistry({ token, actor })
    const nightly = await registry.manifest(name, "nightly")
    if (nightly === undefined || (published && nightly.digest !== published))
        throw new Error(`The nightly tag of ${name} is not on the image this run published, so nothing is removed`)
    const versions = await versionsOf(name, token)
    const contents = new Map()
    for (let start = 0; start < versions.length; start += 8)
        await Promise.all(
            versions.slice(start, start + 8).map(async ({ digest }) => {
                const manifest = await registry.manifest(name, digest)
                if (manifest === undefined) throw new Error(`The registry lists ${name}@${digest} but does not have it`)
                contents.set(digest, manifest.content)
            }),
        )
    let failed = 0
    const old = leftovers({ versions, contents, current: nightly.digest })
    for (const { id, digest, tags } of old) {
        const label = `${name}@${digest.slice(0, 19)}${tags.length > 0 ? ` (${tags.join(", ")})` : ""}`
        if (dryRun) {
            console.log(`Would remove ${label}`)
            continue
        }
        try {
            await github(`${name}/versions/${id}`, token, "DELETE")
            console.log(`Removed ${label}`)
        } catch (error) {
            // GitHub never deletes a public version with more than 5,000 downloads, which is no reason to fail every nightly
            const lasting = /downloads/i.test(error.message)
            console.log(`::${lasting ? "warning" : "error"}::Could not remove ${label}: ${error.message}`)
            if (!lasting) failed++
        }
    }
    console.log(`${name}: ${versions.length - old.length} of ${versions.length} versions stay`)
    if (failed > 0)
        throw new Error(
            `${failed} versions of ${name} could not be removed. The repository needs the Admin role in the package settings`,
        )
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const { GH_TOKEN: token, GITHUB_ACTOR: actor, BOT_DIGEST, DASHBOARD_DIGEST } = process.env
    const dryRun = process.argv.includes("--dry-run")
    const published = [BOT_DIGEST, DASHBOARD_DIGEST]
    try {
        if (!token) throw new Error("GH_TOKEN is missing")
        if (!dryRun && published.some((digest) => !/^sha256:[0-9a-f]{64}$/.test(digest ?? "")))
            throw new Error("BOT_DIGEST and DASHBOARD_DIGEST must name the nightly this run published")
        for (const [index, name] of packages.entries())
            await clean(name, { token, actor, published: published[index], dryRun })
    } catch (error) {
        console.error(error.message)
        process.exit(1)
    }
}
