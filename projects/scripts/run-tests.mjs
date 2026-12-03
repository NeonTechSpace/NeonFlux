// Runs a package's Node or tsx test suite with a host-aware concurrency budget, largest/priority-first ordering,
// optional native Node execution for pure-TS files in tsx suites, and static-checked worker sharding for clean files
// so independent files reuse one Node/Effect/JSDOM runtime without sharing stateful hooks or globals
import { spawn, spawnSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testWorkers } from "./workers.mjs"

// Bare mock.timers (imported from node:test) mutates process-wide timers, while <ctx>.mock.timers resets per test.
// Only backend/tests/backup-fixture.ts mutates process.env via installBackupEnv, while bot/tests/backup-fixture.ts is
// pure. adapter-fixture.ts sets one shared synthetic environment and restores per-test mocks via t.after, so clean
// adapter contract files shard together in a dedicated pool isolated from non-adapter tests
const nodeStatefulPattern =
    /\b(?:process\.env|globalThis\.|process\.exit|process\.on|setInterval|installBackupEnv|installEnv)\b|(?<![.\w$])mock\.timers\b|Object\.defineProperty\(\s*global(?:This)?\b|\b(?:spawn|execFile)(?:Sync)?\s*\(|^\s*(?:before|after|beforeEach|afterEach)\s*\(|\bfetch\s*=/m

const adapterFixturePattern = /\badapterFixture\b|adapter-fixture/

const tsxOnlyPattern = /\.tsx["']|\bJSDOM\b|@testing-library\/|\bregisterHooks\b|\bjsx\b/

const tsxStatefulPattern =
    /\b(?:process\.env|registerHooks|localStorage|sessionStorage)\b|(?<![.\w$])mock\.timers\b|delete\s+window\.|Object\.defineProperty\(\s*window\b/

/** Pure .ts tests in a tsx package need no JSX loader or JSDOM and run directly on native Node 26 */
export function isPureNodeTest(source) {
    return !tsxOnlyPattern.test(source)
}

/**
 * Classifies which isolated shard pool a test file may share, or null when it must run in its own process:
 * "default" for pure files with no process-global mutations, or "adapter" for pure adapter-fixture contract tests.
 */
export function shardGroupOf(source, { useTsx = false } = {}) {
    if (!useTsx) {
        if (nodeStatefulPattern.test(source)) return null
        return adapterFixturePattern.test(source) ? "adapter" : "default"
    }
    if (tsxStatefulPattern.test(source)) return null
    // Disallow top-level lifecycle hooks other than idempotent React Testing Library cleanup()
    const hooks = source.match(/^(?:before|after|beforeEach|afterEach)\(.*$/gm) ?? []
    for (const hook of hooks) {
        if (!/^afterEach\(\s*(?:cleanup|\(\)\s*=>\s*cleanup\(\))\s*\)\s*$/.test(hook.trim())) return null
    }
    // Disallow files that reference their local `dom.` variable inside any test() body
    const firstTest = source.search(/^\s*test\(/m)
    if (firstTest !== -1 && /\bdom\./.test(source.slice(firstTest))) return null
    return "default"
}

/** Whether a test file has no top-level mutable hooks or process-wide state so it can run in the default shard pool */
export function isSafeToShard(source, { useTsx = false } = {}) {
    return shardGroupOf(source, { useTsx }) === "default"
}

const matchesName = (file, set) => set.has(file) || set.has(basename(file))

/** Expands simple `<dir>/*.<ext>` patterns so direct non-shell spawns work across platforms */
export function expandFileArgs(entries, cwd = process.cwd()) {
    const out = []
    for (const entry of entries) {
        const star = entry.indexOf("*")
        if (star === -1) {
            out.push(entry)
            continue
        }
        const slash = entry.lastIndexOf("/")
        const dir = slash === -1 ? "." : entry.slice(0, slash)
        const pattern = slash === -1 ? entry : entry.slice(slash + 1)
        const regex = new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`)
        const fullDir = join(cwd, dir)
        if (!existsSync(fullDir)) continue
        for (const name of readdirSync(fullDir).sort()) {
            if (regex.test(name)) out.push(dir === "." ? name : `${dir}/${name}`)
        }
    }
    return out
}

/**
 * Plans isolated, native-node and sharded test batches with priority and largest-first ordering.
 * Every non-excluded input file appears in exactly one batch.
 */
export function planTestBatches(
    files,
    {
        useTsx = false,
        shard = false,
        autoNative = false,
        workers = 1,
        isolate = [],
        priority = [],
        exclude = [],
        sizeOf = (file) => {
            try {
                return statSync(file).size
            } catch {
                return 0
            }
        },
        readSource = (file) => {
            try {
                return readFileSync(file, "utf8")
            } catch {
                return ""
            }
        },
    } = {},
) {
    const excludeSet = new Set(exclude)
    const isolateSet = new Set(isolate)
    const prioritySet = new Set(priority)
    const included = files.filter((file) => !matchesName(file, excludeSet))
    const rank = (file) => (matchesName(file, prioritySet) ? 1 : 0)
    const compareFiles = (a, b) => rank(b) - rank(a) || sizeOf(b) - sizeOf(a) || a.localeCompare(b)

    if (!shard && !autoNative) {
        const sorted = [...included].sort(compareFiles)
        return sorted.length ? [{ kind: "single-runner", runner: useTsx ? "tsx" : "node", files: sorted }] : []
    }

    const nativeFiles = []
    const isolatedFiles = []
    const shardPools = new Map()

    for (const file of included) {
        const source = readSource(file)
        if (useTsx && autoNative && isPureNodeTest(source)) {
            nativeFiles.push(file)
            continue
        }
        const pool =
            !shard || matchesName(file, isolateSet) || matchesName(file, prioritySet)
                ? null
                : shardGroupOf(source, { useTsx })
        if (!pool) {
            isolatedFiles.push(file)
            continue
        }
        const poolFiles = shardPools.get(pool) ?? []
        poolFiles.push(file)
        shardPools.set(pool, poolFiles)
    }

    nativeFiles.sort(compareFiles)
    isolatedFiles.sort(compareFiles)
    for (const poolFiles of shardPools.values()) poolFiles.sort(compareFiles)

    const runner = useTsx ? "tsx" : "node"
    const priorityBatches = []
    const regularBatches = []

    for (const file of isolatedFiles) {
        const item = { kind: "isolated", runner, files: [file], weight: sizeOf(file) }
        if (matchesName(file, prioritySet)) priorityBatches.push(item)
        else regularBatches.push(item)
    }

    // Balance each shard pool's files independently with greedy LPT so adapter-fixture shards stay isolated from
    // non-adapter shards and every shard finishes near the same time
    for (const poolFiles of shardPools.values()) {
        if (poolFiles.length === 0) continue
        const shardCount = Math.min(Math.max(1, workers), Math.max(1, Math.ceil(poolFiles.length / 4)))
        const buckets = Array.from({ length: shardCount }, () => ({ bytes: 0, files: [] }))
        for (const file of poolFiles) {
            buckets.sort((a, b) => a.bytes - b.bytes)
            buckets[0].files.push(file)
            buckets[0].bytes += sizeOf(file)
        }
        for (const bucket of buckets) {
            if (bucket.files.length === 1) {
                regularBatches.push({ kind: "isolated", runner, files: bucket.files, weight: bucket.bytes })
            } else if (bucket.files.length > 1) {
                regularBatches.push({ kind: "shard", runner, files: bucket.files, weight: bucket.bytes })
            }
        }
    }

    // Order heavy isolated files and heavy shards together (largest-first) so big files never sit behind tiny shards
    regularBatches.sort((a, b) => b.weight - a.weight || a.files[0].localeCompare(b.files[0]))

    const batches = [
        ...priorityBatches.map(({ kind, runner: r, files: f }) => ({ kind, runner: r, files: f })),
        ...regularBatches.map(({ kind, runner: r, files: f }) => ({ kind, runner: r, files: f })),
    ]

    if (nativeFiles.length > 0) {
        batches.push({ kind: "native", runner: "node", files: nativeFiles })
    }

    return batches
}

function parseCli(argv) {
    let useTsx = false
    let shard = false
    let autoNative = false
    const isolate = []
    const priority = []
    const exclude = []
    const flags = []
    const files = []
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (arg === "--tsx") useTsx = true
        else if (arg === "--shard") shard = true
        else if (arg === "--auto-native") autoNative = true
        else if (arg === "--isolate" && argv[i + 1]) isolate.push(argv[++i])
        else if (arg === "--priority" && argv[i + 1]) priority.push(argv[++i])
        else if (arg === "--exclude" && argv[i + 1]) exclude.push(argv[++i])
        else if (arg.startsWith("-")) flags.push(arg)
        else files.push(arg)
    }
    return { useTsx, shard, autoNative, isolate, priority, exclude, flags, files }
}

function runChild(command, args, { shell = false } = {}) {
    return new Promise((done) => {
        const chunks = []
        const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], shell })
        child.stdout.on("data", (chunk) => chunks.push(chunk))
        child.stderr.on("data", (chunk) => chunks.push(chunk))
        child.on("error", (error) => done({ code: 1, output: `Could not start tests: ${error.message}\n` }))
        child.on("close", (code) => done({ code: code ?? 1, output: Buffer.concat(chunks).toString("utf8") }))
    })
}

async function main() {
    const cli = parseCli(process.argv.slice(2))
    const expanded = expandFileArgs(cli.files)
    const workers = testWorkers()
    const tsxName = process.platform === "win32" ? "tsx.cmd" : "tsx"
    const localTsx = join(process.cwd(), "node_modules", ".bin", tsxName)
    const tsxCommand = existsSync(localTsx) ? localTsx : tsxName
    const commandFor = (runner) => (runner === "tsx" ? tsxCommand : process.execPath)

    const batches = planTestBatches(expanded, {
        useTsx: cli.useTsx,
        shard: cli.shard,
        autoNative: cli.autoNative,
        workers,
        isolate: cli.isolate,
        priority: cli.priority,
        exclude: cli.exclude,
    })

    if (batches.length === 0) process.exit(0)

    if (batches.length === 1 && batches[0].kind === "single-runner") {
        const batch = batches[0]
        const result = spawnSync(
            commandFor(batch.runner),
            ["--test", `--test-concurrency=${workers}`, ...cli.flags, ...batch.files],
            { stdio: "inherit", shell: batch.runner === "tsx" && process.platform === "win32" },
        )
        if (result.error) console.error(`Could not start tests: ${result.error.message}`)
        process.exit(result.status ?? 1)
    }

    const queue = [...batches]
    const failures = []
    const worker = async () => {
        while (queue.length > 0) {
            const batch = queue.shift()
            if (!batch) return
            const args =
                batch.kind === "shard"
                    ? ["--test", "--test-isolation=none", "--test-concurrency=1", ...cli.flags, ...batch.files]
                    : batch.kind === "native"
                      ? [
                            "--test",
                            `--test-concurrency=${Math.min(2, workers, batch.files.length)}`,
                            ...cli.flags,
                            ...batch.files,
                        ]
                      : ["--test", ...cli.flags, ...batch.files]
            const result = await runChild(commandFor(batch.runner), args, {
                shell: batch.runner === "tsx" && process.platform === "win32",
            })
            if (result.code !== 0) failures.push({ batch, ...result })
        }
    }

    await Promise.all(Array.from({ length: Math.min(workers, batches.length) }, worker))
    for (const failure of failures) {
        process.stderr.write(`\n--- Failed test batch (${failure.batch.files.join(", ")}) ---\n${failure.output}`)
    }
    if (failures.length > 0) process.exit(1)
    const count = batches.reduce((sum, batch) => sum + batch.files.length, 0)
    console.log(`Passed ${count} test files across ${batches.length} batches`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await main()
}
