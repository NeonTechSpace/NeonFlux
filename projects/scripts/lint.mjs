// The workspace lint: Oxlint with type-aware rules over every package alongside the repository's own scans in parallel.
// Threads scale with host cores via workers.mjs and stay capped for multi-agent work. Pass --only=bot, --only=workspace
// or --only=web to lint one partition, or omit it to run the full workspace lint and all repository scans
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { lintThreads } from "./workers.mjs"

const workspace = join(dirname(fileURLToPath(import.meta.url)), "..")

export const LINT_SCOPES = {
    all: {
        oxlintTargets: ["bot", "backend", "contracts", "web", "site", "scripts"],
        repoScans: true,
    },
    bot: {
        oxlintTargets: ["bot"],
        repoScans: false,
    },
    workspace: {
        oxlintTargets: ["backend", "contracts", "site", "scripts"],
        repoScans: true,
    },
    web: {
        oxlintTargets: ["web"],
        repoScans: false,
    },
}

const repoScanScripts = ["scripts/em-dashes.mjs", "scripts/doc-links.mjs", "scripts/repository-guide.mjs"]

/** Parses an optional --only=<scope> or --only <scope> flag, defaulting to all */
export function parseLintScope(argv = []) {
    let scope = "all"
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (arg.startsWith("--only=")) {
            scope = arg.slice("--only=".length)
        } else if (arg === "--only") {
            if (!argv[i + 1])
                throw new Error(`Missing scope after --only. Expected: ${Object.keys(LINT_SCOPES).join(", ")}`)
            scope = argv[++i]
        } else {
            throw new Error(`Unknown lint argument ${arg}`)
        }
    }
    if (!Object.hasOwn(LINT_SCOPES, scope)) {
        throw new Error(`Unknown lint scope ${scope}. Expected: ${Object.keys(LINT_SCOPES).join(", ")}`)
    }
    return scope
}

/** Plans the Oxlint and repository-scan commands for one lint scope */
export function planLintCommands(scope = "all", env = process.env, { workspaceDir = workspace } = {}) {
    if (!Object.hasOwn(LINT_SCOPES, scope)) {
        throw new Error(`Unknown lint scope ${scope}. Expected: ${Object.keys(LINT_SCOPES).join(", ")}`)
    }
    const config = LINT_SCOPES[scope]
    const threads = String(lintThreads(env))
    const oxlintName = process.platform === "win32" ? "oxlint.cmd" : "oxlint"
    const localOxlint = join(workspaceDir, "node_modules", ".bin", oxlintName)
    const oxlintCommand = existsSync(localOxlint) ? localOxlint : oxlintName

    const commands = [
        {
            command: oxlintCommand,
            args: ["-c", ".oxlintrc.json", `--threads=${threads}`, "--deny-warnings", ...config.oxlintTargets],
            options: {
                // oxlint-tsgolint checks types on Go threads, which --threads does not limit
                env: { ...env, GOMAXPROCS: env.GOMAXPROCS ?? threads },
                shell: process.platform === "win32",
            },
        },
    ]

    if (config.repoScans) {
        for (const script of repoScanScripts) {
            commands.push({
                command: process.execPath,
                args: [script, ".."],
                options: { env },
            })
        }
    }

    return commands
}

function runCommand(command, args, options = {}) {
    return new Promise((done) => {
        const chunks = []
        const child = spawn(command, args, { cwd: workspace, stdio: ["ignore", "pipe", "pipe"], ...options })
        child.stdout.on("data", (chunk) => chunks.push(chunk))
        child.stderr.on("data", (chunk) => chunks.push(chunk))
        child.on("error", (error) => done({ code: 1, output: `${error.message}\n` }))
        child.on("close", (code) => done({ code: code ?? 1, output: Buffer.concat(chunks).toString("utf8") }))
    })
}

async function main() {
    let scope
    try {
        scope = parseLintScope(process.argv.slice(2))
    } catch (error) {
        console.error(error.message)
        process.exit(1)
    }
    const commands = planLintCommands(scope, process.env)
    const results = await Promise.all(commands.map(({ command, args, options }) => runCommand(command, args, options)))
    for (const result of results) if (result.output) process.stdout.write(result.output)
    const failed = results.find((result) => result.code !== 0)
    if (failed) process.exit(failed.code)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await main()
}
