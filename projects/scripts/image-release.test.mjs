import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import {
    assertFromNightly,
    nextCore,
    nightlyDay,
    nightlyVersion,
    passedCi,
    readNightlies,
    scheduledNightly,
    shippedPaths,
    stableVersions,
    tagsOf,
} from "./image-release.mjs"

const now = new Date("2026-12-30T12:20:00Z")
const sha = "a".repeat(40)
const nightly = (version = "1000.0.1-nightly.20261230.60", revision = sha) => ({
    digest: `sha256:${"d".repeat(64)}`,
    version,
    revision,
})
const both = (bot = nightly(), dashboard = bot) => ({ "neonflux-bot": bot, "neonflux-dashboard": dashboard })
const first = stableVersions(["v1000.0.0"])
const unchanged = () => []

test("Nightlies carry the next possible Stable version, the UTC day and the run number", () => {
    assert.deepEqual(stableVersions(["v1000.2.0", "v1000.10.0", "nightly", "v1.0.0", "1000.3.0", "v1000.0.0-rc.1"]), [
        [1000, 2, 0],
        [1000, 10, 0],
    ])
    assert.deepEqual(nextCore([]), [1000, 0, 0])
    assert.equal(nightlyVersion([], new Date("2026-12-26T23:59:59Z"), "55"), "1000.0.0-nightly.20261226.55")
    assert.equal(nightlyVersion(first, now, "60"), "1000.0.1-nightly.20261230.60")
    assert.throws(() => nightlyVersion(first, now, ""))
    assert.equal(nightlyDay("1000.0.1-nightly.20261230.60"), Date.UTC(2026, 11, 30))
    // The form of images from before the first Stable
    assert.equal(nightlyDay("nightly-20261226.54"), Date.UTC(2026, 11, 26))
    for (const version of ["1000.0.0", "", undefined]) assert.equal(nightlyDay(version), undefined)
})

test("A scheduled run builds nothing before the first Stable, whatever changed", () => {
    const state = { nightlies: both(undefined), changedSince: () => ["projects/bot/src/bot.ts"], now }
    assert.equal(scheduledNightly({ ...state, stables: [] }).build, false)
    assert.equal(scheduledNightly({ ...state, stables: first }).build, true)
})

test("A scheduled run builds for a shipped change, a missing nightly or one that is a week old, and otherwise not", () => {
    const decide = (state) =>
        scheduledNightly({ stables: first, nightlies: both(), changedSince: unchanged, now, ...state })
    assert.equal(decide({}).build, false)
    assert.match(decide({ changedSince: () => ["projects/web/src/a.ts"] }).reason, /projects\/web\/src\/a\.ts/)
    // Only the dashboard is behind, as after a run that failed halfway
    const behind = both(nightly(), nightly(undefined, "b".repeat(40)))
    assert.equal(decide({ nightlies: behind, changedSince: (at) => (at === sha ? [] : ["x"]) }).build, true)
    assert.equal(decide({ changedSince: () => undefined }).build, true)
    assert.equal(decide({ nightlies: { "neonflux-bot": nightly() } }).build, true)
    assert.equal(decide({ nightlies: both(nightly("1000.0.1-nightly.20261224.50")) }).build, false)
    assert.equal(decide({ nightlies: both(nightly("1000.0.1-nightly.20261223.50")) }).build, true)
})

test("A Stable is made only from code that the newest nightly of both images shipped", () => {
    const release = (state) =>
        assertFromNightly({ version: "1000.0.0", stables: first, nightlies: both(), changedSince: unchanged, ...state })
    release({})
    // The release's own tag exists by now and is not an earlier release
    release({ version: "1001.0.0", stables: stableVersions(["v1000.0.0", "v1001.0.0"]) })
    release({ nightlies: both(nightly("nightly-20261226.54")) })
    assert.throws(() => release({ changedSince: () => ["projects/bot/src/bot.ts"] }), /bot\.ts.*Run Container images/)
    const old = "b".repeat(40)
    assert.throws(
        () =>
            release({
                nightlies: both(nightly(), nightly(undefined, old)),
                changedSince: (at) => (at === old ? ["x"] : []),
            }),
        /neonflux-dashboard/,
    )
    assert.throws(() => release({ changedSince: () => undefined }), /main does not have/)
    assert.throws(
        () => release({ nightlies: { "neonflux-bot": nightly() } }),
        /neonflux-dashboard has no published nightly/,
    )
    assert.throws(() => release({ nightlies: both(nightly("1000.0.0")) }), /no published nightly/)
    for (const version of ["1.0.0", "v1000.0.0", "1000.0.0-rc.1", ""])
        assert.throws(() => release({ version }), /needs a version/)
    assert.throws(() => release({ version: "1000.0.1", stables: stableVersions(["v1000.1.0"]) }), /at least 1000\.1\.1/)
})

test("What a release ships follows the Dockerfiles and includes the database functions, but no docs", () => {
    const paths = shippedPaths()
    for (const path of ["bot/src", "contracts/src", "web/src", "pnpm-lock.yaml", "backend/convex", "bot/Dockerfile"])
        assert.ok(paths.includes(`projects/${path}`), path)
    for (const path of paths) assert.ok(existsSync(join(import.meta.dirname, "..", "..", path)), path)
    // The docs snapshot of a Stable is committed after its nightly
    assert.deepEqual(
        paths.filter((path) => path.startsWith("projects/site")),
        ["projects/site/package.json"],
    )
    const added = shippedPaths(() => "FROM node\nCOPY a.json b.json ./\nCOPY --from=builder /out ./\n")
    assert.ok(added.includes("projects/b.json") && !added.some((path) => path.includes("out")))
})

test("A nightly never moves a tag of a Stable, and a Stable leaves the nightly tag alone", () => {
    const names = (options) => tagsOf("neonflux-bot", { sha, ...options }).map((tag) => tag.split(":")[1])
    assert.deepEqual(names({ version: "1000.0.1-nightly.20261230.60" }), [
        "nightly",
        "1000.0.1-nightly.20261230.60",
        "sha-aaaaaaa",
    ])
    assert.deepEqual(names({ version: "1000.0.1-nightly.20261230.60", released: true }), [
        "nightly",
        "1000.0.1-nightly.20261230.60",
    ])
    assert.deepEqual(names({ version: "1000.2.3" }), ["1000.2.3", "1000.2", "latest", "sha-aaaaaaa"])
})

test("The newest nightlies are read from the registry, and a missing one stays missing", async () => {
    const annotations = { "org.opencontainers.image.version": "v", "org.opencontainers.image.revision": sha }
    const manifest = async (name) =>
        name === "neonflux-bot" ? { digest: "sha256:1", content: { annotations } } : undefined
    assert.deepEqual(await readNightlies({ manifest }), {
        "neonflux-bot": { digest: "sha256:1", version: "v", revision: sha },
        "neonflux-dashboard": undefined,
    })
})

test("Publishing waits for a running CI run and stops when none passed", async () => {
    const run = (status, conclusion) => ({ head_sha: sha, status, conclusion, html_url: "https://ci" })
    const ask = (...answers) =>
        passedCi({
            repository: "o/r",
            sha,
            tries: 3,
            wait: async () => {},
            request: async () => Response.json({ workflow_runs: answers.length > 1 ? answers.shift() : answers[0] }),
        })
    assert.equal(await ask([run("in_progress", null)], [run("completed", "success")]), "https://ci")
    await assert.rejects(ask([run("completed", "failure")]), /did not pass/)
    await assert.rejects(ask([]), /did not pass/)
    await assert.rejects(ask([run("queued", null)]), /still running/)
})
