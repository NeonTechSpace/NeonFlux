import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { nightlyDay, parseStable } from "./image-release.mjs"

const packages = ["bot", "dashboard"]
export function releaseManifest(revision, version, digests) {
    if (!/^[a-f0-9]{40}$/.test(revision) || !(parseStable(version) || nightlyDay(version)))
        throw new Error("Missing or invalid release revision or version")
    const images = {}
    for (const name of packages) {
        const digest = digests[name]
        if (!/^sha256:[a-f0-9]{64}$/.test(digest)) throw new Error(`Invalid digest for ${name}`)
        images[name] = `ghcr.io/neontechspace/neonflux-${name}@${digest}`
    }
    return { version, revision, images }
}

export function checkRelease(manifest, revision, inspect) {
    if (revision !== manifest.revision) throw new Error("Backend checkout does not match the release")
    const expected = releaseManifest(
        revision,
        manifest.version,
        Object.fromEntries(packages.map((name) => [name, manifest.images?.[name]?.split("@")[1]])),
    )
    for (const name of packages) {
        const ref = manifest.images[name]
        if (ref !== expected.images[name]) throw new Error(`Unexpected ${name} image`)
        const index = inspect(ref)
        for (const arch of ["amd64", "arm64"]) {
            if (!index.manifests?.some(({ platform }) => platform?.os === "linux" && platform.architecture === arch))
                throw new Error(`Missing ${arch} image for ${name}`)
        }
    }
    return expected
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const [mode, path] = process.argv.slice(2)
    const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim()
    if (mode === "create") {
        const { OCI_VERSION, BOT_DIGEST, DASHBOARD_DIGEST } = process.env
        const data = releaseManifest(revision, OCI_VERSION, { bot: BOT_DIGEST, dashboard: DASHBOARD_DIGEST })
        writeFileSync(path, JSON.stringify(data, null, 2) + "\n")
    } else if (mode === "check") {
        const data = checkRelease(JSON.parse(readFileSync(path, "utf8")), revision, (ref) =>
            JSON.parse(
                execFileSync("docker", ["buildx", "imagetools", "inspect", "--raw", ref], {
                    encoding: "utf8",
                    timeout: 30000,
                }),
            ),
        )
        console.log(JSON.stringify(data, null, 2))
    } else throw new Error("Expected create or check and a release manifest path")
}
