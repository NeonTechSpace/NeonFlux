// Runs the workspace checks (full, --build-only, --changed or named groups) as one dependency-aware DAG within a polite
// host CPU budget. Independent checks overlap immediately without phase barriers or nested package-manager wrappers,
// and each step's output stays buffered so failures print cleanly without interleaved logs
import { execFileSync, spawn } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { hostBudget, positiveInt } from "./workers.mjs"

const workspace = join(dirname(fileURLToPath(import.meta.url)), "..")
const repoRoot = join(workspace, "..")

export const CHECK_GROUPS = ["backend", "bot", "web", "site", "contracts", "lint", "format", "scripts", "contributions"]
const CHECK_GROUP_SET = new Set(CHECK_GROUPS)

const BACKEND_PRIORITY_TESTS = [
    "backup-scale.test.ts",
    "verification.test.ts",
    "backup.test.ts",
    "milestones.test.ts",
    "backup-preview.test.ts",
    "cleanup.test.ts",
    "moderation.test.ts",
    "motion-screenshot-eval.test.ts",
    "events.test.ts",
    "temporary-roles.test.ts",
    "backup-contract.test.ts",
]
const BOT_PRIORITY_TESTS = ["backup.test.ts", "voice.test.ts", "server-runtime.test.ts", "cost.test.ts"]
const WEB_PRIORITY_TESTS = [
    "dashboard.test.ts",
    "log-settings.test.ts",
    "configuration-leaves.test.ts",
    "configuration-shared.test.ts",
]
const priorityFlags = (files) => files.flatMap((file) => ["--priority", file])

function binPath(dir, name) {
    const ext = process.platform === "win32" ? `${name}.cmd` : name
    const local = join(dir, "node_modules", ".bin", ext)
    return existsSync(local) ? local : ext
}

const clamp = (value, min, max) => Math.max(min, Math.min(max, value))

/**
 * Expands a scalable step's CPU-token share into idle slots without starving remaining non-descendant steps.
 * Always stays clamped within [baseNeed, min(free, cap, total)].
 */
export function expandStepNeed(baseNeed, total, allocation, cap = total) {
    const safeTotal = Math.max(1, total)
    const safeBase = clamp(baseNeed, 1, safeTotal)
    if (!allocation) return safeBase
    const clampedCap = clamp(cap, safeBase, safeTotal)
    const free = clamp(allocation.free ?? safeTotal, safeBase, safeTotal)
    const siblingDemand = Math.max(0, allocation.siblingDemand ?? 0)
    const spare = Math.max(0, free - siblingDemand)
    return Math.min(free, Math.max(safeBase, Math.min(spare, clampedCap)))
}

/** Parses check.mjs CLI flags (--build-only, --changed) and optional explicit group filters */
export function parseCheckArgs(argv = []) {
    let buildOnly = false
    let changed = false
    const groups = []
    let plan = false
    for (const arg of argv) {
        if (arg === "--plan") plan = true
        else if (arg === "--build-only") {
            buildOnly = true
        } else if (arg === "--changed") {
            changed = true
        } else if (arg.startsWith("-")) {
            throw new Error(`Unknown check option ${arg}. Expected: --build-only, --changed or group names`)
        } else if (CHECK_GROUP_SET.has(arg)) {
            if (!groups.includes(arg)) groups.push(arg)
        } else {
            throw new Error(`Unknown check group ${arg}. Groups: ${CHECK_GROUPS.join(", ")}`)
        }
    }
    if (buildOnly && (changed || groups.length > 0)) {
        throw new Error("Use --build-only without --changed or explicit group names")
    }
    if (changed && groups.length > 0) {
        throw new Error("Use --changed without explicit group names")
    }
    return { buildOnly, changed, groups, ...(plan ? { plan } : {}) }
}

/** Filters planned steps to the requested groups and prunes edges to unselected upstream steps */
export function filterStepsByGroups(steps, groups = []) {
    if (!groups || groups.length === 0) return steps
    for (const group of groups) {
        if (!CHECK_GROUP_SET.has(group)) {
            throw new Error(`Unknown check group ${group}. Groups: ${CHECK_GROUPS.join(", ")}`)
        }
    }
    const wanted = new Set(groups)
    const selected = steps.filter((step) => wanted.has(step.group))
    const selectedNames = new Set(selected.map((step) => step.name))
    return selected.map((step) => ({
        ...step,
        after: (step.after ?? []).filter((dep) => selectedNames.has(dep)),
    }))
}

/** Lists changed repository paths since the merge-base with main, uncommitted changes and untracked files */
export function changedFiles(root = repoRoot) {
    const read = (args) =>
        execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
            .split("\0")
            .filter(Boolean)
            .map((file) => file.replaceAll("\\", "/"))
    let from = "HEAD"
    for (const main of ["origin/main", "main"]) {
        try {
            const base = execFileSync("git", ["merge-base", "HEAD", main], {
                cwd: root,
                encoding: "utf8",
                stdio: ["ignore", "pipe", "pipe"],
            }).trim()
            if (base) {
                from = base
                break
            }
        } catch {
            // The next candidate, and finally HEAD, still covers uncommitted changes
        }
    }
    const names = new Set([
        ...(from === "HEAD" ? [] : read(["diff", "--name-only", "-z", from])),
        ...read(["diff", "--name-only", "-z", "HEAD"]),
        ...read(["ls-files", "--others", "--exclude-standard", "-z"]),
    ])
    return [...names]
}

const FULL_CHECK_CONFIG_PATTERN =
    /^projects\/(?:\.oxlintrc\.json|\.prettierrc\.json|\.prettierignore|\.node-version|package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$/

const sourceOf = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "")
const repositoryPath = (path) => relative(repoRoot, path).replaceAll("\\", "/")

/** The sources of other packages that the detector cases in scripts/evals.mjs run, with everything those import */
export function detectorSources() {
    const found = new Set()
    const visit = (file) => {
        for (const [, target] of sourceOf(file).matchAll(
            /^(?:import|export)\s(?!type\s)[^"']*?from\s+["']([^"']+)["']/gm,
        )) {
            const path = target.startsWith("@neonflux/contracts/")
                ? join(workspace, "contracts", "src", `${target.slice("@neonflux/contracts/".length)}.ts`)
                : target.startsWith(".")
                  ? resolve(dirname(file), target)
                  : undefined
            if (path === undefined || found.has(repositoryPath(path))) continue
            found.add(repositoryPath(path))
            visit(path)
        }
    }
    visit(join(workspace, "scripts", "evals.mjs"))
    return found
}

/** The sources whose lines the homepage quotes, as site/src/excerpts.js names them */
export const quotedSources = () =>
    new Set(
        [...sourceOf(join(workspace, "site", "src", "excerpts.js")).matchAll(/^\s*file: "([^"]+)"/gm)].map(
            ([, file]) => `projects/${file}`,
        ),
    )

/** Maps changed repository paths to affected check groups, falling back to full check on shared config changes */
export function changedGroups(files = changedFiles()) {
    if (files.length === 0) return []
    const groups = new Set(),
        detectors = detectorSources(),
        quoted = quotedSources()
    for (const rawFile of files) {
        const file = rawFile.replaceAll("\\", "/")
        if (
            FULL_CHECK_CONFIG_PATTERN.test(file) ||
            file.startsWith("projects/patches/") ||
            file.startsWith("projects/scripts/") ||
            file.startsWith(".github/workflows/")
        ) {
            return [...CHECK_GROUPS]
        }
        if (detectors.has(file)) groups.add("scripts")
        if (quoted.has(file)) groups.add("site")
        if (file.startsWith("projects/contracts/")) {
            for (const group of ["contracts", "backend", "bot", "web", "lint", "format"]) groups.add(group)
            continue
        }
        if (file.startsWith("projects/backend/")) {
            groups.add("backend")
            groups.add("lint")
            groups.add("format")
            if (
                file === "projects/backend/dashboard-contracts.d.ts" ||
                file === "projects/backend/verification-contracts.d.ts" ||
                file.startsWith("projects/backend/convex/")
            ) {
                groups.add("web")
            }
            continue
        }
        if (file.startsWith("projects/bot/")) {
            groups.add("bot")
            groups.add("lint")
            groups.add("format")
            if (file.startsWith("projects/bot/src/")) groups.add("backend")
            continue
        }
        if (file.startsWith("projects/web/")) {
            groups.add("web")
            groups.add("lint")
            groups.add("format")
            continue
        }
        if (file.startsWith("projects/site/")) {
            groups.add("site")
            groups.add("lint")
            groups.add("format")
            continue
        }
        if (file.startsWith("projects/evals/")) {
            groups.add("scripts")
            groups.add("format")
            continue
        }
        if (file.startsWith(".github/")) {
            groups.add("contributions")
            groups.add("lint")
            continue
        }
        if (file.startsWith("docs/") || file === "AGENTS.md") {
            groups.add("lint")
            continue
        }
        if (file.startsWith("projects/")) {
            groups.add("format")
            groups.add("lint")
            continue
        }
        groups.add("lint")
    }
    return CHECK_GROUPS.filter((group) => groups.has(group))
}

/**
 * Plans the workspace check DAG steps and CPU-token weights for a given host budget.
 * Every step weight and maxWeight is clamped to [1, budget] so small hosts never deadlock.
 */
export function planCheckSteps(
    budget,
    env = process.env,
    { buildOnly = false, groups = [], workspaceDir = workspace } = {},
) {
    const safeBudget = Math.max(1, budget)
    const cap = (n) => clamp(n, 1, safeBudget)
    const userTestConcurrency = positiveInt(env.NEONFLUX_TEST_CONCURRENCY)
    const userLintThreads = positiveInt(env.NEONFLUX_LINT_THREADS)
    const userTscThreads = positiveInt(env.NEONFLUX_TSC_THREADS)
    const userGomaxprocs = positiveInt(env.GOMAXPROCS)

    const webDir = join(workspaceDir, "web")
    const botDir = join(workspaceDir, "bot")
    const backendDir = join(workspaceDir, "backend")
    const contractsDir = join(workspaceDir, "contracts")
    const siteDir = join(workspaceDir, "site")

    const tscScaleEnvVars = userGomaxprocs ? ["NEONFLUX_TSC_THREADS"] : ["NEONFLUX_TSC_THREADS", "GOMAXPROCS"]
    const lintScaleEnvVars = userGomaxprocs ? ["NEONFLUX_LINT_THREADS"] : ["NEONFLUX_LINT_THREADS", "GOMAXPROCS"]

    const tscStepEnv = (threads) =>
        userTscThreads
            ? env
            : {
                  ...env,
                  NEONFLUX_TSC_THREADS: String(threads),
                  ...(userGomaxprocs ? {} : { GOMAXPROCS: String(threads) }),
              }
    const lintStepEnv = (threads) =>
        userLintThreads
            ? env
            : {
                  ...env,
                  NEONFLUX_LINT_THREADS: String(threads),
                  ...(userGomaxprocs ? {} : { GOMAXPROCS: String(threads) }),
              }
    const testStepEnv = (workers) =>
        userTestConcurrency ? env : { ...env, NEONFLUX_TEST_CONCURRENCY: String(workers) }

    const tscBaseThreads = cap(Math.min(2, userTscThreads ?? 2))
    const tscMaxWeight = userTscThreads ? undefined : cap(6)
    const tscEnv = tscStepEnv(tscBaseThreads)

    if (buildOnly) {
        return [
            {
                name: "bot:build",
                group: "bot",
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
                weight: tscBaseThreads,
                ...(tscMaxWeight !== undefined ? { maxWeight: tscMaxWeight, scaleEnvVars: tscScaleEnvVars } : {}),
                priority: 100,
                after: [],
            },
            {
                name: "web:build",
                group: "web",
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
                group: "site",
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
                group: "site",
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

    // Balance initial t=0 token weights so backend:test, bot:test, web:test, lint:bot and web:build all start
    // immediately on 13-token local hosts without starving bot:test or bottlenecking backend:test. Scalable steps
    // still expand into freed tokens during dispatch so late or filtered suites saturate spare polite capacity
    const lintBaseWeight = userLintThreads ? cap(userLintThreads) : cap(safeBudget >= 16 ? 3 : safeBudget >= 4 ? 2 : 1)
    const lintWebWeight = userLintThreads ? cap(userLintThreads) : cap(safeBudget >= 4 ? 2 : 1)
    const lintMaxWeight = userLintThreads ? undefined : cap(6)
    const webBuildWeight = cap(1)
    const formatWeight = cap(safeBudget >= 16 ? 2 : 1)
    const backendWorkers = userTestConcurrency
        ? cap(userTestConcurrency)
        : cap(
              safeBudget >= 16
                  ? Math.min(8, safeBudget - 10)
                  : safeBudget >= 13
                    ? 5
                    : safeBudget >= 10
                      ? 4
                      : Math.max(1, Math.floor(safeBudget / 3)),
          )
    const botWorkers = userTestConcurrency
        ? cap(userTestConcurrency)
        : cap(safeBudget >= 16 ? 4 : safeBudget >= 13 ? 3 : safeBudget >= 6 ? 2 : 1)
    const webWorkers = userTestConcurrency ? cap(userTestConcurrency) : cap(safeBudget >= 8 ? 2 : 1)
    const botTypecheckWeight = userTscThreads ? cap(userTscThreads) : cap(safeBudget >= 6 ? 2 : 1)

    const allSteps = [
        // Longest test suites start together at t=0 and scale worker concurrency as spare tokens open up
        {
            name: "backend:test",
            group: "backend",
            cwd: backendDir,
            command: process.execPath,
            args: ["../scripts/run-tests.mjs", "--shard", ...priorityFlags(BACKEND_PRIORITY_TESTS), "tests/*.test.ts"],
            env: testStepEnv(backendWorkers),
            weight: backendWorkers,
            ...(userTestConcurrency ? {} : { maxWeight: cap(10), scaleEnvVars: ["NEONFLUX_TEST_CONCURRENCY"] }),
            priority: 100,
            after: [],
        },
        {
            name: "bot:test",
            group: "bot",
            cwd: botDir,
            command: process.execPath,
            args: [
                "../scripts/run-tests.mjs",
                "--shard",
                "--exclude",
                "main.test.ts",
                ...priorityFlags(BOT_PRIORITY_TESTS),
                "tests/*.test.ts",
            ],
            env: testStepEnv(botWorkers),
            weight: botWorkers,
            ...(userTestConcurrency ? {} : { maxWeight: cap(10), scaleEnvVars: ["NEONFLUX_TEST_CONCURRENCY"] }),
            priority: 99,
            after: [],
        },
        // Sharded + native web test suite starts at t=0 and scales workers when spare tokens open up
        {
            name: "web:test",
            group: "web",
            cwd: webDir,
            command: process.execPath,
            args: [
                "../scripts/run-tests.mjs",
                "--tsx",
                "--auto-native",
                "--shard",
                "--exclude",
                "router.test.ts",
                ...priorityFlags(WEB_PRIORITY_TESTS),
                "tests/*.test.ts",
            ],
            env: testStepEnv(webWorkers),
            weight: webWorkers,
            ...(userTestConcurrency ? {} : { maxWeight: cap(6), scaleEnvVars: ["NEONFLUX_TEST_CONCURRENCY"] }),
            priority: 98,
            after: [],
        },
        // Bot lint partition runs ~35s and starts at t=0 alongside the three test suites
        {
            name: "lint:bot",
            group: "lint",
            cwd: workspaceDir,
            command: process.execPath,
            args: ["scripts/lint.mjs", "--only=bot"],
            env: lintStepEnv(lintBaseWeight),
            weight: lintBaseWeight,
            ...(lintMaxWeight !== undefined ? { maxWeight: lintMaxWeight, scaleEnvVars: lintScaleEnvVars } : {}),
            priority: 97,
            after: [],
        },
        {
            name: "web:build",
            group: "web",
            cwd: webDir,
            command: binPath(webDir, "vite"),
            args: ["build"],
            env,
            weight: webBuildWeight,
            priority: 96,
            after: [],
            shell: process.platform === "win32",
        },
        // Parallel 4-bucket Prettier starts right behind web:build and finishes in ~1.5s warm
        {
            name: "format:check",
            group: "format",
            cwd: workspaceDir,
            command: process.execPath,
            args: ["scripts/format.mjs", "--check"],
            env,
            weight: formatWeight,
            priority: 95,
            after: [],
        },
        // bot:typecheck covers src, tests and scripts via tsconfig.test.json, so emit skips redundant checking here
        {
            name: "bot:build",
            group: "bot",
            cwd: botDir,
            command: process.execPath,
            args: ["../scripts/tsc.mjs", "--project", "tsconfig.json", "--noCheck"],
            env: tscEnv,
            weight: cap(1),
            ...(tscMaxWeight !== undefined ? { maxWeight: tscMaxWeight, scaleEnvVars: tscScaleEnvVars } : {}),
            priority: 94,
            after: [],
        },
        {
            name: "lint:workspace",
            group: "lint",
            cwd: workspaceDir,
            command: process.execPath,
            args: ["scripts/lint.mjs", "--only=workspace"],
            env: lintStepEnv(lintBaseWeight),
            weight: lintBaseWeight,
            ...(lintMaxWeight !== undefined ? { maxWeight: lintMaxWeight, scaleEnvVars: lintScaleEnvVars } : {}),
            priority: 93,
            after: [],
        },
        // Heavy typecheck expands Go compiler threads up to 6 when tokens are free
        {
            name: "bot:typecheck",
            group: "bot",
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
            env: tscStepEnv(Math.max(tscBaseThreads, botTypecheckWeight)),
            weight: botTypecheckWeight,
            ...(tscMaxWeight !== undefined ? { maxWeight: tscMaxWeight, scaleEnvVars: tscScaleEnvVars } : {}),
            priority: 92,
            after: [],
        },
        // Only web lint reads routeTree.gen.ts from web:build
        {
            name: "lint:web",
            group: "lint",
            cwd: workspaceDir,
            command: process.execPath,
            args: ["scripts/lint.mjs", "--only=web"],
            env: lintStepEnv(lintWebWeight),
            weight: lintWebWeight,
            ...(lintMaxWeight !== undefined ? { maxWeight: lintMaxWeight, scaleEnvVars: lintScaleEnvVars } : {}),
            priority: 91,
            after: ["web:build"],
        },
        {
            name: "backend:typecheck",
            group: "backend",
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
            ...(tscMaxWeight !== undefined ? { maxWeight: tscMaxWeight, scaleEnvVars: tscScaleEnvVars } : {}),
            priority: 90,
            after: [],
        },
        {
            name: "web:typecheck",
            group: "web",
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
            ...(tscMaxWeight !== undefined ? { maxWeight: tscMaxWeight, scaleEnvVars: tscScaleEnvVars } : {}),
            priority: 89,
            after: ["web:build"],
        },
        // Public site build, search index and link/SEO tests
        {
            name: "site:build",
            group: "site",
            cwd: siteDir,
            command: binPath(siteDir, "astro"),
            args: ["build"],
            env,
            weight: cap(1),
            priority: 88,
            after: [],
            shell: process.platform === "win32",
        },
        // Fast workspace gates and post-build single-file checks fill freed single-token slots
        // The workspace invariants, such as a new Convex module that the generated code lacks or a wrong Node version. They belong to the
        // lint group, since nearly every change selects it
        {
            name: "doctor",
            group: "lint",
            cwd: workspaceDir,
            command: process.execPath,
            args: ["scripts/doctor.mjs"],
            env,
            weight: cap(1),
            priority: 87,
            after: [],
        },
        {
            name: "scripts:test",
            group: "scripts",
            cwd: workspaceDir,
            command: process.execPath,
            args: ["--test", `--test-concurrency=${cap(2)}`, "scripts/*.test.mjs"],
            env,
            weight: cap(1),
            priority: 87,
            after: [],
        },
        {
            name: "contributions:test",
            group: "contributions",
            cwd: workspaceDir,
            command: process.execPath,
            args: ["--test", "../.github/tests/*.test.mjs"],
            env,
            weight: cap(1),
            priority: 87,
            after: [],
        },
        {
            name: "contracts:typecheck",
            group: "contracts",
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
            ...(userTscThreads ? {} : { maxWeight: cap(4), scaleEnvVars: tscScaleEnvVars }),
            priority: 86,
            after: [],
        },
        {
            name: "bot:test:main",
            group: "bot",
            cwd: botDir,
            command: process.execPath,
            args: ["--test", "tests/main.test.ts"],
            env,
            weight: cap(1),
            priority: 85,
            after: ["bot:build"],
        },
        {
            name: "web:test:router",
            group: "web",
            cwd: webDir,
            command: binPath(webDir, "tsx"),
            args: ["--test", "tests/router.test.ts"],
            env,
            weight: cap(1),
            priority: 84,
            after: ["web:build"],
            shell: process.platform === "win32",
        },
        {
            name: "site:search",
            group: "site",
            cwd: siteDir,
            command: binPath(siteDir, "pagefind"),
            args: ["--site", "dist"],
            env,
            weight: cap(1),
            priority: 83,
            after: ["site:build"],
            shell: process.platform === "win32",
        },
        {
            name: "site:test",
            group: "site",
            cwd: siteDir,
            command: process.execPath,
            args: ["--test", `--test-concurrency=${cap(3)}`, "tests/*.test.mjs"],
            env,
            weight: cap(1),
            priority: 82,
            after: ["site:search"],
        },
    ]

    return filterStepsByGroups(allSteps, groups)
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

function scaleStepForDispatch(step, baseNeed, allocatedNeed) {
    if (allocatedNeed <= baseNeed) return step
    const scaledEnv =
        step.scaleEnvVars && step.scaleEnvVars.length > 0
            ? {
                  ...step.env,
                  ...Object.fromEntries(
                      step.scaleEnvVars.map((key) => [
                          key,
                          String(Math.max(positiveInt(step.env?.[key]) ?? 0, allocatedNeed)),
                      ]),
                  ),
              }
            : step.env
    return { ...step, weight: allocatedNeed, env: scaledEnv }
}

/**
 * Executes a dependency DAG under a strict CPU-token budget. Scalable steps dynamically expand into idle slots on
 * dispatch when remaining non-descendant steps have their base demand covered. Steps whose dependencies failed are
 * marked skipped.
 */
export async function runDag(steps, budget, executor = runStep, onFinish = () => {}) {
    const safeBudget = Math.max(1, budget)
    const remaining = new Map(steps.map((step) => [step.name, step]))
    const done = new Map()
    let used = 0
    const active = new Set()

    // Precompute transitive dependents so dispatch-time expansion never reserves slots for steps blocked on the active step
    const directDependents = new Map(steps.map((step) => [step.name, []]))
    for (const step of steps) {
        for (const dep of step.after ?? []) directDependents.get(dep)?.push(step.name)
    }
    const descendantsByName = new Map()
    const descendantsOf = (name, visiting = new Set()) => {
        const cached = descendantsByName.get(name)
        if (cached) return cached
        if (visiting.has(name)) return new Set()
        visiting.add(name)
        const found = new Set()
        for (const child of directDependents.get(name) ?? []) {
            found.add(child)
            for (const nested of descendantsOf(child, visiting)) found.add(nested)
        }
        visiting.delete(name)
        descendantsByName.set(name, found)
        return found
    }
    for (const step of steps) descendantsOf(step.name)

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
                const baseNeed = clamp(step.weight ?? 1, 1, safeBudget)
                const free = safeBudget - used
                if (baseNeed > free) continue
                const maxNeed = step.maxWeight === undefined ? baseNeed : clamp(step.maxWeight, baseNeed, safeBudget)
                let allocatedNeed = baseNeed
                if (maxNeed > baseNeed) {
                    const blockedOnSelf = descendantsOf(step.name)
                    let siblingDemand = 0
                    for (const other of remaining.values()) {
                        if (other.name === step.name || blockedOnSelf.has(other.name)) continue
                        siblingDemand += clamp(other.weight ?? 1, 1, safeBudget)
                    }
                    allocatedNeed = expandStepNeed(baseNeed, safeBudget, { free, siblingDemand }, maxNeed)
                }
                remaining.delete(step.name)
                used += allocatedNeed
                const dispatched = scaleStepForDispatch(step, baseNeed, allocatedNeed)
                const promise = Promise.resolve(executor(dispatched)).then((result) => {
                    used -= allocatedNeed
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
    let parsed
    try {
        parsed = parseCheckArgs(process.argv.slice(2))
    } catch (error) {
        console.error(error.message)
        process.exit(1)
    }
    const files = parsed.changed ? changedFiles() : []
    const groups = parsed.changed ? changedGroups(files) : parsed.groups
    if (parsed.changed) {
        if (groups.length === 0) {
            console.log("No changed files to check")
            process.exit(0)
        }
        console.log(`Changed groups: ${groups.join(", ")}`)
    }
    const budget = hostBudget(process.env)
    const steps =
        files.length && files.every((file) => file === "AGENTS.md" || file.startsWith("docs/"))
            ? ["em-dashes", "doc-links", "repository-guide"].map((name) => ({
                  name,
                  command: process.execPath,
                  args: [`scripts/${name}.mjs`, ".."],
                  cwd: workspace,
                  env: process.env,
                  weight: 1,
                  after: [],
              }))
            : planCheckSteps(budget, process.env, { buildOnly: parsed.buildOnly, groups })
    if (parsed.plan) {
        for (const file of files) console.log(`${file} → ${changedGroups([file]).join(", ")}`)
        for (const step of steps) console.log(step.name)
        return
    }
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
    const totalLabel = parsed.buildOnly ? "Total build time" : "Total check time"
    console.log(`${totalLabel}: ${((performance.now() - started) / 1000).toFixed(1)}s`)
    process.exit(results.some((item) => item.code !== 0) ? 1 : 0)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await main()
}
