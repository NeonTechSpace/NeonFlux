import type { EventsMemberCursor } from "@neonflux/contracts/events"
import { AllowedMentions, type Client } from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Effect, Exit, Fiber } from "effect"
import type { EventsStore } from "./event-store.ts"
import type { PublishingStore } from "./publishing-store.ts"
import { processEventDelivery, processEventPromotion, processEventThread, eventDeliveryBinding } from "./events.ts"
import { processEventCards } from "./event-cards.ts"
import { EventsHandlingError } from "./event-management.ts"
import { readNativeMember } from "./member-evidence.ts"
import { eventNoticeText } from "./event-render.ts"
import { replyPrefix } from "./general-settings.ts"
import { serverLabel } from "./server-scope.ts"
import { createHeldAnswer, READ_AGAIN_MS, warnFailure } from "./contained.ts"
import { startKeyedWorker, startSignalledWorker } from "./signalled-worker.ts"

export const eventsPassBudget = 20
function workerEvent(store: EventsStore, serverId: string, source: { eventNo: number; channelId: string }) {
    return store
        .delivery({ serverId, operation: { type: "show", eventNo: source.eventNo } })
        .pipe(
            Effect.flatMap((v) =>
                v.type === "event" && v.event.channelId === source.channelId
                    ? Effect.succeed(v.event)
                    : Effect.fail(new EventsHandlingError({ stage: "response" })),
            ),
        )
}
/**
 * Tells members by DM that dates they replied Going or Maybe to moved or were cancelled, one claimed page at a time. The backend
 * claims a page before any DM goes out, so no DM is sent twice, and one that fails is counted and not retried. Mentions stay off
 */
export function processEventNotices(store: EventsStore, serverId: string, client: Client) {
    return Effect.gen(function* () {
        const claimed = yield* store.work({ serverId, operation: { type: "notice-claim", cancelled: true } })
        if (claimed.type !== "notices") return yield* Effect.fail(new EventsHandlingError({ stage: "response" }))
        const page = claimed.page
        if (!page?.targets.length) return 0
        const server = yield* serverLabel(client, serverId),
            prefix = replyPrefix(serverId, serverId)
        let sent = 0,
            failed = 0
        for (const target of page.targets) {
            // Replies from an earlier membership no longer count, so a member who left or joined again is not told
            const member = yield* Effect.exit(readNativeMember(client, serverId, target.userId, { cached: true }))
            if (Exit.isFailure(member) && Cause.hasInterrupts(member.cause))
                return yield* Effect.failCause(member.cause)
            if (Exit.isFailure(member)) {
                failed++
                continue
            }
            if (member.value.member?.joinedAt !== target.joinedAt) continue
            const outcome = yield* Effect.exit(
                client.directMessages.send(
                    target.userId,
                    {
                        content: eventNoticeText(page, target, server, prefix),
                        allowedMentions: AllowedMentions.none,
                    },
                    { timeoutMs: 5000 },
                ),
            )
            if (Exit.isFailure(outcome) && Cause.hasInterrupts(outcome.cause))
                return yield* Effect.failCause(outcome.cause)
            if (Exit.isSuccess(outcome)) sent++
            else failed++
        }
        yield* store.work({
            serverId,
            operation: { type: "notice-outcome", eventNo: page.eventNo, revision: page.revision, sent, failed },
        })
        return page.targets.length
    })
}
export function processEventsPass(
    store: EventsStore,
    publishing: PublishingStore,
    serverId: string,
    client: Client,
    promotionCursor?: EventsMemberCursor,
) {
    return Effect.gen(function* () {
        const deliveries = yield* store.delivery({ serverId, operation: { type: "list" } })
        if (deliveries.type !== "deliveries") return yield* Effect.fail(new EventsHandlingError({ stage: "response" }))
        let considered = 0
        for (const delivery of deliveries.deliveries.slice(0, eventsPassBudget / 2)) {
            considered++
            yield* workerEvent(store, serverId, delivery).pipe(
                Effect.flatMap((event) => processEventDelivery(store, publishing, serverId, client, delivery, event)),
                Effect.catchCause((cause) =>
                    Cause.hasInterrupts(cause)
                        ? Effect.failCause(cause)
                        : store
                              .delivery({
                                  serverId,
                                  operation: { type: "defer", binding: eventDeliveryBinding(delivery) },
                              })
                              .pipe(Effect.catch(() => Effect.void)),
                ),
            )
        }
        // Cards change before their forum posts close, since a closed one takes no edits
        considered += yield* processEventCards(store, serverId, client).pipe(
            Effect.catchCause((cause) =>
                Cause.hasInterrupts(cause)
                    ? Effect.failCause(cause)
                    : warnFailure("Event cards could not be brought up to date", cause).pipe(Effect.as(0)),
            ),
        )
        // Discussion threads to start on sent cards or to close after their events come with the due deliveries
        for (const work of deliveries.threads ?? []) {
            considered++
            yield* processEventThread(store, serverId, client, work)
        }
        let cursor = promotionCursor
        const stalled = new Set<string>()
        for (let slot = 0; slot < eventsPassBudget / 2; slot++) {
            // Fresh discovery binds each attempt to the current work generation.
            const page = yield* store.work({
                serverId,
                operation: { type: "list", limit: 1, ...(cursor ? { cursor } : {}) },
            })
            if (page.type !== "jobs" || page.jobs.length > 1)
                return yield* Effect.fail(new EventsHandlingError({ stage: "response" }))
            cursor = page.nextCursor
            const job = page.jobs[0]
            if (!job) {
                if (!cursor) break
                continue
            }
            const key = `${job.eventNo}:${job.occurrenceNo}`
            if (stalled.has(key)) continue
            considered++
            const result = yield* processEventPromotion(store, serverId, client, job).pipe(
                Effect.catchCause((cause) => (Cause.hasInterrupts(cause) ? Effect.failCause(cause) : Effect.void)),
            )
            // Only definite progress may revisit an occurrence during this bounded pass.
            if (!result || result.type !== "progress" || !result.recorded) stalled.add(key)
        }
        // Then one page of notices to members whose dates changed. Further pages come with the next pass
        considered += yield* processEventNotices(store, serverId, client).pipe(
            Effect.catchCause((cause) => (Cause.hasInterrupts(cause) ? Effect.failCause(cause) : Effect.succeed(0))),
        )
        return { considered, ...(cursor ? { promotionCursor: cursor } : {}) }
    })
}
export function processEventsMemberPass(
    store: EventsStore,
    serverId: string,
    client: Client,
    userId: string,
    cursor?: EventsMemberCursor,
) {
    return Effect.gen(function* () {
        const page = yield* store.work({
            serverId,
            operation: { type: "member-targets", userId, ...(cursor ? { cursor } : {}) },
        })
        if (page.type !== "member-targets") return yield* Effect.fail(new EventsHandlingError({ stage: "response" }))
        let considered = 0,
            evidence: Effect.Success<ReturnType<typeof readNativeMember>> | undefined
        for (const target of page.targets.slice(0, eventsPassBudget)) {
            // One read of the member decides every target of the pass
            evidence ??= yield* readNativeMember(client, serverId, userId)
            if (evidence.member) return { considered, restart: false, nextCursor: undefined }
            const observation = yield* store.work({
                serverId,
                operation: {
                    type: "observe",
                    ...target,
                    originServerId: evidence.originServerId,
                    observedAt: yield* Clock.currentTimeMillis,
                    memberAbsent: true,
                },
            })
            considered++
            if (observation.type !== "progress")
                return yield* Effect.fail(new EventsHandlingError({ stage: "response" }))
            // A stale account or occurrence fence requires new discovery and a new native read.
            if (!observation.recorded) return { considered, restart: true, nextCursor: undefined }
        }
        return { considered, restart: false, nextCursor: page.nextCursor }
    })
}
export function startEventsWorker(store: EventsStore, publishing: PublishingStore, serverId: string, client: Client) {
    return Effect.gen(function* () {
        const scope = yield* Effect.scope
        const members = new Map<string, { cursor?: EventsMemberCursor }>()
        // Whether any member of the server has an answer that a leave could free, so a server without events asks nothing at each leave
        const answered = createHeldAnswer(
            store
                .work({ serverId, operation: { type: "answered" } })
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
                    for (const key of members.keys()) yield* memberWorker.offer(key)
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
        const memberWorker: {
            readonly offer: (key: string) => Effect.Effect<boolean>
            readonly has: (key: string) => boolean
        } = yield* startKeyedWorker(100, (key: string) =>
            Effect.gen(function* () {
                const hint = members.get(key)
                if (!(yield* answered.ask)) {
                    members.delete(key)
                    return
                }
                yield* processEventsMemberPass(store, serverId, client, key, hint?.cursor).pipe(
                    Effect.tap((result) =>
                        Effect.sync(() => {
                            if (members.get(key) !== hint) return
                            if (result.restart && hint) delete hint.cursor
                            else if (result.nextCursor && hint) hint.cursor = result.nextCursor
                            else members.delete(key)
                        }),
                    ),
                    Effect.catchCause((cause) =>
                        Cause.hasInterrupts(cause)
                            ? Effect.failCause(cause)
                            : warnFailure(
                                  "Event membership work paused. Recorded account fences remain available",
                                  cause,
                              ),
                    ),
                )
                // A notification arriving during this page gets its own bounded discovery pass.
                if (members.has(key) && members.get(key) !== hint) yield* memberWorker.offer(key)
                if (members.size > 0) yield* ensureRetryTimer
            }),
        )
        let promotionCursor: EventsMemberCursor | undefined
        // Slow leave cleanup cannot block the independent due and promotion discovery budget.
        const serverWorker = yield* startSignalledWorker(
            Effect.suspend(() => processEventsPass(store, publishing, serverId, client, promotionCursor)).pipe(
                Effect.tap((result) =>
                    Effect.sync(() => {
                        promotionCursor = result.promotionCursor
                    }),
                ),
            ),
            Effect.logWarning("Event work paused. Retained status and reconciliation remain available"),
        )
        const notify = () =>
            Effect.suspend(() => {
                answered.changed()
                return serverWorker.wake
            })
        const notifyMember = (userId: string) =>
            Effect.gen(function* () {
                if (yield* answered.surelyNot) return
                if (!members.has(userId) && members.size >= 100) {
                    yield* Effect.logWarning("Event membership discovery hint capacity reached")
                    return
                }
                // Replacing the hint keeps a newer notification distinct from an in-flight page.
                members.set(userId, {})
                yield* memberWorker.offer(userId)
                yield* ensureRetryTimer
            })
        // Cards whose reactions are read again a while after one could not be recorded. One that fails meanwhile gets a check of its own
        const waiting = new Set<string>()
        const later = (cardMessageId: string, check: Effect.Effect<void, unknown>) =>
            Effect.suspend(() => {
                if (waiting.has(cardMessageId)) return Effect.void
                waiting.add(cardMessageId)
                return Effect.gen(function* () {
                    for (const wait of READ_AGAIN_MS) {
                        yield* Effect.sleep(wait)
                        waiting.delete(cardMessageId)
                        const read = yield* check.pipe(
                            Effect.as(true),
                            Effect.catchCause((cause) =>
                                Cause.hasInterrupts(cause)
                                    ? Effect.failCause(cause)
                                    : warnFailure("Reactions on an event card could not be read again", cause).pipe(
                                          Effect.as(false),
                                      ),
                            ),
                        )
                        if (read || waiting.has(cardMessageId)) return
                        waiting.add(cardMessageId)
                    }
                    waiting.delete(cardMessageId)
                }).pipe(Effect.forkIn(scope), Effect.asVoid)
            })
        return { notify, notifyMember, later }
    })
}
