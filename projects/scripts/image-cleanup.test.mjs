import assert from "node:assert/strict"
import test from "node:test"
import { leftovers } from "./image-cleanup.mjs"

// A registry as the workflow leaves it. Each image is an index over two platforms with an attestation each, and signing it
// adds an index tagged with its digest over one more manifest
function registry() {
    const versions = []
    const contents = new Map()
    let count = 0
    const add = (content = {}, tags = []) => {
        const digest = `sha256:${String(++count).padStart(64, "0")}`
        versions.push({ id: count, digest, tags })
        contents.set(digest, content)
        return digest
    }
    const image = (version, tags, parts = [add(), add(), add(), add()]) => {
        const index = add(
            {
                manifests: parts.map((digest) => ({ digest })),
                ...(version && { annotations: { "org.opencontainers.image.version": version } }),
            },
            tags,
        )
        const signature = add({ subject: { digest: index } })
        add({ manifests: [{ digest: signature }] }, [index.replace(":", "-")])
        return { index, parts, all: [index, ...parts, signature, versions.at(-1).digest] }
    }
    const removed = (current) => leftovers({ versions, contents, current }).map(({ digest }) => digest)
    return { add, image, removed, versions }
}

test("Older nightlies go with their parts and signatures, and the current one stays whole", () => {
    const { add, image, removed } = registry()
    const old = image("nightly-20261226.54", ["sha-1111111"])
    const versioned = image("1000.0.1-nightly.20261228.57", ["1000.0.1-nightly.20261228.57", "sha-3333333"])
    const untagged = image("1000.0.1-nightly.20261229.58", [])
    const cache = add({}, ["buildcache-amd64"])
    const oldCache = add()
    const platformIndex = add({ manifests: [{ digest: old.parts[0] }] })
    const current = image("1000.0.1-nightly.20261230.60", ["nightly", "1000.0.1-nightly.20261230.60", "sha-2222222"])
    const gone = removed(current.index)
    assert.deepEqual(new Set(gone), new Set([...old.all, ...versioned.all, ...untagged.all, oldCache, platformIndex]))
    assert.ok(!gone.includes(cache))
    // An index goes before the images it names, so no tag points at a broken image
    assert.ok(gone.indexOf(old.index) < gone.indexOf(old.parts[0]))
})

test("A Stable keeps the images it took over from a nightly that is removed", () => {
    const { image, removed } = registry()
    const promoted = image("1000.0.0-nightly.20261227.55", ["sha-1111111"])
    const stable = image("1000.0.0", ["1000.0.0", "1000.0", "latest", "sha-3333333"], promoted.parts)
    const current = image("1000.0.1-nightly.20261230.60", ["nightly"])
    const gone = removed(current.index)
    assert.ok(gone.includes(promoted.index))
    for (const digest of [...stable.all, ...current.all]) assert.ok(!gone.includes(digest), digest)
})

test("Whatever is not clearly an older nightly stays, even when the listed tags are out of date", () => {
    const { image, removed, versions } = registry()
    const kept = [
        image("1000.0.0", []),
        image(undefined, ["sha-4444444"]),
        image("nightly-20261226.54", ["pinned"]),
        image("1000.0.0", ["1000.0.1-nightly.20261228.57"]),
    ]
    const old = image("1000.0.1-nightly.20261229.58", ["nightly"])
    const current = image("1000.0.1-nightly.20261230.60", [])
    const gone = removed(current.index)
    for (const { all } of [...kept, current]) for (const digest of all) assert.ok(!gone.includes(digest), digest)
    assert.ok(gone.includes(old.index))
    versions.splice(0)
    assert.throws(() => removed(current.index), /nothing is removed/)
})
