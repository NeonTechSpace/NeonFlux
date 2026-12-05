// Runs Prettier across four disjoint workspace buckets in parallel with per-bucket caches.
// Uses content cache strategy on CI (fresh checkouts reset mtimes) and metadata locally.
// Usage: node scripts/format.mjs [--check | --write] (defaults to --check)
import { spawn } from "node:child_process"
import { existsSync, readdirSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const workspace = join(dirname(fileURLToPath(import.meta.url)), "..")

const SKIPPED_TOP_LEVEL = new Set(["node_modules", ".git"])
const NAMED_BUCKETS = [
    { name: "backend", entries: ["backend"] },
    { name: "bot", entries: ["bot"] },
    { name: "web-site", entries: ["web", "site"] },
]
const ASSIGNED_ENTRIES = new Set(NAMED_BUCKETS.flatMap((bucket) => bucket.entries))

export const FORMAT_BUCKET_NAMES = [...NAMED_BUCKETS.map((bucket) => bucket.name), "workspace"]

/** Parses optional --check or --write mode flags, defaulting to check */
export function parseFormatArgs(argv = []) {
    let mode
    for (const arg of argv) {
        if (arg === "--check") {
            if (mode && mode !== "check") throw new Error("Use either --check or --write, not both")
            mode = "check"
        } else if (arg === "--write") {
            if (mode && mode !== "write") throw new Error("Use either --check or --write, not both")
            mode = "write"
        } else {
            throw new Error(`Unknown format argument ${arg}. Expected: --check or --write`)
        }
    }
    return mode ?? "check"
}

/** Partitions every top-level entry of projects/ into four disjoint Prettier buckets with isolated cache files */
export function planFormatBuckets(workspaceDir = workspace) {
    const entries = readdirSync(workspaceDir)
        .filter((entry) => !SKIPPED_TOP_LEVEL.has(entry))
        .sort((a, b) => a.localeCompare(b))
    const entrySet = new Set(entries)
    const buckets = []

    for (const bucket of NAMED_BUCKETS) {
        const targets = bucket.entries.filter((entry) => entrySet.has(entry))
        if (targets.length > 0) {
            buckets.push({
                name: bucket.name,
                targets,
                cacheLocation: `node_modules/.cache/prettier/.${bucket.name}-cache`,
            })
        }
    }

    const rest = entries.filter((entry) => !ASSIGNED_ENTRIES.has(entry))
    if (rest.length > 0) {
        buckets.push({
            name: "workspace",
            targets: rest,
            cacheLocation: "node_modules/.cache/prettier/.workspace-cache",
        })
    }

    return buckets
}

/** Plans the parallel Prettier commands for check or write mode */
export function planFormatCommands(mode = "check", env = process.env, { workspaceDir = workspace } = {}) {
    if (mode !== "check" && mode !== "write") {
        throw new Error(`Unknown format mode ${mode}. Expected: check or write`)
    }
    const prettierName = process.platform === "win32" ? "prettier.cmd" : "prettier"
    const localPrettier = join(workspaceDir, "node_modules", ".bin", prettierName)
    const command = existsSync(localPrettier) ? localPrettier : prettierName
    const strategy = env.CI ? "content" : "metadata"
    const modeFlag = mode === "write" ? "--write" : "--check"

    return planFormatBuckets(workspaceDir).map((bucket) => ({
        name: bucket.name,
        command,
        args: [
            "--cache",
            "--cache-location",
            bucket.cacheLocation,
            "--cache-strategy",
            strategy,
            "--ignore-unknown",
            "--no-error-on-unmatched-pattern",
            modeFlag,
            ...bucket.targets,
        ],
        options: {
            cwd: workspaceDir,
            env,
            shell: process.platform === "win32",
        },
    }))
}

function runCommand(item) {
    return new Promise((done) => {
        const chunks = []
        const child = spawn(item.command, item.args, {
            stdio: ["ignore", "pipe", "pipe"],
            ...item.options,
        })
        child.stdout.on("data", (chunk) => chunks.push(chunk))
        child.stderr.on("data", (chunk) => chunks.push(chunk))
        child.on("error", (error) => done({ name: item.name, code: 1, output: `${error.message}\n` }))
        child.on("close", (code) =>
            done({ name: item.name, code: code ?? 1, output: Buffer.concat(chunks).toString("utf8") }),
        )
    })
}

async function main() {
    let mode
    try {
        mode = parseFormatArgs(process.argv.slice(2))
    } catch (error) {
        console.error(error.message)
        process.exit(1)
    }
    const commands = planFormatCommands(mode, process.env)
    const results = await Promise.all(commands.map(runCommand))
    const failed = results.filter((result) => result.code !== 0)
    if (failed.length > 0) {
        for (const result of failed) {
            if (result.output) process.stderr.write(result.output)
        }
        process.exit(failed[0].code)
    }
    if (mode === "write") {
        for (const result of results) if (result.output) process.stdout.write(result.output)
    } else {
        console.log(`All matched files use Prettier code style (${results.length} buckets)`)
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await main()
}
