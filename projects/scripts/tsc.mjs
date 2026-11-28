// Runs the local package's TypeScript compiler with a polite Go thread budget instead of --singleThreaded
import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { tscThreads } from "./workers.mjs"

const binName = process.platform === "win32" ? "tsc.cmd" : "tsc"
const localBin = join(process.cwd(), "node_modules", ".bin", binName)
const command = existsSync(localBin) ? localBin : binName
const result = spawnSync(command, process.argv.slice(2), {
    stdio: "inherit",
    shell: process.platform === "win32",
    env: { ...process.env, GOMAXPROCS: process.env.GOMAXPROCS ?? String(tscThreads()) },
})
if (result.error) console.error(`Could not start TypeScript: ${result.error.message}`)
process.exit(result.status ?? 1)
