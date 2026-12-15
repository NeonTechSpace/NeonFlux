import { Cause, Effect, type Scope } from "effect"
import { causeSummary } from "./contained.ts"

export interface SignalledWorker {
    readonly wake: Effect.Effect<void>
}

export interface KeyedWorker<K> {
    readonly offer: (key: K) => Effect.Effect<boolean>
    readonly has: (key: K) => boolean
}

/**
 * A background loop that runs `pass` once for each wake. Wakes that arrive during a pass collapse into one more pass,
 * and a failed pass runs `onFailure`, whose logs carry the summary of the failure, and waits for the next wake. `after` sees
 * the result of a finished pass and may wake the loop again. No fiber or queue stays alive while the worker is idle
 */
export function startSignalledWorker<A, E, R>(
    pass: Effect.Effect<A, E, R>,
    onFailure: Effect.Effect<void>,
    after?: (result: A, wake: Effect.Effect<void>) => Effect.Effect<void>,
): Effect.Effect<SignalledWorker, never, R | Scope.Scope> {
    return Effect.gen(function* () {
        const scope = yield* Effect.scope
        const services = yield* Effect.context<R>()
        let running = false
        let pending = false
        let closed = false
        let active = 0
        yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
                closed = true
                pending = false
            }),
        )
        const start = () => {
            const token = ++active
            return Effect.gen(function* () {
                for (;;) {
                    if (!pending || closed) {
                        if (active === token) running = false
                        return
                    }
                    pending = false
                    yield* pass.pipe(
                        Effect.flatMap((result) => (after ? after(result, wake) : Effect.void)),
                        Effect.catchCause((cause) =>
                            Cause.hasInterrupts(cause)
                                ? Effect.failCause(cause)
                                : onFailure.pipe(Effect.annotateLogs(causeSummary(cause))),
                        ),
                    )
                }
            }).pipe(
                Effect.provide(services),
                Effect.ensuring(
                    Effect.sync(() => {
                        if (active === token) running = false
                    }),
                ),
                Effect.forkIn(scope),
                Effect.asVoid,
            )
        }
        const wake: Effect.Effect<void> = Effect.suspend(() => {
            if (closed) return Effect.void
            pending = true
            if (running) return Effect.void
            running = true
            return start()
        })
        return { wake }
    })
}

/**
 * A lazy deduplicated FIFO worker for keyed items. It holds no fiber or Effect queue while idle, starts one fiber inside
 * the caller's scope when the first key arrives, drains keys in insertion order and exits once empty
 */
export function startKeyedWorker<K, E = never, R = never>(
    capacity: number,
    run: (key: K) => Effect.Effect<void, E, R>,
): Effect.Effect<KeyedWorker<K>, never, R | Scope.Scope> {
    return Effect.gen(function* () {
        const scope = yield* Effect.scope
        const services = yield* Effect.context<R>()
        const pending = new Set<K>()
        let running = false
        let closed = false
        let active = 0
        yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
                closed = true
                pending.clear()
            }),
        )
        const start = () => {
            const token = ++active
            return Effect.gen(function* () {
                for (;;) {
                    if (closed || pending.size === 0) {
                        if (active === token) running = false
                        return
                    }
                    const next = pending.values().next()
                    if (next.done) {
                        if (active === token) running = false
                        return
                    }
                    const key = next.value
                    pending.delete(key)
                    yield* run(key)
                }
            }).pipe(
                Effect.provide(services),
                Effect.ensuring(
                    Effect.sync(() => {
                        if (active === token) running = false
                    }),
                ),
                Effect.forkIn(scope),
                Effect.as(true),
            )
        }
        const offer = (key: K): Effect.Effect<boolean> =>
            Effect.suspend(() => {
                if (closed || pending.has(key) || pending.size >= capacity) return Effect.succeed(false)
                pending.add(key)
                if (running) return Effect.succeed(true)
                running = true
                return start()
            })
        return { offer, has: (key: K) => pending.has(key) }
    })
}

/** A full dashboard page might have a successor. Compare identities so an unchanged queue cannot spin */
export function dashboardPage(jobs: readonly ({ id: string } | { userId: string; requestedAt?: number })[], limit = 4) {
    if (jobs.length < limit) return
    return JSON.stringify(jobs.map((job) => ("id" in job ? job.id : [job.userId, job.requestedAt])))
}
