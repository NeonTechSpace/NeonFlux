// The workspace lint: Oxlint with type-aware rules over every package alongside the repository's own scans in parallel.
// Threads scale with host cores via workers.mjs and stay capped for multi-agent work
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { lintThreads } from "./workers.mjs"

const workspace = join(dirname(fileURLToPath(import.meta.url)), "..")
const threads = String(lintThreads())
const oxlintName = process.platform === "win32" ? "oxlint.cmd" : "oxlint"
const localOxlint = join(workspace, "node_modules", ".bin", oxlintName)
const oxlintCommand = existsSync(localOxlint) ? localOxlint : oxlintName

function runCommand(command, args, options = {}) {
    return new Promise((resolve) => {
        const chunks = []
        const child = spawn(command, args, { cwd: workspace, stdio: ["ignore", "pipe", "pipe"], ...options })
        child.stdout.on("data", (chunk) => chunks.push(chunk))
        child.stderr.on("data", (chunk) => chunks.push(chunk))
        child.on("error", (error) => resolve({ code: 1, output: `${error.message}\n` }))
        child.on("close", (code) => resolve({ code: code ?? 1, output: Buffer.concat(chunks).toString("utf8") }))
    })
}

const results = await Promise.all([
    runCommand(
        oxlintCommand,
        [
            "-c",
            ".oxlintrc.json",
            `--threads=${threads}`,
            "--deny-warnings",
            "bot",
            "backend",
            "contracts",
            "web",
            "site",
            "scripts",
        ],
        {
            // oxlint-tsgolint checks types on Go threads, which --threads does not limit
            env: { ...process.env, GOMAXPROCS: threads },
            shell: process.platform === "win32",
        },
    ),
    runCommand(process.execPath, ["scripts/em-dashes.mjs", ".."]),
    runCommand(process.execPath, ["scripts/doc-links.mjs", ".."]),
    runCommand(process.execPath, ["scripts/repository-guide.mjs", ".."]),
])

for (const result of results) if (result.output) process.stdout.write(result.output)
const failed = results.find((result) => result.code !== 0)
if (failed) process.exit(failed.code)
