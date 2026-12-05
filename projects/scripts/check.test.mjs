import assert from "node:assert/strict"
import test from "node:test"
import { expandStepNeed, planCheckSteps, runDag } from "./check.mjs"
import { LINT_SCOPES, parseLintScope, planLintCommands } from "./lint.mjs"

test("planCheckSteps produces a valid acyclic DAG whose step weights and caps never exceed host budget", () => {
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
                if (step.maxWeight !== undefined) {
                    assert.ok(
                        step.maxWeight >= step.weight && step.maxWeight <= budget,
                        `${step.name} maxWeight ${step.maxWeight} out of bounds [${step.weight}, ${budget}]`,
                    )
                }
                for (const dep of step.after) {
                    assert.ok(names.has(dep), `${step.name} depends on missing step ${dep}`)
                }
            }
        }
    }

    const full = new Map(planCheckSteps(13, {}).map((step) => [step.name, step]))
    // Fast and independent suites and non-web lint partitions start at t=0 without waiting on builds
    assert.deepEqual(full.get("backend:test").after, [])
    assert.deepEqual(full.get("bot:test").after, [])
    assert.deepEqual(full.get("web:test").after, [])
    assert.deepEqual(full.get("format:check").after, [])
    assert.deepEqual(full.get("scripts:test").after, [])
    assert.deepEqual(full.get("contributions:test").after, [])
    assert.equal(full.get("contributions:test").weight, 1)
    assert.equal(full.get("contributions:test").priority, 87)
    assert.deepEqual(full.get("lint:bot").after, [])
    assert.deepEqual(full.get("lint:workspace").after, [])
    assert.equal(full.has("lint"), false)
    // Build-dependent steps keep their exact ordering edges
    assert.deepEqual(full.get("bot:test:main").after, ["bot:build"])
    assert.deepEqual(full.get("web:typecheck").after, ["web:build"])
    assert.deepEqual(full.get("web:test:router").after, ["web:build"])
    assert.deepEqual(full.get("lint:web").after, ["web:build"])
    assert.deepEqual(full.get("site:search").after, ["site:build"])
    assert.deepEqual(full.get("site:test").after, ["site:search"])

    // Scalable steps expand within budget unless overridden by explicit user env vars
    assert.equal(full.get("bot:typecheck").maxWeight, 6)
    assert.equal(full.get("bot:build").maxWeight, 6)
    assert.equal(full.get("bot:test").maxWeight, 10)
    assert.equal(full.get("backend:test").maxWeight, 10)
    assert.equal(full.get("web:test").maxWeight, 6)
    assert.equal(full.get("lint:bot").maxWeight, 6)
    assert.equal(full.get("lint:workspace").maxWeight, 6)
    assert.equal(full.get("lint:web").maxWeight, 6)

    const overridden = new Map(
        planCheckSteps(13, {
            NEONFLUX_TSC_THREADS: "2",
            NEONFLUX_TEST_CONCURRENCY: "3",
            NEONFLUX_LINT_THREADS: "2",
            GOMAXPROCS: "4",
        }).map((step) => [step.name, step]),
    )
    assert.equal(overridden.get("bot:typecheck").maxWeight, undefined)
    assert.equal(overridden.get("bot:test").maxWeight, undefined)
    assert.equal(overridden.get("lint:bot").maxWeight, undefined)
    assert.equal(overridden.get("bot:typecheck").env.NEONFLUX_TSC_THREADS, "2")
    assert.equal(overridden.get("bot:typecheck").env.GOMAXPROCS, "4")
})

test("lint scopes preserve full zero-arg coverage and cleanly partition bot, workspace and web", () => {
    assert.equal(parseLintScope([]), "all")
    assert.equal(parseLintScope(["--only=bot"]), "bot")
    assert.equal(parseLintScope(["--only", "workspace"]), "workspace")
    assert.equal(parseLintScope(["--only=web"]), "web")
    assert.throws(() => parseLintScope(["--only=unknown"]), /Unknown lint scope/)
    assert.throws(() => parseLintScope(["--only"]), /Missing scope/)

    const fullCommands = planLintCommands("all", { NEONFLUX_LINT_THREADS: "3" })
    assert.equal(fullCommands.length, 4)
    assert.deepEqual(fullCommands[0].args.slice(-6), ["bot", "backend", "contracts", "web", "site", "scripts"])
    assert.equal(fullCommands[0].options.env.GOMAXPROCS, "3")
    assert.deepEqual(
        fullCommands.slice(1).map((cmd) => cmd.args[0]),
        ["scripts/em-dashes.mjs", "scripts/doc-links.mjs", "scripts/repository-guide.mjs"],
    )

    // Partitioned scopes cover every package once with zero overlap and run repository scans once in workspace
    const partitionedTargets = [
        ...LINT_SCOPES.bot.oxlintTargets,
        ...LINT_SCOPES.workspace.oxlintTargets,
        ...LINT_SCOPES.web.oxlintTargets,
    ]
    assert.equal(new Set(partitionedTargets).size, partitionedTargets.length)
    assert.deepEqual(
        [...partitionedTargets].sort((a, b) => a.localeCompare(b)),
        [...LINT_SCOPES.all.oxlintTargets].sort((a, b) => a.localeCompare(b)),
    )
    assert.equal(planLintCommands("bot", { NEONFLUX_LINT_THREADS: "2" }).length, 1)
    assert.equal(planLintCommands("workspace", { NEONFLUX_LINT_THREADS: "2" }).length, 4)
    assert.equal(planLintCommands("web", { NEONFLUX_LINT_THREADS: "2" }).length, 1)
    assert.equal(
        planLintCommands("web", { NEONFLUX_LINT_THREADS: "2", GOMAXPROCS: "5" })[0].options.env.GOMAXPROCS,
        "5",
    )
})

test("expandStepNeed respects base weight, free slots, sibling demand, cap and small host budgets", () => {
    assert.equal(expandStepNeed(2, 13, undefined, 6), 2)
    assert.equal(expandStepNeed(2, 13, { free: 10, siblingDemand: 0 }, 6), 6)
    assert.equal(expandStepNeed(2, 13, { free: 10, siblingDemand: 5 }, 6), 5)
    assert.equal(expandStepNeed(2, 13, { free: 10, siblingDemand: 9 }, 6), 2)
    assert.equal(expandStepNeed(4, 13, { free: 13, siblingDemand: 0 }, 10), 10)
    // Small hosts stay strictly clamped within [1, total]
    assert.equal(expandStepNeed(2, 1, { free: 1, siblingDemand: 0 }, 6), 1)
    assert.equal(expandStepNeed(2, 2, { free: 2, siblingDemand: 0 }, 6), 2)
    assert.equal(expandStepNeed(2, 4, { free: 4, siblingDemand: 1 }, 6), 3)
    assert.equal(expandStepNeed(2, 4, { free: 3, siblingDemand: 0 }, 6), 3)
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

test("runDag dynamically expands scalable steps into idle slots without exceeding budget or starving siblings", async () => {
    const budget = 10
    let inFlight = 0
    let maxInFlight = 0
    const seen = new Map()
    const steps = [
        {
            name: "build",
            weight: 2,
            maxWeight: 6,
            scaleEnvVars: ["NEONFLUX_TSC_THREADS", "GOMAXPROCS"],
            env: { NEONFLUX_TSC_THREADS: "2", GOMAXPROCS: "2" },
            priority: 10,
            after: [],
        },
        {
            name: "sibling",
            weight: 3,
            priority: 9,
            after: [],
        },
        {
            name: "after-build",
            weight: 2,
            maxWeight: 8,
            scaleEnvVars: ["NEONFLUX_TEST_CONCURRENCY"],
            env: { NEONFLUX_TEST_CONCURRENCY: "2" },
            priority: 8,
            after: ["build"],
        },
    ]

    const results = await runDag(steps, budget, async (step) => {
        inFlight += step.weight
        maxInFlight = Math.max(maxInFlight, inFlight)
        seen.set(step.name, { weight: step.weight, env: step.env })
        await new Promise((resolve) => setTimeout(resolve, step.name === "build" ? 15 : 5))
        inFlight -= step.weight
        return { name: step.name, code: 0, ms: 10, output: "" }
    })

    assert.ok(maxInFlight <= budget, `Used ${maxInFlight} tokens over budget ${budget}`)
    assert.equal(inFlight, 0)
    assert.ok(results.every((item) => item.code === 0))
    // build ignores its own descendant after-build, reserves 3 for sibling, and expands from 2 to cap 6
    assert.equal(seen.get("build").weight, 6)
    assert.equal(seen.get("build").env.NEONFLUX_TSC_THREADS, "6")
    assert.equal(seen.get("build").env.GOMAXPROCS, "6")
    // sibling still runs alongside build at t=0 within budget (6 + 3 <= 10)
    assert.equal(seen.get("sibling").weight, 3)
    // after-build runs once build and sibling finish and expands to its full maxWeight 8
    assert.equal(seen.get("after-build").weight, 8)
    assert.equal(seen.get("after-build").env.NEONFLUX_TEST_CONCURRENCY, "8")
})
