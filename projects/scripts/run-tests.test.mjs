import assert from "node:assert/strict"
import test from "node:test"
import { isPureNodeTest, isSafeToShard, planTestBatches } from "./run-tests.mjs"

test("isSafeToShard keeps stateful, timer and custom-hook test files isolated", () => {
    assert.equal(isSafeToShard('import test from "node:test"\ntest("pure", () => {})\n'), true)
    assert.equal(isSafeToShard('process.env.FOO = "1"\n'), false)
    assert.equal(isSafeToShard("beforeEach(() => {})\n"), false)
    assert.equal(isSafeToShard("afterEach(() => {})\n"), false)
    assert.equal(isSafeToShard("installBackupEnv()\n"), false)
    assert.equal(isSafeToShard('import { adapterFixture } from "./adapter-fixture.ts"\n'), false)
    assert.equal(isSafeToShard("context.mock.timers.enable()\n"), false)
    assert.equal(isSafeToShard("globalThis.fetch = async () => new Response()\n"), false)

    // tsx JSDOM tests with standard idempotent cleanup() can shard; custom hooks or local dom refs stay isolated
    const standardJsdom = [
        'const dom = new JSDOM("<!doctype html><html><body></body></html>")',
        'Object.defineProperty(globalThis, "window", { value: dom.window })',
        'Object.defineProperty(globalThis, "document", { value: dom.window.document })',
        'Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator })',
        'const { render, cleanup } = await import("@testing-library/react")',
        "afterEach(cleanup)",
    ].join("\n")
    assert.equal(isSafeToShard(standardJsdom, { useTsx: true }), true)
    assert.equal(isSafeToShard(`${standardJsdom}\nafterEach(() => { customReset() })\n`, { useTsx: true }), false)
    assert.equal(
        isSafeToShard(`${standardJsdom}\ntest("x", () => { dom.window.history.pushState({}, "", "/") })\n`, {
            useTsx: true,
        }),
        false,
    )
    assert.equal(isSafeToShard(`${standardJsdom}\nwindow.sessionStorage.clear()\n`, { useTsx: true }), false)
})

test("isPureNodeTest identifies tsx-free pure TypeScript web tests", () => {
    assert.equal(isPureNodeTest('import { parse } from "../src/time.ts"\n'), true)
    assert.equal(isPureNodeTest('import { Dashboard } from "../src/dashboard.tsx"\n'), false)
    assert.equal(isPureNodeTest('import { JSDOM } from "jsdom"\n'), false)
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
