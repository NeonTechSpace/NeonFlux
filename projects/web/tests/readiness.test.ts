import { test } from "node:test"
import assert from "node:assert/strict"
import { readinessProbe } from "../src/server/readiness.ts"

test("Readiness checks configuration and recovers after a failed backend read without disclosing details", async () => {
    let now = 0,
        calls = 0
    const env = {
        CONVEX_URL: "https://synthetic.convex.cloud",
        WEB_SESSION_SECRET: "s".repeat(36),
        FLUXER_CLIENT_SECRET: "synthetic",
    }
    const probe = readinessProbe(
        async () => {
            if (++calls === 2) throw new Error("private diagnostic")
            return true
        },
        () => now,
    )
    assert.equal((await probe({})).status, 503)
    assert.equal((await probe(env)).status, 200)
    assert.equal((await probe(env)).status, 200)
    assert.equal(calls, 1)
    now = 16000
    const down = await probe(env)
    assert.equal(down.status, 503)
    assert.deepEqual(await down.json(), { ready: false })
    now += 4000
    assert.equal((await probe(env)).status, 200)
})
