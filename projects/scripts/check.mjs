// Runs the workspace checks (or --build-only) concurrently with bounded lanes and buffered per-step output so full
// iterations finish quickly without saturating the host or interleaving logs
import { spawn } from "node:child_process"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkLanes, laneEnv, positiveInt, testWorkers } from "./workers.mjs"

const workspace = join(dirname(fileURLToPath(import.meta.url)), "..")
const buildOnly = process.argv.includes("--build-only")
const pnpmCommand = process.platform === "win32" ? "pnpm.cmd" : "pnpm"

function runStep(step, env) {
    const started = performance.now()
    return new Promise((resolve) => {
        const chunks = []
        const child = spawn(step.command, step.args, {
            cwd: workspace,
            env,
            stdio: ["ignore", "pipe", "pipe"],
            shell: process.platform === "win32",
        })
        child.stdout.on("data", (chunk) => chunks.push(chunk))
        child.stderr.on("data", (chunk) => chunks.push(chunk))
        child.on("error", (error) => {
            resolve({
                name: step.name,
                code: 1,
                ms: performance.now() - started,
                output: `${error.message}\n`,
            })
        })
        child.on("close", (code) => {
            resolve({
                name: step.name,
                code: code ?? 1,
                ms: performance.now() - started,
                output: Buffer.concat(chunks).toString("utf8"),
            })
        })
    })
}

async function runPool(steps, lanes, env) {
    const queue = [...steps]
    const results = []
    const worker = async () => {
        while (queue.length > 0) {
            const step = queue.shift()
            if (!step) return
            const result = await runStep(step, step.env ?? env)
            results.push(result)
            const seconds = (result.ms / 1000).toFixed(1)
            const label = result.code === 0 ? "PASS" : "FAIL"
            console.log(`${label} ${result.name} (${seconds}s)`)
        }
    }
    await Promise.all(Array.from({ length: Math.min(lanes, steps.length) }, worker))
    return results
}

const started = performance.now()
const lanes = checkLanes()
const env = laneEnv(lanes)

if (buildOnly) {
    const results = await runPool(
        [
            { name: "bot:build", command: pnpmCommand, args: ["--filter", "@neonflux/bot", "run", "build"] },
            { name: "web:build", command: pnpmCommand, args: ["--filter", "@neonflux/web", "run", "build"] },
            { name: "site:build", command: pnpmCommand, args: ["--filter", "@neonflux/site", "run", "build"] },
        ],
        lanes,
        env,
    )
    const failed = results.filter((r) => r.code !== 0)
    for (const item of failed) {
        console.error(`\n--- ${item.name} ---\n${item.output}`)
    }
    console.log(`Total build time: ${((performance.now() - started) / 1000).toFixed(1)}s`)
    process.exit(failed.length ? 1 : 0)
}

// Fast phase: cached formatting check and lightweight workspace script tests
const fastResults = await runPool(
    [
        { name: "format:check", command: pnpmCommand, args: ["run", "format:check"] },
        { name: "scripts:test", command: process.execPath, args: ["--test", "scripts/*.test.mjs"] },
    ],
    2,
    env,
)
const fastFailed = fastResults.filter((r) => r.code !== 0)
if (fastFailed.length) {
    for (const item of fastFailed) console.error(`\n--- ${item.name} ---\n${item.output}`)
    process.exit(1)
}

// Heavy phase: longest packages first (LPT) so the parallel makespan stays minimal. Backend holds the heaviest suite,
// so give it the full single-package worker cap unless the caller pinned NEONFLUX_TEST_CONCURRENCY
const backendEnv = positiveInt(process.env.NEONFLUX_TEST_CONCURRENCY)
    ? env
    : { ...env, NEONFLUX_TEST_CONCURRENCY: String(testWorkers()) }
const heavyResults = await runPool(
    [
        {
            name: "backend",
            command: pnpmCommand,
            args: ["--filter", "@neonflux/backend", "run", "check"],
            env: backendEnv,
        },
        { name: "bot", command: pnpmCommand, args: ["--filter", "@neonflux/bot", "run", "check"] },
        { name: "web", command: pnpmCommand, args: ["--filter", "@neonflux/web", "run", "check"] },
        { name: "lint", command: pnpmCommand, args: ["run", "lint"] },
        { name: "site", command: pnpmCommand, args: ["--filter", "@neonflux/site", "run", "check"] },
        { name: "contracts", command: pnpmCommand, args: ["--filter", "@neonflux/contracts", "run", "check"] },
    ],
    lanes,
    env,
)
const heavyFailed = heavyResults.filter((r) => r.code !== 0)
for (const item of heavyFailed) {
    console.error(`\n--- ${item.name} ---\n${item.output}`)
}
console.log(`Total check time: ${((performance.now() - started) / 1000).toFixed(1)}s`)
process.exit(heavyFailed.length ? 1 : 0)
