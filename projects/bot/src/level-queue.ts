import { Clock, Deferred, Effect } from "effect"
import { countOptionalSkip } from "./costs.ts"

export const levelQueueCapacity = 1000
export const levelMaxAgeMs = 600000
export function createLevelQueue<A extends { userId: string; createdAt: number }>() {
    return Effect.gen(function* () {
        const queued = new Map<string, A>()
        const active = new Set<string>()
        const waiters: Deferred.Deferred<A>[] = []
        let closed = false
        yield* Effect.addFinalizer(() =>
            Effect.gen(function* () {
                closed = true
                queued.clear()
                active.clear()
                while (waiters.length > 0) {
                    const waiter = waiters.shift()
                    if (waiter) yield* Deferred.interrupt(waiter)
                }
            }),
        )
        const poll = (): A | undefined => {
            if (closed || queued.size === 0) return
            const next = queued.entries().next()
            if (next.done) return
            const [userId, candidate] = next.value
            queued.delete(userId)
            active.add(userId)
            return candidate
        }
        return {
            offer: (candidate: A) =>
                Effect.gen(function* () {
                    const now = yield* Clock.currentTimeMillis
                    if (
                        closed ||
                        candidate.createdAt < now - levelMaxAgeMs ||
                        candidate.createdAt > now + 60000 ||
                        queued.has(candidate.userId) ||
                        active.has(candidate.userId)
                    )
                        return false
                    // A full queue is the one drop that loses an eligible message, so the cost summary counts it
                    if (queued.size + active.size >= levelQueueCapacity) {
                        countOptionalSkip()
                        return false
                    }
                    const waiter = waiters.shift()
                    if (waiter) {
                        active.add(candidate.userId)
                        yield* Deferred.succeed(waiter, candidate)
                        return true
                    }
                    queued.set(candidate.userId, candidate)
                    return true
                }).pipe(Effect.uninterruptible),
            poll,
            take: Effect.suspend(() => {
                if (closed) return Effect.interrupt
                const next = poll()
                if (next !== undefined) return Effect.succeed(next)
                return Effect.gen(function* () {
                    const waiter = yield* Deferred.make<A>()
                    waiters.push(waiter)
                    return yield* Deferred.await(waiter).pipe(
                        Effect.onInterrupt(() =>
                            Effect.sync(() => {
                                const index = waiters.indexOf(waiter)
                                if (index >= 0) waiters.splice(index, 1)
                            }),
                        ),
                    )
                })
            }),
            release: (candidate: A) =>
                Effect.sync(() => {
                    active.delete(candidate.userId)
                }),
            size: () => queued.size + active.size,
        }
    })
}
