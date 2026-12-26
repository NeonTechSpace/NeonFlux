import { spawnSync } from "node:child_process"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import assert from "node:assert/strict"
import test from "node:test"
import {
    extractTimings,
    isPureNodeTest,
    planTestBatches,
    runChild,
    shardGroupOf,
    testNodeOptions,
} from "./run-tests.mjs"

test("shardGroupOf keeps stateful, global-timer and custom-hook test files isolated", () => {
    assert.equal(shardGroupOf('import test from "node:test"\ntest("pure", () => {})\n'), "default")
    assert.notEqual(shardGroupOf('process.env.FOO = "1"\n'), "default")
    assert.notEqual(shardGroupOf("beforeEach(() => {})\n"), "default")
    assert.notEqual(shardGroupOf("afterEach(() => {})\n"), "default")
    assert.notEqual(shardGroupOf("installBackupEnv()\n"), "default")
    // Pure bot backup-fixture helpers have no process.env mutation and shard cleanly
    assert.equal(shardGroupOf('import { syntheticPlan } from "./backup-fixture.ts"\n'), "default")
    // Clean adapter-fixture contract tests use their own dedicated shard pool, isolated from default shards
    assert.notEqual(shardGroupOf('import { adapterFixture } from "./adapter-fixture.ts"\n'), "default")
    assert.equal(shardGroupOf('import { adapterFixture } from "./adapter-fixture.ts"\n'), "adapter")
    assert.equal(shardGroupOf('import { adapterFixture } from "./adapter-fixture.ts"\nprocess.env.X = "1"\n'), null)
    assert.equal(shardGroupOf('import { adapterFixture } from "./adapter-fixture.ts"\nafter(() => {})\n'), null)
    // Bare process-global mock.* stays isolated while TestContext-scoped <ctx>.mock.* resets per test
    assert.notEqual(shardGroupOf("mock.timers.enable()\n"), "default")
    assert.notEqual(shardGroupOf('mock.method(Date, "now", () => 0)\n'), "default")
    assert.notEqual(shardGroupOf("mock.restoreAll()\n"), "default")
    assert.equal(shardGroupOf("t.mock.timers.enable()\n"), "default")
    assert.equal(shardGroupOf('t.mock.method(Date, "now", () => 0)\n'), "default")
    assert.equal(shardGroupOf("context.mock.timers.enable()\n"), "default")
    assert.notEqual(shardGroupOf("globalThis.fetch = async () => new Response()\n"), "default")
    assert.notEqual(shardGroupOf("fetch = async () => new Response()\n"), "default")
    assert.equal(shardGroupOf("const fetch = respond()\n"), "default")
    assert.equal(shardGroupOf("const customFetch: typeof fetch = async () => new Response()\n"), "default")
    assert.equal(shardGroupOf("if (fetch === other) {}\n"), "default")
    assert.notEqual(shardGroupOf('import { createServer } from "node:http"\n'), "default")
    // Scoped test-env helpers shard cleanly when setTestEnv is paired with scopedTest, and stay isolated otherwise
    assert.equal(
        shardGroupOf(
            'import { scopedTest, setTestEnv } from "./test-env.ts"\nconst test = scopedTest({ env: { A: "1" } })\ntest("x", () => { setTestEnv({ A: "2" }) })\n',
        ),
        "default",
    )
    assert.notEqual(shardGroupOf('import { setTestEnv } from "./test-env.ts"\nsetTestEnv({ A: "2" })\n'), "default")
    assert.equal(
        shardGroupOf('import { withTestEnv } from "./test-env.ts"\ntest("x", (t) => { withTestEnv(t, { A: "1" }) })\n'),
        "default",
    )

    // tsx JSDOM tests with standard idempotent cleanup() can shard, while custom hooks or local dom refs stay isolated
    const standardJsdom = [
        'const dom = new JSDOM("<!doctype html><html><body></body></html>")',
        'Object.defineProperty(globalThis, "window", { value: dom.window })',
        'Object.defineProperty(globalThis, "document", { value: dom.window.document })',
        'Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator })',
        'const { render, cleanup } = await import("@testing-library/react")',
        "afterEach(cleanup)",
    ].join("\n")
    assert.equal(shardGroupOf(standardJsdom, { useTsx: true }), "default")
    assert.equal(
        shardGroupOf(`${standardJsdom}\ntest("x", (t) => { t.mock.timers.enable({ apis: ["Date"] }) })\n`, {
            useTsx: true,
        }),
        "default",
    )
    assert.notEqual(
        shardGroupOf(`${standardJsdom}\nmock.timers.enable({ apis: ["Date"] })\n`, { useTsx: true }),
        "default",
    )
    assert.notEqual(shardGroupOf(`${standardJsdom}\nafterEach(() => { customReset() })\n`, { useTsx: true }), "default")
    assert.notEqual(
        shardGroupOf(`${standardJsdom}\ntest("x", () => { dom.window.history.pushState({}, "", "/") })\n`, {
            useTsx: true,
        }),
        "default",
    )
    assert.notEqual(shardGroupOf(`${standardJsdom}\nwindow.sessionStorage.clear()\n`, { useTsx: true }), "default")
})

test("isPureNodeTest identifies tsx-free pure TypeScript web tests", () => {
    assert.equal(isPureNodeTest('import { parse } from "../src/time.ts"\n'), true)
    assert.equal(isPureNodeTest('import { Dashboard } from "../src/dashboard.tsx"\n'), false)
    assert.equal(isPureNodeTest('import { JSDOM } from "jsdom"\n'), false)
    assert.equal(isPureNodeTest('import { render } from "./play-harness.ts"\n'), false)
    assert.equal(isPureNodeTest('import { registerHooks } from "node:module"\n'), false)
})

test("planTestBatches preserves every non-excluded file once, schedules priorities first and routes native tsx-free tests", () => {
    const sources = {
        "tests/pure-a.test.ts": 'import { a } from "../src/a.ts"\n',
        "tests/pure-b.test.ts": 'import { b } from "../src/b.ts"\n',
        "tests/clean-1.test.ts": 'import { A } from "../src/a.tsx"\nafterEach(cleanup)\n',
        "tests/clean-2.test.ts": 'import { B } from "../src/b.tsx"\nafterEach(cleanup)\n',
        "tests/clean-3.test.ts": 'import { C } from "../src/c.tsx"\nafterEach(cleanup)\n',
        "tests/clean-4.test.ts": 'import { D } from "../src/d.tsx"\nafterEach(cleanup)\n',
        "tests/clean-5.test.ts": 'import { E } from "../src/e.tsx"\nafterEach(cleanup)\n',
        "tests/stateful.test.ts": 'import { S } from "../src/s.tsx"\nafterEach(() => { reset() })\n',
        "tests/heavy.test.ts": 'import { H } from "../src/h.tsx"\nafterEach(cleanup)\n',
        "tests/router.test.ts": 'import { getRouter } from "../src/router.tsx"\n',
    }
    const sizes = Object.fromEntries(Object.keys(sources).map((file, idx) => [file, (idx + 1) * 1000]))
    const batches = planTestBatches(Object.keys(sources), {
        useTsx: true,
        shard: true,
        autoNative: true,
        workers: 4,
        priority: ["heavy.test.ts"],
        exclude: ["router.test.ts"],
        sizeOf: (file) => sizes[file] ?? 0,
        readSource: (file) => sources[file] ?? "",
    })

    // Priority file starts first and stays isolated
    assert.deepEqual(batches[0], { kind: "isolated", runner: "tsx", files: ["tests/heavy.test.ts"] })
    // Pure files route to a native node batch
    const nativeBatch = batches.find((batch) => batch.kind === "native")
    assert.ok(nativeBatch)
    assert.equal(nativeBatch.runner, "node")
    assert.deepEqual(
        [...nativeBatch.files].sort((a, b) => a.localeCompare(b)),
        ["tests/pure-a.test.ts", "tests/pure-b.test.ts"],
    )
    // Stateful file stays isolated
    assert.ok(batches.some((batch) => batch.kind === "isolated" && batch.files.includes("tests/stateful.test.ts")))
    // Every non-excluded file runs exactly once
    const seen = batches.flatMap((batch) => batch.files).sort((a, b) => a.localeCompare(b))
    const expected = Object.keys(sources)
        .filter((file) => file !== "tests/router.test.ts")
        .sort((a, b) => a.localeCompare(b))
    assert.deepEqual(seen, expected)
})

test("planTestBatches shards clean adapter-fixture contract tests in a dedicated pool isolated from default shards", () => {
    const sources = {
        "tests/pure-1.test.ts": 'import test from "node:test"\ntest("a", () => {})\n',
        "tests/pure-2.test.ts": 'import test from "node:test"\ntest("b", () => {})\n',
        "tests/a-contract.test.ts":
            'import { adapterFixture } from "./adapter-fixture.ts"\ntest("a", (t) => adapterFixture(t, {}))\n',
        "tests/b-contract.test.ts":
            'import { adapterFixture } from "./adapter-fixture.ts"\ntest("b", (t) => { t.mock.timers.tick(0); return adapterFixture(t, {}) })\n',
        "tests/c-contract.test.ts":
            'import { adapterFixture } from "./adapter-fixture.ts"\ntest("c", (t) => adapterFixture(t, {}))\n',
        "tests/d-contract.test.ts":
            'import { adapterFixture } from "./adapter-fixture.ts"\ntest("d", (t) => adapterFixture(t, {}))\n',
        "tests/env-contract.test.ts":
            'import { adapterFixture } from "./adapter-fixture.ts"\nprocess.env.TWITCH = "1"\n',
    }
    const batches = planTestBatches(Object.keys(sources), {
        shard: true,
        workers: 4,
        sizeOf: () => 1000,
        readSource: (file) => sources[file] ?? "",
    })

    const shards = batches.filter((batch) => batch.kind === "shard")
    assert.equal(shards.length, 2)
    // Pure files shard together and adapter contract files shard together without mixing pools
    const pureShard = shards.find((batch) => batch.files.includes("tests/pure-1.test.ts"))
    const contractShard = shards.find((batch) => batch.files.includes("tests/a-contract.test.ts"))
    assert.ok(pureShard)
    assert.ok(contractShard)
    assert.deepEqual(
        [...pureShard.files].sort((a, b) => a.localeCompare(b)),
        ["tests/pure-1.test.ts", "tests/pure-2.test.ts"],
    )
    assert.deepEqual(
        [...contractShard.files].sort((a, b) => a.localeCompare(b)),
        [
            "tests/a-contract.test.ts",
            "tests/b-contract.test.ts",
            "tests/c-contract.test.ts",
            "tests/d-contract.test.ts",
        ],
    )
    // Contract test with process.env mutation remains isolated
    assert.ok(batches.some((batch) => batch.kind === "isolated" && batch.files.includes("tests/env-contract.test.ts")))
    // Every file runs exactly once
    assert.deepEqual(
        batches.flatMap((batch) => batch.files).sort((a, b) => a.localeCompare(b)),
        Object.keys(sources).sort((a, b) => a.localeCompare(b)),
    )
})

test("extractTimings parses and strips timing trailer lines while preserving normal output", () => {
    const raw = [
        "✔ sample test (12ms)",
        '__NEONFLUX_TIMINGS__ {"/workspace/pkg/tests/a.test.ts":1234.6,"/workspace/pkg/tests/b.test.ts":3}',
        "ℹ pass 1",
    ].join("\n")
    const parsed = extractTimings(raw, "/workspace/pkg")
    assert.equal(parsed.output, "✔ sample test (12ms)\nℹ pass 1")
    assert.deepEqual(parsed.timings, {
        "tests/a.test.ts": 1235,
        "tests/b.test.ts": 10,
    })
})

test("planTestBatches isolates heavy shardable files using cached timings and balances remaining shards by duration", () => {
    const sources = Object.fromEntries(
        Array.from({ length: 9 }, (_, i) => [
            `tests/f${i}.test.ts`,
            'import test from "node:test"\ntest("x", () => {})\n',
        ]),
    )
    const timings = {
        "tests/f0.test.ts": 24_000, // heavy -> promoted to isolated at the front
        "tests/f1.test.ts": 3_000,
        "tests/f2.test.ts": 3_000,
        "tests/f3.test.ts": 2_000,
        "tests/f4.test.ts": 2_000,
        "tests/f5.test.ts": 1_000,
        "tests/f6.test.ts": 1_000,
        "tests/f7.test.ts": 1_000,
        "tests/f8.test.ts": 1_000,
    }
    const batches = planTestBatches(Object.keys(sources), {
        shard: true,
        workers: 4,
        timings,
        sizeOf: () => 1000,
        readSource: (file) => sources[file] ?? "",
    })
    assert.deepEqual(batches[0], { kind: "isolated", runner: "node", files: ["tests/f0.test.ts"] })
    const shards = batches.filter((batch) => batch.kind === "shard")
    assert.equal(shards.length, 2)
    // Every file runs exactly once
    assert.deepEqual(
        batches.flatMap((batch) => batch.files).sort((a, b) => a.localeCompare(b)),
        Object.keys(sources).sort((a, b) => a.localeCompare(b)),
    )
})

test("The CLI fails empty selections, unmatched globs and fully excluded runs", () => {
    const runner = fileURLToPath(new URL("./run-tests.mjs", import.meta.url))
    const file = fileURLToPath(new URL("./doctor.test.mjs", import.meta.url))
    for (const args of [
        [],
        ["missing-directory/*.test.ts"],
        [file, "missing-directory/*.test.ts"],
        ["--exclude", file, file],
    ]) {
        const result = spawnSync(process.execPath, [runner, "--shard", ...args], { timeout: 10000 })
        assert.equal(result.status, 1, result.stderr.toString())
    }
})

test("A batch that never ends is stopped with everything it started, and every test process has a memory limit", async () => {
    const script = `const { spawn } = require("node:child_process")
        const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" })
        console.log("child " + child.pid)
        setInterval(() => {}, 1000)`
    const result = await runChild(process.execPath, ["-e", script], { limitMs: 1500 })
    assert.notEqual(result.code, 0)
    assert.match(result.output, /Ended after 1.5 seconds/)
    const pid = Number(/child (\d+)/.exec(result.output)?.[1])
    assert.ok(pid)
    await sleep(100)
    assert.throws(() => process.kill(pid, 0))
    const heap = ["-p", "require('node:v8').getHeapStatistics().heap_size_limit < 4e9"]
    const env = { ...process.env, NODE_OPTIONS: testNodeOptions(process.cwd(), false, "") }
    assert.equal((await runChild(process.execPath, heap, { env })).output.trim(), "true")
})
