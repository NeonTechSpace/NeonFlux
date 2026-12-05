import assert from "node:assert/strict"
import test from "node:test"
import { checkLanes, hostBudget, laneEnv, lintThreads, testWorkers, tscThreads } from "./workers.mjs"

test("concurrency budgets stay gentle on small hosts and scale cleanly on multi-core hosts", () => {
    assert.equal(hostBudget({}, 2), 2)
    assert.equal(hostBudget({}, 8), 5)
    assert.equal(hostBudget({}, 20), 13)
    assert.equal(hostBudget({ CI: "true" }, 8), 8)
    assert.equal(testWorkers({}, 4), 2)
    assert.equal(lintThreads({}, 4), 2)
    assert.equal(tscThreads({}, 4), 2)
    assert.equal(checkLanes({}, 4), 1)

    assert.equal(testWorkers({}, 8), 4)
    assert.equal(lintThreads({}, 8), 4)
    assert.equal(tscThreads({}, 8), 4)
    assert.equal(checkLanes({}, 8), 2)

    assert.equal(testWorkers({}, 20), 10)
    assert.equal(lintThreads({}, 20), 8)
    assert.equal(tscThreads({}, 20), 8)
    assert.equal(checkLanes({}, 20), 3)

    // Standalone caps never exceed the polite host budget on any host size
    for (const cpus of [1, 2, 4, 8, 12, 16, 20, 32]) {
        const budget = hostBudget({}, cpus)
        assert.ok(testWorkers({}, cpus) <= budget)
        assert.ok(lintThreads({}, cpus) <= budget)
        assert.ok(tscThreads({}, cpus) <= budget)
    }
})

test("explicit overrides and CI runners take precedence, and laneEnv caps combined host usage", () => {
    assert.equal(testWorkers({ NEONFLUX_TEST_CONCURRENCY: "3" }, 20), 3)
    assert.equal(lintThreads({ NEONFLUX_LINT_THREADS: "4" }, 20), 4)
    assert.equal(tscThreads({ NEONFLUX_TSC_THREADS: "2" }, 20), 2)
    assert.equal(testWorkers({ CI: "true" }, 8), 8)
    assert.equal(checkLanes({ CI: "true" }, 8), 4)

    const env = laneEnv(3, {}, 20)
    assert.equal(env.NEONFLUX_TEST_CONCURRENCY, "4")
    assert.equal(env.NEONFLUX_LINT_THREADS, "4")
    assert.equal(env.NEONFLUX_TSC_THREADS, "4")
    // Explicit user overrides pass through unchanged
    const overridden = laneEnv(3, { NEONFLUX_TEST_CONCURRENCY: "2" }, 20)
    assert.equal(overridden.NEONFLUX_TEST_CONCURRENCY, "2")
})
