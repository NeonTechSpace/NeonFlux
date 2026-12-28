// Plans what a run of the Container images workflow publishes: a nightly of main, a Stable made from the newest nightly or
// nothing. docs/RELEASING.md describes the rules.
// Usage, from projects/: node scripts/image-release.mjs check 1000.0.0
// tells whether the checked out commit can become that Stable now, before its tag exists. The workflow runs it with `plan`
import { execFileSync } from "node:child_process"
import { appendFileSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { createRegistry, imageOf, packages } from "./registry.mjs"

const workspace = join(dirname(fileURLToPath(import.meta.url)), "..")
const dayMs = 86_400_000
/** A nightly this old is built again without a code change, because only a build brings new system packages */
export const rebuildAfterDays = 7

/** The three numbers of a Stable version such as "1000.0.0", or undefined for anything else */
export function parseStable(version) {
    const match = /^([1-9]\d{3,})\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(version)
    return match ? match.slice(1).map(Number) : undefined
}

const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

/** The versions of all Stable release tags, oldest first */
export const stableVersions = (tags) =>
    tags
        .filter((tag) => tag.startsWith("v"))
        .map((tag) => parseStable(tag.slice(1)))
        .filter((parts) => parts !== undefined)
        .toSorted(compare)

/** The lowest version the next Stable can have, which its nightlies carry: 1000.0.0 first, then the next patch */
export function nextCore(stables) {
    const newest = stables.at(-1)
    return newest === undefined ? [1000, 0, 0] : [newest[0], newest[1], newest[2] + 1]
}

/** CORE-nightly.YYYYMMDD.N with the UTC date and the run number, so nightlies sort by day and never repeat */
export function nightlyVersion(stables, now, run) {
    if (!/^[1-9]\d*$/.test(run)) throw new Error(`Expected a workflow run number, got ${run}`)
    return `${nextCore(stables).join(".")}-nightly.${now.toISOString().slice(0, 10).replaceAll("-", "")}.${run}`
}

/** The build day of a nightly version, or undefined for any other version. Images from before 1000.0.0 lack the core */
export function nightlyDay(version) {
    const match = /^(?:\d+\.\d+\.\d+-nightly\.|nightly-)(\d{4})(\d{2})(\d{2})\.\d+$/.exec(version ?? "")
    return match ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : undefined
}

/**
 * The repository paths a release ships: every file the Dockerfiles copy, and what operators take from the commit
 * their image names: the database functions and the Compose files
 */
export function shippedPaths(read = (file) => readFileSync(join(workspace, file), "utf8")) {
    const paths = new Set([
        ".dockerignore",
        "backend/convex",
        "docker-compose.example.yml",
        "docker-compose.self-hosted.example.yml",
    ])
    for (const file of ["bot/Dockerfile", "web/Dockerfile"]) {
        paths.add(file)
        for (const [, copied] of read(file).matchAll(/^COPY (?!--from=)(.+)$/gm))
            for (const source of copied.trim().split(/\s+/).slice(0, -1)) paths.add(source)
    }
    return [...paths].map((path) => `projects/${path}`).toSorted()
}

const listed = (files) => files.slice(0, 5).join(", ") + (files.length > 5 ? ` and ${files.length - 5} more` : "")

/**
 * Whether a scheduled run builds a nightly, and why. Nothing happens before the first Stable release tag exists.
 * `changedSince` lists the shipped files that differ from a commit, or returns undefined for a commit main does not have
 */
export function scheduledNightly({ stables, nightlies, changedSince, now }) {
    if (stables.length === 0)
        return {
            build: false,
            reason: "No Stable release exists yet. Nightlies start by themselves after the first one",
        }
    for (const name of packages) {
        const nightly = nightlies[name]
        const day = nightlyDay(nightly?.version)
        if (day === undefined) return { build: true, reason: `${name} has no nightly yet` }
        const files = changedSince(nightly.revision)
        if (files === undefined)
            return { build: true, reason: `The last nightly of ${name} comes from a commit that main does not have` }
        if (files.length > 0) return { build: true, reason: `Changed since the last nightly: ${listed(files)}` }
        if (now.getTime() - day >= rebuildAfterDays * dayMs)
            return {
                build: true,
                reason: `The last nightly is ${rebuildAfterDays} days old, so its system packages are updated`,
            }
    }
    return { build: false, reason: "Nothing that a release ships changed since the last nightly" }
}

const runNightly = "Run Container images with channel nightly and target all, test that nightly, then release again"

/** Fails unless the commit ships exactly what the newest nightly of both images was built from */
export function assertFromNightly({ version, stables, nightlies, changedSince }) {
    const parts = parseStable(version)
    if (parts === undefined) throw new Error("A Stable needs a version such as 1000.0.0, without a leading v")
    const lowest = nextCore(stables.filter((other) => compare(other, parts) !== 0))
    if (compare(parts, lowest) < 0)
        throw new Error(
            `Stable ${version} is too low. A Stable is made from the newest nightly, so it needs at least ${lowest.join(".")}`,
        )
    for (const name of packages) {
        const nightly = nightlies[name]
        if (nightlyDay(nightly?.version) === undefined)
            throw new Error(`${name} has no published nightly, and a Stable is only made from one. ${runNightly}`)
        const files = changedSince(nightly.revision)
        if (files === undefined)
            throw new Error(
                `The newest nightly of ${name} comes from commit ${nightly.revision}, which main does not have. ${runNightly}`,
            )
        if (files.length > 0)
            throw new Error(
                `Stable ${version} would ship something other than ${nightly.version}, the newest nightly of ${name}. Different files: ${listed(files)}. ${runNightly}`,
            )
    }
}

/** The tags an image gets. A nightly leaves the commit tag alone when a Stable of the same commit already has it */
export function tagsOf(name, { version, sha, released = false }) {
    const parts = parseStable(version)
    const tags = parts
        ? [version, `${parts[0]}.${parts[1]}`, "latest", `sha-${sha.slice(0, 7)}`]
        : ["nightly", version, ...(released ? [] : [`sha-${sha.slice(0, 7)}`])]
    return tags.map((tag) => `${imageOf(name)}:${tag}`)
}

/** What the newest nightly of each image says about itself */
export async function readNightlies(registry) {
    const found = await Promise.all(
        packages.map(async (name) => {
            const manifest = await registry.manifest(name, "nightly")
            const notes = manifest?.content.annotations ?? {}
            return [
                name,
                manifest && {
                    digest: manifest.digest,
                    version: notes["org.opencontainers.image.version"],
                    revision: notes["org.opencontainers.image.revision"],
                },
            ]
        }),
    )
    return Object.fromEntries(found)
}

/** Waits for the CI run of a commit and returns its address once it passed. A missing or failed run throws */
export async function passedCi({ repository, sha, token, request = fetch, wait = sleep, tries = 40 }) {
    for (let attempt = 1; ; attempt++) {
        const response = await request(
            `https://api.github.com/repos/${repository}/actions/workflows/ci.yml/runs?head_sha=${sha}&per_page=100`,
            {
                headers: { Accept: "application/vnd.github+json", ...(token && { Authorization: `Bearer ${token}` }) },
                signal: AbortSignal.timeout(20_000),
            },
        )
        if (!response.ok) throw new Error(`GitHub did not list the CI runs of ${sha}: HTTP ${response.status}`)
        const runs = (await response.json()).workflow_runs.filter((run) => run.head_sha === sha)
        const passed = runs.find((run) => run.status === "completed" && run.conclusion === "success")
        if (passed) return passed.html_url
        if (runs.every((run) => run.status === "completed"))
            throw new Error(`CI did not pass for commit ${sha}, so nothing is published. Fix main first`)
        if (attempt >= tries)
            throw new Error(`CI is still running for commit ${sha}. Start the release again when it passed`)
        await wait(30_000)
    }
}

const git = (...args) =>
    execFileSync("git", args, { cwd: workspace, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })

function changedBetween(sha) {
    const paths = shippedPaths()
    return (revision) => {
        if (!/^[0-9a-f]{40}$/.test(revision ?? "")) return undefined
        try {
            git("merge-base", "--is-ancestor", revision, sha)
        } catch {
            return undefined
        }
        return git("diff", "--name-only", "-z", revision, sha, "--", ...paths.map((path) => `:(top)${path}`))
            .split("\0")
            .filter(Boolean)
    }
}

async function assertDocs(version) {
    const { versions } = await import("../site/src/docs/versions.js")
    if (!versions.some((entry) => entry.folder === version && entry.channel === "stable"))
        throw new Error(
            `projects/site/src/docs/versions.js has no { folder: "${version}", channel: "stable" }. Add the docs snapshot first`,
        )
}

async function plan(env) {
    const { CHANNEL: channel, TARGET: target, GITHUB_SHA: sha, GITHUB_REPOSITORY: repository, GH_TOKEN: token } = env
    const version = (env.VERSION ?? "").trim()
    if (env.GITHUB_REF !== "refs/heads/main")
        throw new Error(`Images are published only from main, not ${env.GITHUB_REF}`)
    if (!["all", "bot", "dashboard"].includes(target)) throw new Error(`Unknown target ${target}`)
    if (channel === "nightly" && version) throw new Error("A nightly takes no version. Remove it or choose stable")
    const registry = createRegistry({ actor: env.GITHUB_ACTOR, token })
    const tags = git("tag", "--list", "v*").split(/\s+/).filter(Boolean)
    const stables = stableVersions(tags)
    const chosen = packages.filter((name) => target === "all" || name === `neonflux-${target}`)
    const state = {
        stables,
        nightlies: await readNightlies(registry),
        changedSince: changedBetween(sha),
        now: new Date(),
    }
    const output = {}
    let reason = "Started by hand"
    let build = true
    if (channel === "stable") {
        const tag = `v${version}`
        if (!tags.includes(tag))
            throw new Error(`Stable ${version} needs the Git tag ${tag}. Create it on this commit first`)
        const tagged = git("rev-parse", "--verify", `refs/tags/${tag}^{commit}`).trim()
        if (tagged !== sha) throw new Error(`Git tag ${tag} is on ${tagged}, but this run releases ${sha}`)
        assertFromNightly({ version, ...state })
        await assertDocs(version)
        for (const name of chosen)
            if (await registry.manifest(name, version))
                throw new Error(`${imageOf(name)}:${version} exists already, and a Stable is never replaced`)
        build = false
        const tested = new Set(chosen.map((name) => state.nightlies[name].version))
        reason = `The tested images of ${[...tested].join(" and ")}, without a new build`
        output.version = version
        for (const name of chosen) output[`${name.slice(9)}_nightly`] = state.nightlies[name].digest
    } else if (channel === "nightly") {
        if (env.SCHEDULED === "true") ({ build, reason } = scheduledNightly(state))
        output.version = nightlyVersion(stables, state.now, env.GITHUB_RUN_NUMBER)
    } else throw new Error(`Unknown channel ${channel}`)
    const publish = build || channel === "stable"
    const ci = publish ? await passedCi({ repository, sha, token }) : undefined
    const released = git("tag", "--points-at", sha)
        .split(/\s+/)
        .some((tag) => parseStable(tag.slice(1)))
    const lines = [
        `oci_version=${output.version}`,
        `build_bot=${build && chosen.includes("neonflux-bot")}`,
        `build_dashboard=${build && chosen.includes("neonflux-dashboard")}`,
        `publish_bot=${publish && chosen.includes("neonflux-bot")}`,
        `publish_dashboard=${publish && chosen.includes("neonflux-dashboard")}`,
        `bot_nightly=${output.bot_nightly ?? ""}`,
        `dashboard_nightly=${output.dashboard_nightly ?? ""}`,
        // Old nightlies are cleaned up only once nightlies run by themselves
        `clean_up=${publish && channel === "nightly" && stables.length > 0}`,
    ]
    for (const name of packages)
        lines.push(
            `${name.slice(9)}_tags<<END_TAGS`,
            ...tagsOf(name, { version: output.version, sha, released }),
            "END_TAGS",
        )
    appendFileSync(env.GITHUB_OUTPUT, `${lines.join("\n")}\n`)
    const rows = [
        ["Channel", channel],
        ["Publishes", publish ? chosen.join(", ") : "Nothing"],
        ["Reason", reason],
        ["Version", publish ? output.version : undefined],
        ["Commit", sha],
        ["CI run", ci],
    ]
    const summary = [
        "## Container image plan",
        "",
        "| Field | Value |",
        "| --- | --- |",
        ...rows.filter(([, value]) => value).map(([field, value]) => `| ${field} | ${value} |`),
        "",
    ].join("\n")
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary)
    console.log(summary)
}

async function check(version) {
    const sha = git("rev-parse", "HEAD").trim()
    const registry = createRegistry()
    const nightlies = await readNightlies(registry)
    assertFromNightly({
        version,
        stables: stableVersions(git("tag", "--list", "v*").split(/\s+/)),
        nightlies,
        changedSince: changedBetween(sha),
    })
    await assertDocs(version)
    for (const name of packages)
        if (await registry.manifest(name, version)) throw new Error(`${imageOf(name)}:${version} exists already`)
    console.log(`Commit ${sha} can become Stable ${version}. It ships what ${nightlies[packages[0]].version} shipped`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const [mode, version] = process.argv.slice(2)
    try {
        if (mode === "plan") await plan(process.env)
        else if (mode === "check" && version) await check(version)
        else throw new Error("Usage: node scripts/image-release.mjs check VERSION")
    } catch (error) {
        console.error(error.message)
        process.exit(1)
    }
}
