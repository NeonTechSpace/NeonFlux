import assert from "node:assert/strict"
import test from "node:test"
import { planCheckSteps, runDag } from "./check.mjs"

test("planCheckSteps produces a valid acyclic DAG whose step weights never exceed host budget", () => {
    for (const budget of [1, 2, 4, 8, 13, 20]) {
        for (const buildOnly of [false, true]) {
            const steps = planCheckSteps(budget, {}, { buildOnly })
            const names = new Set(steps.map((step) => step.name))
            assert.equal(names.size, steps.length, "Duplicate step name in check DAG")
            for (const step of steps) {
                assert.ok(
                    step.weight >= 1 && step.weight <= budget,
                    `${step.name} weight ${step.weight} exceeds budget ${budget}`,
                )
                for (const dep of step.after) {
                    assert.ok(names.has(dep), `${step.name} depends on missing step ${dep}`)
                }
            }
        }
    }

    const full = new Map(planCheckSteps(13, {}).map((step) => [step.name, step]))
    // Fast and independent test suites start at t=0 without waiting on builds or format:check
    assert.deepEqual(full.get("backend:test").after, [])
    assert.deepEqual(full.get("bot:test").after, [])
    assert.deepEqual(full.get("web:test").after, [])
    assert.deepEqual(full.get("format:check").after, [])
    // Build-dependent steps keep their exact ordering edges
    assert.deepEqual(full.get("bot:test:main").after, ["bot:build"])
    assert.deepEqual(full.get("web:typecheck").after, ["web:build"])
    assert.deepEqual(full.get("web:test:router").after, ["web:build"])
    assert.deepEqual(full.get("lint").after, ["web:build"])
    assert.deepEqual(full.get("site:search").after, ["site:build"])
    assert.deepEqual(full.get("site:test").after, ["site:search"])
})

test("runDag enforces the CPU-token ceiling, respects dependencies and skips downstream steps after a failure", async () => {
    const budget = 4
    let inFlight = 0
    let maxInFlight = 0
    const order = []
    const steps = [
        { name: "a", weight: 2, priority: 10, after: [] },
        { name: "b", weight: 2, priority: 9, after: [] },
        { name: "c", weight: 2, priority: 8, after: [] },
        { name: "after-a", weight: 1, priority: 10, after: ["a"] },
        { name: "after-b", weight: 1, priority: 10, after: ["b"] },
    ]
    const results = await runDag(steps, budget, async (step) => {
        inFlight += step.weight
        maxInFlight = Math.max(maxInFlight, inFlight)
        order.push(step.name)
        await new Promise((resolve) => setTimeout(resolve, 10))
        inFlight -= step.weight
        return { name: step.name, code: step.name === "b" ? 1 : 0, ms: 10, output: "" }
    })

    assert.ok(maxInFlight <= budget, `Used ${maxInFlight} tokens over budget ${budget}`)
    const byName = new Map(results.map((item) => [item.name, item]))
    assert.equal(byName.get("a").code, 0)
    assert.equal(byName.get("after-a").code, 0)
    assert.equal(byName.get("c").code, 0)
    assert.equal(byName.get("b").code, 1)
    assert.equal(byName.get("after-b").skipped, true)
    assert.ok(order.indexOf("a") < order.indexOf("after-a"))
    assert.ok(!order.includes("after-b"))
})
