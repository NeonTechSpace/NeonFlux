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
 * Plans the workspace check DAG steps and CPU-token weights for a given host budget.
 * Every step weight is clamped to [1, budget] so small hosts never deadlock.
 */
export function planCheckSteps(budget, env = process.env, { buildOnly = false, workspaceDir = workspace } = {}) {
    const safeBudget = Math.max(1, budget)
    const cap = (n) => clamp(n, 1, safeBudget)
    const userTestConcurrency = positiveInt(env.NEONFLUX_TEST_CONCURRENCY)
    const userLintThreads = positiveInt(env.NEONFLUX_LINT_THREADS)
    const userTscThreads = positiveInt(env.NEONFLUX_TSC_THREADS)

    const webDir = join(workspaceDir, "web")
    const botDir = join(workspaceDir, "bot")
    const backendDir = join(workspaceDir, "backend")
    const contractsDir = join(workspaceDir, "contracts")
    const siteDir = join(workspaceDir, "site")

    const tscWeight = cap(Math.min(2, userTscThreads ?? 2))
    const tscEnv = userTscThreads ? env : { ...env, NEONFLUX_TSC_THREADS: String(tscWeight) }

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
                weight: tscWeight,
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

    // Leave 2 tokens alongside backend:test + lint so fast checks and web:test complete before lint finishes, then bot:test takes lint's 4 tokens
    const lintWeight = userLintThreads ? cap(userLintThreads) : cap(safeBudget >= 10 ? 4 : Math.min(4, safeBudget))
    const backendWorkers = userTestConcurrency
        ? cap(userTestConcurrency)
        : cap(safeBudget >= 10 ? Math.min(8, safeBudget - lintWeight - 2) : Math.max(1, safeBudget - 2))
    const botWorkers = userTestConcurrency
        ? cap(userTestConcurrency)
        : cap(safeBudget >= 10 ? 4 : Math.max(1, Math.floor(safeBudget / 2)))
    const webWorkers = userTestConcurrency
        ? cap(userTestConcurrency)
        : cap(safeBudget >= 10 ? 2 : Math.max(1, Math.floor(safeBudget / 3)))

    const envWith = (extra) => ({ ...env, ...extra })

    return [
        // Critical builders start immediately; web:build holds lintWeight tokens so lint starts the instant web:build completes
        {
            name: "web:build",
            cwd: webDir,
            command: binPath(webDir, "vite"),
            args: ["build"],
            env,
            weight: lintWeight,
            priority: 100,
            after: [],
            shell: process.platform === "win32",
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
            priority: 99,
            after: [],
        },
        // Longest test suite starts at t=0 with the largest polite worker share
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
            env: envWith({ NEONFLUX_TEST_CONCURRENCY: String(backendWorkers) }),
            weight: backendWorkers,
            priority: 98,
            after: [],
        },
        // Fast workspace gates overlap immediately at t=0 without blocking heavy suites
        {
            name: "format:check",
            cwd: workspaceDir,
            command: binPath(workspaceDir, "prettier"),
            args: ["--cache", "--cache-strategy", "metadata", "--check", "."],
            env,
            weight: cap(1),
            priority: 97,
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
            priority: 96,
            after: [],
        },
        // Lint starts right after web:build using its freed tokens so routeTree.gen.ts is settled before type-aware Oxlint runs
        {
            name: "lint",
            cwd: workspaceDir,
            command: process.execPath,
            args: ["scripts/lint.mjs"],
            env: envWith({ NEONFLUX_LINT_THREADS: String(lintWeight) }),
            weight: lintWeight,
            priority: 100,
            after: ["web:build"],
        },
        // Incremental typechecks and fast post-build checks slip into the 2-token lane before heavy web/bot tests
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
            priority: 95,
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
            priority: 94,
            after: [],
        },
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
            env: tscEnv,
            weight: cap(1),
            priority: 93,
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
            priority: 92,
            after: ["web:build"],
        },
        // Sharded + native web test suite (47 files) overlaps lint in the 2-token lane; router.test.ts waits for web:build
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
            env: envWith({ NEONFLUX_TEST_CONCURRENCY: String(webWorkers) }),
            weight: webWorkers,
            priority: 91,
            after: [],
        },
        // Sharded bot unit suite (122 files) starts right when lint frees 4 tokens; main.test.ts runs after bot:build
        {
            name: "bot:test",
            cwd: botDir,
            command: process.execPath,
            args: ["../scripts/run-tests.mjs", "--shard", "--exclude", "main.test.ts", "tests/*.test.ts"],
            env: envWith({ NEONFLUX_TEST_CONCURRENCY: String(botWorkers) }),
            weight: botWorkers,
            priority: 90,
            after: [],
        },
        {
            name: "bot:test:main",
            cwd: botDir,
            command: process.execPath,
            args: ["--test", "tests/main.test.ts"],
            env,
            weight: cap(1),
            priority: 89,
            after: ["bot:build"],
        },
        {
            name: "web:test:router",
            cwd: webDir,
            command: binPath(webDir, "tsx"),
            args: ["--test", "tests/router.test.ts"],
            env,
            weight: cap(1),
            priority: 88,
            after: ["web:build"],
            shell: process.platform === "win32",
        },
        // Public site build, search index and link/SEO tests
        {
            name: "site:build",
            cwd: siteDir,
            command: binPath(siteDir, "astro"),
            args: ["build"],
            env,
            weight: cap(1),
            priority: 87,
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
            priority: 85,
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
            priority: 84,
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

/**
 * Executes a dependency DAG under a strict CPU-token budget. Steps whose dependencies failed are marked skipped.
 */
export async function runDag(steps, budget, executor = runStep, onFinish = () => {}) {
    const safeBudget = Math.max(1, budget)
    const remaining = new Map(steps.map((step) => [step.name, step]))
    const done = new Map()
    let used = 0
    const active = new Set()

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
                const need = Math.min(safeBudget, Math.max(1, step.weight ?? 1))
                if (used + need > safeBudget) continue
                remaining.delete(step.name)
                used += need
                const promise = Promise.resolve(executor(step)).then((result) => {
                    used -= need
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
