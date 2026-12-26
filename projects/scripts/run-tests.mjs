// Runs a package's Node or tsx test suite with a host-aware concurrency budget, largest/priority-first ordering,
// optional native Node execution for pure-TS files in tsx suites, and static-checked worker sharding for clean files
// so independent files reuse one Node/Effect/JSDOM runtime without sharing stateful hooks or globals
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs"
import { basename, dirname, join, relative, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { testWorkers } from "./workers.mjs"

const TIMINGS_KEY = Symbol.for("neonflux.testTimings")
const TIMINGS_PREFIX = "__NEONFLUX_TIMINGS__ "
const DEFAULT_HEAVY_ISOLATED_MS = 10_000
const TARGET_SHARD_MS = 12_000

/** Dual-mode node:test reporter that emits per-file duration totals for run-tests.mjs scheduling */
export default async function* timingReporter(source) {
    const totals = Object.create(null)
    for await (const event of source) {
        if (
            (event.type === "test:pass" || event.type === "test:fail") &&
            event.data.nesting === 0 &&
            event.data.file &&
            !event.data.file.endsWith("/test-env.ts") &&
            !event.data.file.endsWith("\\test-env.ts")
        ) {
            totals[event.data.file] = (totals[event.data.file] ?? 0) + (event.data.details?.duration_ms ?? 0)
        }
    }
    const scoped = globalThis[TIMINGS_KEY]
    if (scoped && typeof scoped === "object") {
        for (const [file, ms] of Object.entries(scoped)) {
            if (typeof ms === "number" && Number.isFinite(ms)) totals[file] = (totals[file] ?? 0) + ms
        }
    }
    yield `${TIMINGS_PREFIX}${JSON.stringify(totals)}\n`
}

function normalizeFileKey(file, cwd) {
    const rel = relative(cwd, resolve(cwd, file))
    return rel.replaceAll("\\", "/")
}

/** Extracts and strips __NEONFLUX_TIMINGS__ lines from child output */
export function extractTimings(rawOutput, cwd = process.cwd()) {
    const timings = Object.create(null)
    const kept = []
    for (const line of rawOutput.split("\n")) {
        const trimmed = line.replace(/\r$/, "")
        if (trimmed.startsWith(TIMINGS_PREFIX)) {
            try {
                const parsed = JSON.parse(trimmed.slice(TIMINGS_PREFIX.length))
                if (parsed && typeof parsed === "object") {
                    for (const [file, ms] of Object.entries(parsed)) {
                        if (typeof ms === "number" && Number.isFinite(ms) && ms >= 0) {
                            timings[normalizeFileKey(file, cwd)] = Math.max(10, Math.round(ms))
                        }
                    }
                }
            } catch {
                // Ignore malformed timing trailer
            }
            continue
        }
        kept.push(line)
    }
    return { output: kept.join("\n"), timings: { ...timings } }
}

function readTimingsCache(cachePath) {
    try {
        const parsed = JSON.parse(readFileSync(cachePath, "utf8"))
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
        const clean = Object.create(null)
        for (const [key, value] of Object.entries(parsed)) {
            if (typeof value === "number" && Number.isFinite(value) && value > 0) clean[key] = value
        }
        return clean
    } catch {
        return {}
    }
}

function writeTimingsCache(cachePath, updates) {
    if (Object.keys(updates).length === 0) return
    try {
        mkdirSync(dirname(cachePath), { recursive: true })
        const merged = { ...readTimingsCache(cachePath), ...updates }
        const tmp = `${cachePath}.${process.pid}.tmp`
        writeFileSync(tmp, `${JSON.stringify(merged, null, 2)}\n`, "utf8")
        renameSync(tmp, cachePath)
    } catch {
        // Timing cache is purely an optimization and must never fail tests
    }
}

// Bare mock.* (imported from node:test) mutates process-wide timers or methods, while <ctx>.mock.* resets per test.
// Local node:http/https servers leave undici keep-alive sockets and timers on the shared event loop that can race with
// another file's fake timers. Only backend/tests/backup-fixture.ts mutates process.env via installBackupEnv, while
// bot/tests/backup-fixture.ts is pure. adapter-fixture.ts sets one shared synthetic environment and restores per-test
// mocks via t.after, so clean adapter contract files shard together in a dedicated pool isolated from non-adapter
// tests. test-env.ts helpers (scopedTest, withTestEnv, setTestEnv) snapshot and restore process.env and per-test mocks
// within each TestContext
const nodeStatefulPattern =
    /\b(?:process\.env|globalThis\.|process\.exit|process\.on|setInterval|installBackupEnv|installEnv)\b|(?<![.\w$])mock\.(?:timers|method|getter|setter|restoreAll)\b|Object\.defineProperty\(\s*global(?:This)?\b|\b(?:spawn|execFile)(?:Sync)?\s*\(|["']node:https?["']|^\s*(?:before|after|beforeEach|afterEach)\s*\(|(?<!\b(?:const|let|var|typeof)\s+)\bfetch\s*=(?!=)/m

const adapterFixturePattern = /\badapterFixture\b|adapter-fixture/

const tsxOnlyPattern = /\.tsx["']|play-harness|\bJSDOM\b|@testing-library\/|\bregisterHooks\b|\bjsx\b/

const tsxStatefulPattern =
    /\b(?:process\.env|registerHooks|localStorage|sessionStorage)\b|(?<![.\w$])mock\.(?:timers|method|getter|setter|restoreAll)\b|delete\s+window\.|Object\.defineProperty\(\s*window\b/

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
        if (/\bsetTestEnv\s*\(/.test(source) && !/\bscopedTest\s*\(/.test(source)) return null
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
        timings = {},
        heavyIsolatedMs = DEFAULT_HEAVY_ISOLATED_MS,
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
    const timingOf = (file) => {
        const direct = timings[file] ?? timings[basename(file)]
        return typeof direct === "number" && Number.isFinite(direct) && direct > 0 ? direct : undefined
    }
    const ratios = []
    for (const file of included) {
        const ms = timingOf(file)
        const bytes = sizeOf(file)
        if (ms !== undefined && bytes > 0) ratios.push(ms / bytes)
    }
    const hasTimings = included.some((file) => timingOf(file) !== undefined)
    ratios.sort((a, b) => a - b)
    const medianMsPerByte = ratios.length > 0 ? ratios[Math.floor(ratios.length / 2)] : 0.05
    const weightOf = (file) => {
        if (!hasTimings) return sizeOf(file)
        const ms = timingOf(file)
        return ms !== undefined ? ms : Math.max(10, Math.round(sizeOf(file) * medianMsPerByte))
    }
    const rank = (file) => (matchesName(file, prioritySet) ? 1 : 0)
    const compareFiles = (a, b) => rank(b) - rank(a) || weightOf(b) - weightOf(a) || a.localeCompare(b)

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
        const knownMs = timingOf(file)
        const isHeavyFile = knownMs !== undefined && knownMs >= heavyIsolatedMs
        const pool =
            !shard || matchesName(file, isolateSet) || matchesName(file, prioritySet) || isHeavyFile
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
        const item = { kind: "isolated", runner, files: [file], weight: weightOf(file) }
        if (matchesName(file, prioritySet)) priorityBatches.push(item)
        else regularBatches.push(item)
    }

    // Balance each shard pool's files independently with greedy LPT so adapter-fixture shards stay isolated from
    // non-adapter shards and every shard finishes near the same time
    for (const poolFiles of shardPools.values()) {
        if (poolFiles.length === 0) continue
        const maxByFiles = Math.max(1, Math.ceil(poolFiles.length / 4))
        let shardCount
        if (hasTimings) {
            const poolWeight = poolFiles.reduce((sum, file) => sum + weightOf(file), 0)
            const desired = Math.max(1, Math.ceil(poolWeight / TARGET_SHARD_MS))
            shardCount = Math.min(
                Math.max(1, workers * 2),
                maxByFiles,
                Math.max(Math.min(Math.max(1, workers), maxByFiles), desired),
            )
        } else if (poolFiles.length > workers * 6) {
            shardCount = Math.min(Math.max(1, workers * 2), Math.max(1, Math.ceil(poolFiles.length / 5)))
        } else {
            shardCount = Math.min(Math.max(1, workers), maxByFiles)
        }
        const buckets = Array.from({ length: shardCount }, () => ({ weight: 0, files: [] }))
        for (const file of poolFiles) {
            buckets.sort((a, b) => a.weight - b.weight)
            buckets[0].files.push(file)
            buckets[0].weight += weightOf(file)
        }
        for (const bucket of buckets) {
            if (bucket.files.length === 1) {
                regularBatches.push({ kind: "isolated", runner, files: bucket.files, weight: bucket.weight })
            } else if (bucket.files.length > 1) {
                regularBatches.push({ kind: "shard", runner, files: bucket.files, weight: bucket.weight })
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

/** The memory one test process may use for its values, and how long one batch may run. Both are far above what any batch needs */
const TEST_HEAP_MB = 3072
export const BATCH_LIMIT_MS = 5 * 60 * 1000

/** The options every test process starts with. Tests that render pages also load what keeps a failed comparison of elements small */
export function testNodeOptions(cwd, useTsx, inherited = process.env.NODE_OPTIONS) {
    const guard = join(cwd, "tests", "assert-elements.mjs")
    return [
        inherited,
        `--max-old-space-size=${TEST_HEAP_MB}`,
        ...(useTsx && existsSync(guard) ? [`--import=${pathToFileURL(guard).href}`] : []),
    ]
        .filter(Boolean)
        .join(" ")
}

const running = new Set()
/** Ends a process with everything it started, since a test that never returns keeps its parent waiting and outlives it */
function endTree(child) {
    try {
        if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"])
        else process.kill(-child.pid, "SIGKILL")
    } catch {
        child.kill("SIGKILL")
    }
}

export function runChild(
    command,
    args,
    { shell = false, limitMs = BATCH_LIMIT_MS, env = process.env, inherit = false } = {},
) {
    return new Promise((done) => {
        const chunks = []
        const child = spawn(command, args, {
            stdio: ["ignore", inherit ? "inherit" : "pipe", inherit ? "inherit" : "pipe"],
            shell,
            env,
            detached: process.platform !== "win32",
        })
        running.add(child)
        const timer = setTimeout(() => {
            chunks.push(Buffer.from(`\nEnded after ${limitMs / 1000} seconds without a result\n`))
            if (inherit) console.error(`Ended after ${limitMs / 1000} seconds without a result`)
            endTree(child)
        }, limitMs)
        const finish = (result) => {
            clearTimeout(timer)
            running.delete(child)
            done(result)
        }
        child.stdout?.on("data", (chunk) => chunks.push(chunk))
        child.stderr?.on("data", (chunk) => chunks.push(chunk))
        child.on("error", (error) => finish({ code: 1, output: `Could not start tests: ${error.message}\n` }))
        child.on("close", (code) => finish({ code: code ?? 1, output: Buffer.concat(chunks).toString("utf8") }))
    })
}

async function main() {
    // Batches run in groups of their own, so a stopped run has to end them itself
    process.on("exit", () => running.forEach(endTree))
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(130))
    const cli = parseCli(process.argv.slice(2))
    const expanded = cli.files.flatMap((pattern) => {
        const matches = expandFileArgs([pattern])
        if (!matches.length) {
            console.error(`No test files matched ${pattern}`)
            process.exit(1)
        }
        return matches
    })
    const workers = testWorkers()
    const cwd = process.cwd()
    const tsxName = process.platform === "win32" ? "tsx.cmd" : "tsx"
    const localTsx = join(cwd, "node_modules", ".bin", tsxName)
    const tsxCommand = existsSync(localTsx) ? localTsx : tsxName
    const commandFor = (runner) => (runner === "tsx" ? tsxCommand : process.execPath)
    const env = { ...process.env, NODE_OPTIONS: testNodeOptions(cwd, cli.useTsx) }
    const timingsCachePath = join(cwd, "node_modules", ".cache", "neonflux-test-timings.json")
    const cachedTimings = readTimingsCache(timingsCachePath)

    const batches = planTestBatches(expanded, {
        useTsx: cli.useTsx,
        shard: cli.shard,
        autoNative: cli.autoNative,
        workers,
        isolate: cli.isolate,
        priority: cli.priority,
        exclude: cli.exclude,
        timings: cachedTimings,
    })

    if (!batches.some((batch) => batch.files.length > 0)) {
        console.error("No test files selected")
        process.exit(1)
    }

    if (batches.length === 1 && batches[0].kind === "single-runner") {
        const batch = batches[0]
        const result = await runChild(
            commandFor(batch.runner),
            ["--test", `--test-concurrency=${workers}`, ...cli.flags, ...batch.files],
            { inherit: true, env, shell: batch.runner === "tsx" && process.platform === "win32" },
        )
        if (result.output) console.error(result.output.trim())
        process.exit(result.code)
    }

    const hasCustomReporter = cli.flags.some((flag) => flag.startsWith("--test-reporter"))
    const reporterFlags = hasCustomReporter
        ? []
        : [
              "--test-reporter=spec",
              "--test-reporter-destination=stdout",
              `--test-reporter=${pathToFileURL(fileURLToPath(import.meta.url)).href}`,
              "--test-reporter-destination=stdout",
          ]
    const queue = [...batches]
    const failures = []
    const observedTimings = Object.create(null)
    const worker = async () => {
        while (queue.length > 0) {
            const batch = queue.shift()
            if (!batch) return
            const args =
                batch.kind === "shard"
                    ? [
                          "--test",
                          "--test-isolation=none",
                          "--test-concurrency=1",
                          ...reporterFlags,
                          ...cli.flags,
                          ...batch.files,
                      ]
                    : batch.kind === "native"
                      ? [
                            "--test",
                            `--test-concurrency=${Math.min(2, workers, batch.files.length)}`,
                            ...reporterFlags,
                            ...cli.flags,
                            ...batch.files,
                        ]
                      : ["--test", ...cli.flags, ...batch.files]
            const startedAt = performance.now()
            const rawResult = await runChild(commandFor(batch.runner), args, {
                env,
                shell: batch.runner === "tsx" && process.platform === "win32",
            })
            const elapsedMs = Math.max(10, Math.round(performance.now() - startedAt))
            const { output, timings } = extractTimings(rawResult.output, cwd)
            if (rawResult.code !== 0) {
                failures.push({ batch, code: rawResult.code, output })
            } else if (batch.files.length === 1) {
                observedTimings[normalizeFileKey(batch.files[0], cwd)] = elapsedMs
            } else {
                Object.assign(observedTimings, timings)
            }
        }
    }

    await Promise.all(Array.from({ length: Math.min(workers, batches.length) }, worker))
    for (const failure of failures) {
        // A pipe takes long output in parts, and leaving before the last one would hide which test failed
        await new Promise((done) =>
            process.stderr.write(
                `\n--- Failed test batch (${failure.batch.files.join(", ")}) ---\n${failure.output}`,
                done,
            ),
        )
    }
    if (failures.length > 0) process.exit(1)
    writeTimingsCache(timingsCachePath, observedTimings)
    const count = batches.reduce((sum, batch) => sum + batch.files.length, 0)
    console.log(`Passed ${count} test files across ${batches.length} batches`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await main()
}
