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

export function checkLanes(env = process.env, cpus = availableParallelism()) {
    return (
        positiveInt(env.NEONFLUX_CHECK_LANES) ??
        (env.CI ? clamp(Math.floor(cpus / 2), 2, 4) : clamp(Math.floor(cpus / 4), 1, 3))
    )
}

/** Total polite host CPU budget for parallel workspace checks (full runner on CI, 65% locally) */
export function hostBudget(env = process.env, cpus = availableParallelism()) {
    return env.CI ? Math.max(1, cpus) : Math.max(2, Math.floor(cpus * 0.65))
}

/** Per-lane worker overrides so concurrent package checks stay within a polite total host CPU budget */
export function laneEnv(lanes, env = process.env, cpus = availableParallelism()) {
    const total = hostBudget(env, cpus)
    const perLane = Math.max(1, Math.floor(total / Math.max(1, lanes)))
    const next = { ...env }
    if (!positiveInt(env.NEONFLUX_TEST_CONCURRENCY)) next.NEONFLUX_TEST_CONCURRENCY = String(Math.min(perLane, 6))
    if (!positiveInt(env.NEONFLUX_LINT_THREADS)) next.NEONFLUX_LINT_THREADS = String(clamp(perLane, 2, 6))
    if (!positiveInt(env.NEONFLUX_TSC_THREADS)) next.NEONFLUX_TSC_THREADS = String(Math.min(perLane, 4))
    return next
}
