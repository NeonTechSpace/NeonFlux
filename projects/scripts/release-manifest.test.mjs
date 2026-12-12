import assert from "node:assert/strict"
import test from "node:test"
import { checkRelease, releaseManifest } from "./release-manifest.mjs"

test("Only a matching checkout and a complete pair of pinned multi-arch images can pass", () => {
    const sha = "a".repeat(40)
    const bot = "sha256:" + "b".repeat(64)
    const release = releaseManifest(sha, "nightly-20260101.12", { bot, dashboard: "sha256:" + "c".repeat(64) })
    const inspect = () => ({
        manifests: ["amd64", "arm64"].map((architecture) => ({ platform: { os: "linux", architecture } })),
    })
    assert.deepEqual(checkRelease(release, sha, inspect), release)
    assert.throws(() => checkRelease(release, "b".repeat(40), inspect))
    assert.throws(() => releaseManifest(sha, release.version, { bot }))
    assert.throws(() => checkRelease(release, sha, () => ({ manifests: [inspect().manifests[0]] })))
    assert.throws(() =>
        checkRelease({ ...release, images: { ...release.images, bot: release.images.dashboard } }, sha, inspect),
    )
})
