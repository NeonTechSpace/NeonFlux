// Runs a package's Node or tsx test suite with a host-aware file concurrency budget and largest-first file ordering so
// heavy test files start immediately instead of creating a straggler tail
import { spawnSync } from "node:child_process"
import { existsSync, statSync } from "node:fs"
import { join } from "node:path"
import { testWorkers } from "./workers.mjs"

const useTsx = process.argv[2] === "--tsx"
const rawArgs = process.argv.slice(useTsx ? 3 : 2)
const flags = []
const files = []
for (const arg of rawArgs) {
    if (arg.startsWith("-")) flags.push(arg)
    else files.push(arg)
}
const sizeOf = (file) => {
    try {
        return statSync(file).size
    } catch {
        return 0
    }
}
files.sort((a, b) => sizeOf(b) - sizeOf(a) || a.localeCompare(b))

const workers = String(testWorkers())
const tsxName = process.platform === "win32" ? "tsx.cmd" : "tsx"
const localTsx = join(process.cwd(), "node_modules", ".bin", tsxName)
const command = useTsx ? (existsSync(localTsx) ? localTsx : tsxName) : process.execPath
const result = spawnSync(command, ["--test", `--test-concurrency=${workers}`, ...flags, ...files], {
    stdio: "inherit",
    shell: useTsx && process.platform === "win32",
})
if (result.error) console.error(`Could not start tests: ${result.error.message}`)
process.exit(result.status ?? 1)
