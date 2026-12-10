// Per-test environment, timer and mock scoping helpers so backend tests can share a Node worker under
// --test-isolation=none without leaking process.env changes, fake timers, mocks or root-suite hooks across files
import nodeTest, { type TestContext, type TestOptions } from "node:test"
import { fileURLToPath } from "node:url"

export type EnvValues = Readonly<Record<string, string | undefined>>

const TIMINGS_KEY = Symbol.for("neonflux.testTimings")

function callerFile(): string | undefined {
    const stack = new Error().stack
    if (!stack) return undefined
    const selfUrl = import.meta.url
    for (const line of stack.split("\n").slice(1)) {
        const match = line.match(/\(([^()]+):\d+:\d+\)/) ?? line.match(/at\s+([^\s()]+):\d+:\d+/)
        const raw = match?.[1]
        if (!raw || raw === selfUrl || raw.endsWith("/test-env.ts") || raw.endsWith("\\test-env.ts")) continue
        return raw.startsWith("file://") ? fileURLToPath(raw) : raw
    }
    return undefined
}

export interface ScopedTestConfig {
    /** Environment keys deleted before applying `env` */
    readonly clearEnv?: readonly string[] | undefined
    /** Environment variables applied before each test (undefined deletes the key) */
    readonly env?: EnvValues | undefined
    /** Runs after `env` is applied and before the test body */
    readonly setup?: ((t: TestContext) => void | Promise<void>) | undefined
    /** Runs after the test body finishes (even on failure) and before mocks, timers and env are restored */
    readonly teardown?: ((t: TestContext) => void | Promise<void>) | undefined
    /** Default node:test options applied to every test */
    readonly options?: TestOptions | undefined
}

export interface ScopedTestFn {
    (name: string, fn: (t: TestContext) => void | Promise<void>): void
    (name: string, options: TestOptions, fn: (t: TestContext) => void | Promise<void>): void
}

let activeScopeDepth = 0

function applyEnv(values: EnvValues): void {
    for (const [key, value] of Object.entries(values)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
    }
}

function restoreEnv(snapshot: ReadonlyMap<string, string | undefined>): void {
    for (const key of Object.keys(process.env)) {
        if (!snapshot.has(key)) delete process.env[key]
    }
    for (const [key, value] of snapshot) {
        if (value === undefined) delete process.env[key]
        else if (process.env[key] !== value) process.env[key] = value
    }
}

// convex-test replaces globalThis.fetch with an AsyncLocalStorage getter/setter accessor on the first transaction.
// Between tests (outside any transaction), reset it to a plain data descriptor so Node's t.mock.method(globalThis, "fetch", ...)
// always sees a function value instead of an accessor whose descriptor.value is undefined
function resetFetchDescriptor(target: typeof globalThis.fetch): void {
    Object.defineProperty(globalThis, "fetch", {
        value: target,
        writable: true,
        enumerable: true,
        configurable: true,
    })
}

/** Reads a single process.env key without mutating global state */
export function readTestEnv(key: string): string | undefined {
    return process.env[key]
}

/** Mutates process.env inside an active scopedTest; automatically rolled back when that test ends */
export function setTestEnv(values: EnvValues): void {
    if (activeScopeDepth === 0) throw new Error("setTestEnv may only run inside scopedTest")
    applyEnv(values)
}

/** Applies process.env changes for one TestContext and restores every touched key via t.after */
export function withTestEnv(t: TestContext, values: EnvValues): void {
    const previous = new Map<string, string | undefined>()
    for (const key of Object.keys(values)) previous.set(key, process.env[key])
    applyEnv(values)
    t.after(() => {
        for (const [key, value] of previous) {
            if (value === undefined) delete process.env[key]
            else process.env[key] = value
        }
    })
}

/** Builds a realistic Fluxer `/.well-known/fluxer` discovery document for provider tests */
export function fluxerDiscovery(apiPublic = "https://fluxer.com/api") {
    return {
        api_code_version: 1,
        endpoints: {
            api_public: apiPublic,
            gateway: "wss://gateway.fluxer.app",
            media: "https://fluxerusercontent.com",
            static_cdn: "https://fluxerstatic.com",
            webapp: "https://fluxer.com",
            invite: "https://fluxer.gg",
        },
        features: { presigned_attachment_uploads: false },
    }
}

/** Builds a realistic Fluxer `GET /v1/oauth2/@me` wire response for provider tests */
export function fluxerOAuthMe(options: {
    readonly clientId: string
    readonly scopes?: readonly string[]
    readonly user: {
        readonly id: string
        readonly username: string
        readonly global_name?: string | null
        readonly avatar?: unknown
        readonly omitAvatar?: boolean
        readonly bot?: boolean
        readonly system?: boolean
    }
}) {
    const { omitAvatar, ...userFields } = options.user
    return {
        application: {
            id: options.clientId,
            name: "NeonFlux",
            icon: null,
            description: null,
            bot_public: true,
            bot_require_code_grant: false,
        },
        scopes: options.scopes ?? ["identify", "guilds"],
        expires: "2030-01-01T00:00:00.000Z",
        user: {
            discriminator: "0001",
            global_name: null,
            avatar_color: null,
            bot: false,
            system: false,
            ...(omitAvatar ? {} : { avatar: null }),
            ...userFields,
        },
    }
}

/** Builds a realistic Fluxer `GET /v1/users/@me/guilds` guild summary for provider tests */
export function fluxerGuild(guild: {
    readonly id: string
    readonly name: string
    readonly icon?: string | null
    readonly owner_id?: string | null
    readonly permissions?: string
    readonly features?: readonly string[]
}) {
    return {
        icon: null,
        features: [],
        ...guild,
    }
}

/** Creates a file-local test() wrapper that isolates process.env, mocks and fake timers per test */
export function scopedTest(config: ScopedTestConfig = {}): ScopedTestFn {
    const sourceFile = callerFile()
    const run: ScopedTestFn = (
        name: string,
        optionsOrFn: TestOptions | ((t: TestContext) => void | Promise<void>),
        maybeFn?: (t: TestContext) => void | Promise<void>,
    ): void => {
        const options = typeof optionsOrFn === "function" ? config.options : { ...config.options, ...optionsOrFn }
        const fn = typeof optionsOrFn === "function" ? optionsOrFn : maybeFn!
        const body = async (t: TestContext) => {
            const startedAt = performance.now()
            const snapshot = new Map<string, string | undefined>(Object.entries(process.env))
            const origFetch = globalThis.fetch
            const origDateNow = Date.now
            const origMathRandom = Math.random
            resetFetchDescriptor(origFetch)
            let testFailed = false
            let teardownError: unknown
            let hasTeardownError = false
            activeScopeDepth++
            try {
                if (config.clearEnv) {
                    for (const key of config.clearEnv) delete process.env[key]
                }
                if (config.env) applyEnv(config.env)
                await config.setup?.(t)
                await fn(t)
            } catch (error) {
                testFailed = true
                throw error
            } finally {
                try {
                    await config.teardown?.(t)
                } catch (error) {
                    teardownError = error
                    hasTeardownError = true
                } finally {
                    activeScopeDepth--
                    t.mock.timers.reset()
                    t.mock.restoreAll()
                    // Guard against stacked t.mock.method calls on the same global property (Node restores in FIFO order)
                    const leaked: string[] = []
                    if (globalThis.fetch !== origFetch) {
                        leaked.push("globalThis.fetch")
                    }
                    resetFetchDescriptor(origFetch)
                    if (Date.now !== origDateNow) {
                        Date.now = origDateNow
                        leaked.push("Date.now")
                    }
                    if (Math.random !== origMathRandom) {
                        Math.random = origMathRandom
                        leaked.push("Math.random")
                    }
                    if (leaked.length > 0 && !hasTeardownError) {
                        teardownError = new Error(
                            `Global mock leaked after restoreAll (${leaked.join(", ")}). Avoid mocking the same property twice in one test`,
                        )
                        hasTeardownError = true
                    }
                    restoreEnv(snapshot)
                    t.after(() => {
                        restoreEnv(snapshot)
                        resetFetchDescriptor(origFetch)
                    })
                    if (sourceFile && !testFailed && !hasTeardownError) {
                        const store = ((globalThis as Record<PropertyKey, unknown>)[TIMINGS_KEY] ??=
                            Object.create(null)) as Record<string, number>
                        store[sourceFile] = (store[sourceFile] ?? 0) + (performance.now() - startedAt)
                    }
                }
            }
            if (hasTeardownError) throw teardownError
        }
        if (options) void nodeTest(name, options, body)
        else void nodeTest(name, body)
    }
    return run
}
