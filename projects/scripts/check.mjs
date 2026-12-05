// Runs the workspace checks (or --build-only) as one dependency-aware DAG within a polite host CPU budget.
// Independent checks overlap immediately without phase barriers or nested package-manager wrappers, and each step's
// output stays buffered so failures print cleanly without interleaved logs
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { hostBudget, positiveInt } from "./workers.mjs"

const workspace = join(dirname(fileURLToPath(import.meta.url)), "..")

function binPath(dir, name) {
    const ext = process.platform === "win32" ? `${name}.cmd` : name
    const local = join(dir, "node_modules", ".bin", ext)
    return existsSync(local) ? local : ext
}

const clamp = (value, min, max) => Math.max(min, Math.min(max, value))

/**
 * Expands a scalable step's CPU-token share into idle slots without starving remaining non-descendant steps.
 * Always stays clamped within [baseNeed, min(free, cap, total)].
 */
export function expandStepNeed(baseNeed, total, allocation, cap = total) {
    const safeTotal = Math.max(1, total)
    const safeBase = clamp(baseNeed, 1, safeTotal)
    if (!allocation) return safeBase
    const clampedCap = clamp(cap, safeBase, safeTotal)
    const free = clamp(allocation.free ?? safeTotal, safeBase, safeTotal)
    const siblingDemand = Math.max(0, allocation.siblingDemand ?? 0)
    const spare = Math.max(0, free - siblingDemand)
    return Math.min(free, Math.max(safeBase, Math.min(spare, clampedCap)))
}

/**
 * Plans the workspace check DAG steps and CPU-token weights for a given host budget.
 * Every step weight and maxWeight is clamped to [1, budget] so small hosts never deadlock.
 */
export function planCheckSteps(budget, env = process.env, { buildOnly = false, workspaceDir = workspace } = {}) {
    const safeBudget = Math.max(1, budget)
    const cap = (n) => clamp(n, 1, safeBudget)
    const userTestConcurrency = positiveInt(env.NEONFLUX_TEST_CONCURRENCY)
    const userLintThreads = positiveInt(env.NEONFLUX_LINT_THREADS)
    const userTscThreads = positiveInt(env.NEONFLUX_TSC_THREADS)
    const userGomaxprocs = positiveInt(env.GOMAXPROCS)

    const webDir = join(workspaceDir, "web")
    const botDir = join(workspaceDir, "bot")
    const backendDir = join(workspaceDir, "backend")
    const contractsDir = join(workspaceDir, "contracts")
    const siteDir = join(workspaceDir, "site")

    const tscScaleEnvVars = userGomaxprocs ? ["NEONFLUX_TSC_THREADS"] : ["NEONFLUX_TSC_THREADS", "GOMAXPROCS"]
    const lintScaleEnvVars = userGomaxprocs ? ["NEONFLUX_LINT_THREADS"] : ["NEONFLUX_LINT_THREADS", "GOMAXPROCS"]

    const tscStepEnv = (threads) =>
        userTscThreads
            ? env
            : {
                  ...env,
                  NEONFLUX_TSC_THREADS: String(threads),
                  ...(userGomaxprocs ? {} : { GOMAXPROCS: String(threads) }),
              }
    const lintStepEnv = (threads) =>
        userLintThreads
            ? env
            : {
                  ...env,
                  NEONFLUX_LINT_THREADS: String(threads),
                  ...(userGomaxprocs ? {} : { GOMAXPROCS: String(threads) }),
              }
    const testStepEnv = (workers) =>
        userTestConcurrency ? env : { ...env, NEONFLUX_TEST_CONCURRENCY: String(workers) }

    const tscBaseThreads = cap(Math.min(2, userTscThreads ?? 2))
    const tscMaxWeight = userTscThreads ? undefined : cap(6)
    const tscEnv = tscStepEnv(tscBaseThreads)

    if (buildOnly) {
        return [
            {
                name: "bot:build",
                cwd: botDir,
                command: process.execPath,
                args: [
                    "../scripts/tsc.mjs",
                    "--project",
                    "tsconfig.json",
                    "--incremental",
                    "--tsBuildInfoFile",
                    "dist/.tsbuildinfo",
                ],
                env: tscEnv,
                weight: tscBaseThreads,
                ...(tscMaxWeight !== undefined ? { maxWeight: tscMaxWeight, scaleEnvVars: tscScaleEnvVars } : {}),
                priority: 100,
                after: [],
            },
            {
                name: "web:build",
                cwd: webDir,
                command: binPath(webDir, "vite"),
                args: ["build"],
                env,
                weight: cap(2),
                priority: 95,
                after: [],
                shell: process.platform === "win32",
            },
            {
                name: "site:build",
                cwd: siteDir,
                command: binPath(siteDir, "astro"),
                args: ["build"],
                env,
                weight: cap(2),
                priority: 90,
                after: [],
                shell: process.platform === "win32",
            },
            {
                name: "site:search",
                cwd: siteDir,
                command: binPath(siteDir, "pagefind"),
                args: ["--site", "dist"],
                env,
                weight: cap(1),
                priority: 89,
                after: ["site:build"],
                shell: process.platform === "win32",
            },
        ]
    }

    // Split lint across bot and workspace at t=0 while web:build runs, reserving webBuildWeight for lint:web after build.
    // Scalable heavy steps dynamically expand into freed tokens during dispatch so late suites never idle spare cores
    const lintBaseWeight = userLintThreads ? cap(userLintThreads) : cap(safeBudget >= 16 ? 3 : safeBudget >= 4 ? 2 : 1)
    const lintWebWeight = userLintThreads ? cap(userLintThreads) : cap(safeBudget >= 4 ? 2 : 1)
    const lintMaxWeight = userLintThreads ? undefined : cap(6)
    const webBuildWeight = cap(safeBudget >= 4 ? 2 : 1)
    const backendWorkers = userTestConcurrency
        ? cap(userTestConcurrency)
        : cap(safeBudget >= 10 ? Math.min(8, Math.max(5, safeBudget - 7)) : Math.max(1, Math.floor(safeBudget / 2)))
    const botWorkers = userTestConcurrency
        ? cap(userTestConcurrency)
        : cap(safeBudget >= 16 ? 4 : safeBudget >= 10 ? 3 : Math.max(1, Math.floor(safeBudget / 3)))
    const webWorkers = userTestConcurrency
        ? cap(userTestConcurrency)
        : cap(safeBudget >= 10 ? 2 : Math.max(1, Math.floor(safeBudget / 3)))
    const botTypecheckWeight = userTscThreads ? cap(userTscThreads) : cap(safeBudget >= 6 ? 2 : 1)

    return [
        // Critical builders and longest test/lint streams start immediately at t=0 within the polite host budget
        {
            name: "web:build",
            cwd: webDir,
            command: binPath(webDir, "vite"),
            args: ["build"],
            env,
            weight: webBuildWeight,
            priority: 97,
            after: [],
            shell: process.platform === "win32",
        },
        // Longest test suites start at t=0 and scale worker concurrency when spare tokens open up
        {
            name: "backend:test",
            cwd: backendDir,
            command: process.execPath,
            args: [
                "../scripts/run-tests.mjs",
                "--shard",
                "--priority",
                "motion-screenshot-eval.test.ts",
                "--priority",
                "backup-scale.test.ts",
                "--priority",
                "backup.test.ts",
                "--priority",
                "milestones.test.ts",
                "tests/*.test.ts",
            ],
            env: testStepEnv(backendWorkers),
            weight: backendWorkers,
            ...(userTestConcurrency ? {} : { maxWeight: cap(10), scaleEnvVars: ["NEONFLUX_TEST_CONCURRENCY"] }),
            priority: 100,
            after: [],
        },
        {
            name: "bot:test",
            cwd: botDir,
            command: process.execPath,
            args: ["../scripts/run-tests.mjs", "--shard", "--exclude", "main.test.ts", "tests/*.test.ts"],
            env: testStepEnv(botWorkers),
            weight: botWorkers,
            ...(userTestConcurrency ? {} : { maxWeight: cap(10), scaleEnvVars: ["NEONFLUX_TEST_CONCURRENCY"] }),
            priority: 95,
            after: [],
        },
        // Bot and workspace lint partitions need no generated web route tree and start at t=0 in parallel
        {
            name: "lint:bot",
            cwd: workspaceDir,
            command: process.execPath,
            args: ["scripts/lint.mjs", "--only=bot"],
            env: lintStepEnv(lintBaseWeight),
            weight: lintBaseWeight,
            ...(lintMaxWeight !== undefined ? { maxWeight: lintMaxWeight, scaleEnvVars: lintScaleEnvVars } : {}),
            priority: 98,
            after: [],
        },
        {
            name: "lint:workspace",
            cwd: workspaceDir,
            command: process.execPath,
            args: ["scripts/lint.mjs", "--only=workspace"],
            env: lintStepEnv(lintBaseWeight),
            weight: lintBaseWeight,
            ...(lintMaxWeight !== undefined ? { maxWeight: lintMaxWeight, scaleEnvVars: lintScaleEnvVars } : {}),
            priority: 94,
            after: [],
        },
        // Heavy typecheck expands Go compiler threads up to 6 when tokens are free
        {
            name: "bot:typecheck",
            cwd: botDir,
            command: process.execPath,
            args: [
                "../scripts/effect-tsc.mjs",
                "--project",
                "tsconfig.test.json",
                "--incremental",
                "--tsBuildInfoFile",
                "node_modules/.cache/tsc/bot-test.tsbuildinfo",
            ],
            env: tscStepEnv(Math.max(tscBaseThreads, botTypecheckWeight)),
            weight: botTypecheckWeight,
            ...(tscMaxWeight !== undefined ? { maxWeight: tscMaxWeight, scaleEnvVars: tscScaleEnvVars } : {}),
            priority: 93,
            after: [],
        },
        // Only web lint reads routeTree.gen.ts from web:build
        {
            name: "lint:web",
            cwd: workspaceDir,
            command: process.execPath,
            args: ["scripts/lint.mjs", "--only=web"],
            env: lintStepEnv(lintWebWeight),
            weight: lintWebWeight,
            ...(lintMaxWeight !== undefined ? { maxWeight: lintMaxWeight, scaleEnvVars: lintScaleEnvVars } : {}),
            priority: 92,
            after: ["web:build"],
        },
        {
            name: "bot:build",
            cwd: botDir,
            command: process.execPath,
            args: [
                "../scripts/tsc.mjs",
                "--project",
                "tsconfig.json",
                "--incremental",
                "--tsBuildInfoFile",
                "dist/.tsbuildinfo",
            ],
            env: tscEnv,
            weight: cap(1),
            ...(tscMaxWeight !== undefined ? { maxWeight: tscMaxWeight, scaleEnvVars: tscScaleEnvVars } : {}),
            priority: 96,
            after: [],
        },
        // Sharded + native web test suite (47 files) starts at t=0 and scales workers when spare tokens open up
        {
            name: "web:test",
            cwd: webDir,
            command: process.execPath,
            args: [
                "../scripts/run-tests.mjs",
                "--tsx",
                "--auto-native",
                "--shard",
                "--exclude",
                "router.test.ts",
                "tests/*.test.ts",
            ],
            env: testStepEnv(webWorkers),
            weight: webWorkers,
            ...(userTestConcurrency ? {} : { maxWeight: cap(6), scaleEnvVars: ["NEONFLUX_TEST_CONCURRENCY"] }),
            priority: 99,
            after: [],
        },
        {
            name: "backend:typecheck",
            cwd: backendDir,
            command: process.execPath,
            args: [
                "../scripts/effect-tsc.mjs",
                "--project",
                "tsconfig.json",
                "--incremental",
                "--tsBuildInfoFile",
                "node_modules/.cache/tsc/backend.tsbuildinfo",
            ],
            env: tscEnv,
            weight: cap(1),
            ...(tscMaxWeight !== undefined ? { maxWeight: tscMaxWeight, scaleEnvVars: tscScaleEnvVars } : {}),
            priority: 91,
            after: [],
        },
        {
            name: "web:typecheck",
            cwd: webDir,
            command: process.execPath,
            args: [
                "../scripts/tsc.mjs",
                "--project",
                "tsconfig.json",
                "--incremental",
                "--tsBuildInfoFile",
                "node_modules/.cache/tsc/web.tsbuildinfo",
            ],
            env: tscEnv,
            weight: cap(1),
            ...(tscMaxWeight !== undefined ? { maxWeight: tscMaxWeight, scaleEnvVars: tscScaleEnvVars } : {}),
            priority: 90,
            after: ["web:build"],
        },
        // Public site build, search index and link/SEO tests
        {
            name: "site:build",
            cwd: siteDir,
            command: binPath(siteDir, "astro"),
            args: ["build"],
            env,
            weight: cap(1),
            priority: 89,
            after: [],
            shell: process.platform === "win32",
        },
        // Fast workspace gates and post-build single-file checks fill freed single-token slots
        {
            name: "format:check",
            cwd: workspaceDir,
            command: binPath(workspaceDir, "prettier"),
            args: ["--cache", "--cache-strategy", "metadata", "--check", "."],
            env,
            weight: cap(1),
            priority: 88,
            after: [],
            shell: process.platform === "win32",
        },
        {
            name: "scripts:test",
            cwd: workspaceDir,
            command: process.execPath,
            args: ["--test", `--test-concurrency=${cap(2)}`, "scripts/*.test.mjs"],
            env,
            weight: cap(1),
            priority: 87,
            after: [],
        },
        {
            name: "contributions:test",
            cwd: workspaceDir,
            command: process.execPath,
            args: ["--test", "../.github/tests/*.test.mjs"],
            env,
            weight: cap(1),
            priority: 87,
            after: [],
        },
        {
            name: "contracts:typecheck",
            cwd: contractsDir,
            command: process.execPath,
            args: [
                "../scripts/effect-tsc.mjs",
                "--project",
                "tsconfig.json",
                "--incremental",
                "--tsBuildInfoFile",
                "node_modules/.cache/tsc/contracts.tsbuildinfo",
            ],
            env: tscEnv,
            weight: cap(1),
            ...(userTscThreads ? {} : { maxWeight: cap(4), scaleEnvVars: tscScaleEnvVars }),
            priority: 86,
            after: [],
        },
        {
            name: "bot:test:main",
            cwd: botDir,
            command: process.execPath,
            args: ["--test", "tests/main.test.ts"],
            env,
            weight: cap(1),
            priority: 85,
            after: ["bot:build"],
        },
        {
            name: "web:test:router",
            cwd: webDir,
            command: binPath(webDir, "tsx"),
            args: ["--test", "tests/router.test.ts"],
            env,
            weight: cap(1),
            priority: 84,
            after: ["web:build"],
            shell: process.platform === "win32",
        },
        {
            name: "site:search",
            cwd: siteDir,
            command: binPath(siteDir, "pagefind"),
            args: ["--site", "dist"],
            env,
            weight: cap(1),
            priority: 83,
            after: ["site:build"],
            shell: process.platform === "win32",
        },
        {
            name: "site:test",
            cwd: siteDir,
            command: process.execPath,
            args: ["--test", `--test-concurrency=${cap(3)}`, "tests/*.test.mjs"],
            env,
            weight: cap(1),
            priority: 82,
            after: ["site:search"],
        },
    ]
}

function runStep(step) {
    const started = performance.now()
    return new Promise((done) => {
        const chunks = []
        const child = spawn(step.command, step.args, {
            cwd: step.cwd,
            env: step.env,
            stdio: ["ignore", "pipe", "pipe"],
            shell: Boolean(step.shell),
        })
        child.stdout.on("data", (chunk) => chunks.push(chunk))
        child.stderr.on("data", (chunk) => chunks.push(chunk))
        child.on("error", (error) => {
            done({
                name: step.name,
                code: 1,
                ms: performance.now() - started,
                output: `${error.message}\n`,
            })
        })
        child.on("close", (code) => {
            done({
                name: step.name,
                code: code ?? 1,
                ms: performance.now() - started,
                output: Buffer.concat(chunks).toString("utf8"),
            })
        })
    })
}

function scaleStepForDispatch(step, baseNeed, allocatedNeed) {
    if (allocatedNeed <= baseNeed) return step
    const scaledEnv =
        step.scaleEnvVars && step.scaleEnvVars.length > 0
            ? {
                  ...step.env,
                  ...Object.fromEntries(
                      step.scaleEnvVars.map((key) => [
                          key,
                          String(Math.max(positiveInt(step.env?.[key]) ?? 0, allocatedNeed)),
                      ]),
                  ),
              }
            : step.env
    return { ...step, weight: allocatedNeed, env: scaledEnv }
}

/**
 * Executes a dependency DAG under a strict CPU-token budget. Scalable steps dynamically expand into idle slots on
 * dispatch when remaining non-descendant steps have their base demand covered. Steps whose dependencies failed are
 * marked skipped.
 */
export async function runDag(steps, budget, executor = runStep, onFinish = () => {}) {
    const safeBudget = Math.max(1, budget)
    const remaining = new Map(steps.map((step) => [step.name, step]))
    const done = new Map()
    let used = 0
    const active = new Set()

    // Precompute transitive dependents so dispatch-time expansion never reserves slots for steps blocked on the active step
    const directDependents = new Map(steps.map((step) => [step.name, []]))
    for (const step of steps) {
        for (const dep of step.after ?? []) directDependents.get(dep)?.push(step.name)
    }
    const descendantsByName = new Map()
    const descendantsOf = (name, visiting = new Set()) => {
        const cached = descendantsByName.get(name)
        if (cached) return cached
        if (visiting.has(name)) return new Set()
        visiting.add(name)
        const found = new Set()
        for (const child of directDependents.get(name) ?? []) {
            found.add(child)
            for (const nested of descendantsOf(child, visiting)) found.add(nested)
        }
        visiting.delete(name)
        descendantsByName.set(name, found)
        return found
    }
    for (const step of steps) descendantsOf(step.name)

    const canRun = (step) => (step.after ?? []).every((dep) => done.get(dep)?.code === 0)
    const blockedByFailure = (step) => (step.after ?? []).some((dep) => done.has(dep) && done.get(dep).code !== 0)

    return new Promise((finishAll) => {
        const schedule = () => {
            // Skip any steps whose upstream dependency already failed
            let skippedAny = true
            while (skippedAny) {
                skippedAny = false
                for (const [name, step] of remaining) {
                    if (blockedByFailure(step)) {
                        remaining.delete(name)
                        const skipped = { name, code: 1, skipped: true, ms: 0, output: "" }
                        done.set(name, skipped)
                        onFinish(skipped)
                        skippedAny = true
                    }
                }
            }

            if (remaining.size === 0 && active.size === 0) {
                finishAll([...done.values()])
                return
            }

            const ready = [...remaining.values()]
                .filter(canRun)
                .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || (b.weight ?? 1) - (a.weight ?? 1))

            for (const step of ready) {
                const baseNeed = clamp(step.weight ?? 1, 1, safeBudget)
                const free = safeBudget - used
                if (baseNeed > free) continue
                const maxNeed = step.maxWeight === undefined ? baseNeed : clamp(step.maxWeight, baseNeed, safeBudget)
                let allocatedNeed = baseNeed
                if (maxNeed > baseNeed) {
                    const blockedOnSelf = descendantsOf(step.name)
                    let siblingDemand = 0
                    for (const other of remaining.values()) {
                        if (other.name === step.name || blockedOnSelf.has(other.name)) continue
                        siblingDemand += clamp(other.weight ?? 1, 1, safeBudget)
                    }
                    allocatedNeed = expandStepNeed(baseNeed, safeBudget, { free, siblingDemand }, maxNeed)
                }
                remaining.delete(step.name)
                used += allocatedNeed
                const dispatched = scaleStepForDispatch(step, baseNeed, allocatedNeed)
                const promise = Promise.resolve(executor(dispatched)).then((result) => {
                    used -= allocatedNeed
                    active.delete(promise)
                    done.set(step.name, result)
                    onFinish(result)
                    schedule()
                })
                active.add(promise)
            }

            // Guard against cyclic or unresolvable graphs so the runner never hangs
            if (active.size === 0 && remaining.size > 0) {
                for (const name of remaining.keys()) {
                    const failed = {
                        name,
                        code: 1,
                        ms: 0,
                        output: `Unresolvable dependency in check DAG for ${name}\n`,
                    }
                    done.set(name, failed)
                    onFinish(failed)
                }
                remaining.clear()
                finishAll([...done.values()])
            }
        }
        schedule()
    })
}

async function main() {
    const started = performance.now()
    const buildOnly = process.argv.includes("--build-only")
    const budget = hostBudget(process.env)
    const steps = planCheckSteps(budget, process.env, { buildOnly })
    const results = await runDag(steps, budget, runStep, (result) => {
        if (result.skipped) {
            console.log(`SKIP ${result.name}`)
            return
        }
        const seconds = (result.ms / 1000).toFixed(1)
        const label = result.code === 0 ? "PASS" : "FAIL"
        console.log(`${label} ${result.name} (${seconds}s)`)
    })
    const failed = results.filter((item) => item.code !== 0 && !item.skipped)
    for (const item of failed) {
        console.error(`\n--- ${item.name} ---\n${item.output}`)
    }
    const totalLabel = buildOnly ? "Total build time" : "Total check time"
    console.log(`${totalLabel}: ${((performance.now() - started) / 1000).toFixed(1)}s`)
    process.exit(results.some((item) => item.code !== 0) ? 1 : 0)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await main()
}
