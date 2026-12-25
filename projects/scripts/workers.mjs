// Host-aware concurrency budgets for workspace checks, tests, lint and TypeScript compiles. Keeps iterations fast on
// multi-core machines while staying polite when multiple agents or terminals share the host
import { availableParallelism } from "node:os"

const clamp = (value, min, max) => Math.max(min, Math.min(max, value))

export function positiveInt(value) {
    const parsed = Number(value)
    return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined
}

export function testWorkers(env = process.env, cpus = availableParallelism()) {
    return positiveInt(env.NEONFLUX_TEST_CONCURRENCY) ?? (env.CI ? cpus : clamp(Math.floor(cpus / 2), 1, 10))
}

export function lintThreads(env = process.env, cpus = availableParallelism()) {
    return positiveInt(env.NEONFLUX_LINT_THREADS) ?? (env.CI ? cpus : clamp(Math.floor(cpus / 2), 2, 8))
}

export function tscThreads(env = process.env, cpus = availableParallelism()) {
    return positiveInt(env.NEONFLUX_TSC_THREADS) ?? (env.CI ? cpus : clamp(Math.floor(cpus / 2), 1, 8))
}

/** Total polite host CPU budget for parallel workspace checks (full runner on CI, 65% locally) */
export function hostBudget(env = process.env, cpus = availableParallelism()) {
    return env.CI ? Math.max(1, cpus) : Math.max(2, Math.floor(cpus * 0.65))
}
