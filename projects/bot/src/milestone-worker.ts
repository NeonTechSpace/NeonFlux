import type { Client } from "@neontechspace/fluxerly/effect"
import type { MilestonesDeliveryCursor } from "@neonflux/contracts/milestones"
import { Cause, Effect, Fiber } from "effect"
import type { MilestonesStore } from "./milestone-store.ts"
import type { PublishingStore } from "./publishing-store.ts"
import { processMilestoneDelivery, milestoneDeliveryBinding, MilestonesHandlingError } from "./milestones.ts"
import { observeMilestoneDeparture } from "./milestone-events.ts"
import { createHeldAnswer, warnFailure } from "./contained.ts"
import { startSignalledWorker } from "./signalled-worker.ts"

const milestonesPassBudget = 20
export function processMilestonesPass(
    store: MilestonesStore,
    publishing: PublishingStore,
    serverId: string,
    client: Client,
    cursor?: MilestonesDeliveryCursor,
) {
    return Effect.gen(function* () {
        const page = yield* store.delivery({ serverId, operation: { type: "list", ...(cursor ? { cursor } : {}) } })
        if (page.type !== "deliveries" || page.deliveries.length > milestonesPassBudget)
            return yield* Effect.fail(new MilestonesHandlingError({ stage: "response" }))
        let considered = 0
        for (const delivery of page.deliveries) {
            considered++
            yield* processMilestoneDelivery(store, publishing, serverId, client, delivery).pipe(
                Effect.catchCause((cause) =>
                    Cause.hasInterrupts(cause)
                        ? Effect.failCause(cause)
                        : store
                              .delivery({
                                  serverId,
                                  operation: { type: "defer", binding: milestoneDeliveryBinding(delivery) },
                              })
                              .pipe(Effect.catch(() => Effect.void)),
                ),
            )
        }
        return { considered, hasMore: page.hasMore, nextCursor: page.nextCursor }
    })
}
export function startMilestonesWorker(
    store: MilestonesStore,
    publishing: PublishingStore,
    serverId: string,
    client: Client,
) {
    return Effect.gen(function* () {
        const scope = yield* Effect.scope
        // A member event only observes that member. Its backend answer reports any delivery it makes due to the work dispatcher, which wakes the delivery pass
        let passDue = false
        let cursor: MilestonesDeliveryCursor | undefined
        const members = new Set<string>()
        // Whether anyone in the server signed up, so one without birthdays asks nothing at each join and leave
        const signedUp = createHeldAnswer(
            store
                .delivery({ serverId, operation: { type: "enrolled" } })
                .pipe(Effect.map((found) => found.type !== "progress" || found.recorded)),
        )
        let retryFiber: Fiber.Fiber<void, never> | undefined
        let retryClosed = false
        yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
                retryClosed = true
            }),
        )
        const ensureRetryTimer: Effect.Effect<void> = Effect.suspend(() => {
            if (retryClosed || retryFiber || members.size === 0) return Effect.void
            const loop: Effect.Effect<void> = Effect.gen(function* () {
                while (!retryClosed && members.size > 0) {
                    yield* Effect.sleep("60 seconds")
                    if (retryClosed || members.size === 0) break
                    yield* worker.wake
                }
            }).pipe(
                Effect.ensuring(
                    Effect.sync(() => {
                        retryFiber = undefined
                    }),
                ),
            )
            return Effect.forkIn(loop, scope, { startImmediately: true }).pipe(
                Effect.map((fiber) => {
                    retryFiber = fiber
                }),
            )
        })
        const worker: { readonly wake: Effect.Effect<void> } = yield* startSignalledWorker(
            Effect.gen(function* () {
                const userId = members.values().next().value
                let observed = false
                if (userId !== undefined && !(yield* signedUp.ask)) members.clear()
                else if (userId !== undefined) {
                    yield* observeMilestoneDeparture(store, serverId, client, userId).pipe(
                        Effect.tap(() =>
                            Effect.sync(() => {
                                observed = true
                                members.delete(userId)
                            }),
                        ),
                        Effect.catchCause((cause) =>
                            Cause.hasInterrupts(cause)
                                ? Effect.failCause(cause)
                                : Effect.sync(() => {
                                      members.delete(userId)
                                      members.add(userId)
                                  }),
                        ),
                    )
                }
                // The hints left go on at once, but a failed check waits for the minute retry
                if (observed && members.size) yield* worker.wake
                if (members.size) yield* ensureRetryTimer
                if (!passDue) return
                passDue = false
                yield* processMilestonesPass(store, publishing, serverId, client, cursor).pipe(
                    Effect.tap((result) =>
                        Effect.sync(() => {
                            cursor = result.nextCursor
                        }).pipe(Effect.andThen(result.hasMore ? notify() : Effect.void)),
                    ),
                    Effect.catchCause((cause) =>
                        Cause.hasInterrupts(cause)
                            ? Effect.failCause(cause)
                            : warnFailure(
                                  "Milestone work paused. Private status and exact-post reconciliation remain available",
                                  cause,
                              ),
                    ),
                )
            }),
            Effect.void,
        )
        const notify = (): Effect.Effect<void> =>
            Effect.suspend(() => {
                passDue = true
                signedUp.changed()
                return worker.wake
            })
        const notifyMember = (userId: string) =>
            Effect.gen(function* () {
                if (yield* signedUp.surelyNot) return
                if (!members.has(userId) && members.size >= 1000) {
                    yield* Effect.logWarning("Membership hint capacity reached")
                    return
                }
                members.add(userId)
                yield* worker.wake
                yield* ensureRetryTimer
            })
        return { notify, notifyMember }
    })
}
