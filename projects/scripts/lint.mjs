// The workspace lint: Oxlint with type-aware rules over every package, then the repository's own scans in parallel.
// Threads scale with host cores via workers.mjs and stay capped for multi-agent work
import { spawn, spawnSync } from "node:child_process"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { lintThreads } from "./workers.mjs"

const workspace = join(dirname(fileURLToPath(import.meta.url)), "..")
const threads = String(lintThreads())
const lintResult = spawnSync(
    "oxlint",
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
        cwd: workspace,
        stdio: "inherit",
        // oxlint-tsgolint checks types on Go threads, which --threads does not limit
        env: { ...process.env, GOMAXPROCS: threads },
        shell: process.platform === "win32",
    },
)
if (lintResult.status !== 0) process.exit(lintResult.status ?? 1)

function runScript(script) {
    return new Promise((resolve) => {
        const chunks = []
        const child = spawn(process.execPath, [script, ".."], { cwd: workspace, stdio: ["ignore", "pipe", "pipe"] })
        child.stdout.on("data", (chunk) => chunks.push(chunk))
        child.stderr.on("data", (chunk) => chunks.push(chunk))
        child.on("close", (code) => resolve({ code: code ?? 1, output: Buffer.concat(chunks).toString("utf8") }))
    })
}

const scans = await Promise.all([
    runScript("scripts/em-dashes.mjs"),
    runScript("scripts/doc-links.mjs"),
    runScript("scripts/repository-guide.mjs"),
])
for (const scan of scans) if (scan.output) process.stdout.write(scan.output)
const failed = scans.find((scan) => scan.code !== 0)
if (failed) process.exit(failed.code)
