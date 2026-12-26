import { Permissions, type Client } from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Effect, Exit, Fiber } from "effect"
import type { GreetingsStore } from "./welcome-store.ts"
import { greetingsBinding, processGreetingsCandidate } from "./welcome.ts"
import { contained, warnFailure } from "./contained.ts"
import { channelFix } from "./dashboard-fix.ts"
import { replyPrefix } from "./general-settings.ts"
import { code } from "./reply-style.ts"
import { postServerNote } from "./install-note.ts"
import { readAuthenticatedBotId, shareServerReads } from "./safety-permissions.ts"
import { WelcomePermissionError } from "./welcome-permissions.ts"
import { startKeyedWorker } from "./signalled-worker.ts"

export const greetingsCandidateBudget = 20
/** Pages of waiting rows one pass reads at most, so pages without due candidates cannot extend a pass */
export const greetingsPagesPerPass = 10

/** Whether a greeting waits because of its channel, which only staff can change */
function channelRefused(cause: Cause.Cause<unknown>) {
    const error = Cause.squash(cause)
    return (
        error instanceof WelcomePermissionError &&
        (error.stage === "destination" ||
            (error.operation === "channel" && (error.kind === "notFound" || error.status === 403)))
    )
}
/**
 * Names the fix to the server once, since nothing else shows staff that their greetings stopped. noted holds the channels a note was
 * posted for, until a greeting goes out there again
 */
function noteChannel(
    client: Client,
    serverId: string,
    candidate: Parameters<typeof processGreetingsCandidate>[3],
    channelId: string,
    noted: Set<string>,
) {
    return contained(
        Effect.gen(function* () {
            const fix = yield* channelFix(client, serverId, yield* readAuthenticatedBotId(client), channelId, {
                permissions:
                    Permissions.ViewChannel |
                    Permissions.SendMessages |
                    (candidate.hasEmbed ? Permissions.EmbedLinks : 0n),
            })
            if (!fix) return
            noted.add(channelId)
            const name = candidate.route === "goodbye" ? "goodbye" : "welcome"
            yield* postServerNote(client, serverId, {
                title: `The ${name} message cannot be posted`,
                description: fix,
                fields: [
                    [
                        "Or choose another channel",
                        code(`${replyPrefix(serverId, serverId)}${name} set #channel <text>`),
                    ],
                ],
            })
        }),
        "A note about a greeting channel could not be posted",
    )
}
/** How long the greetings of a channel NeonFlux cannot post in wait: A minute at first, and twice as long after each further try, up to an hour */
const CHANNEL_WAIT_MS = 60000,
    CHANNEL_WAIT_MAX_MS = 3600000
export function processGreetingsPass(
    store: GreetingsStore,
    serverId: string,
    client: Client,
    userId?: string,
    noted = new Set<string>(),
    /** The channels nothing could be posted in at the last tries, with how many tries in a row */
    blocked = new Map<string, number>(),
) {
    return Effect.gen(function* () {
        // The channels this pass found closed, whose greetings were put off together
        const closed = new Set<string>()
        let cursor: string | undefined
        let scanAt: number | undefined
        let considered = 0,
            pages = 0
        let nextWakeAt: number | undefined
        // Due waiting rows outside this bounded discovery pass need a later pass, not a zero-delay scan loop.
        const eligibility = (nextCheckAt: number | undefined, now: number) =>
            nextCheckAt === undefined ? undefined : Math.max(nextCheckAt, now + (nextCheckAt <= now ? 60000 : 0))
        // The earliest eligibility deadline seen in this pass, including rows this pass deferred
        const keep = (wake: number | undefined) => {
            if (wake !== undefined && (nextWakeAt === undefined || wake < nextWakeAt)) nextWakeAt = wake
        }
        do {
            const page = yield* store.pending({
                serverId,
                ...(userId ? { userId } : {}),
                ...(cursor ? { cursor, scanAt: scanAt! } : {}),
            })
            scanAt = page.scanAt
            const now = yield* Clock.currentTimeMillis
            const eligibilityWake = eligibility(page.nextCheckAt, now)
            if (page.nextClaimAt > now)
                return {
                    considered,
                    nextWakeAt: page.candidates.length
                        ? page.nextClaimAt
                        : Math.max(page.nextClaimAt, eligibilityWake ?? 0),
                }
            for (const candidate of page.candidates) {
                if (candidate.channelId && closed.has(candidate.channelId)) continue
                if (considered >= greetingsCandidateBudget)
                    return { considered, nextWakeAt: (yield* Clock.currentTimeMillis) + 60000 }
                considered++
                const result = yield* Effect.exit(
                    processGreetingsCandidate(store, serverId, client, candidate).pipe(shareServerReads),
                )
                if (Exit.isFailure(result) && Cause.hasInterrupts(result.cause))
                    return yield* Effect.failCause(result.cause)
                const channelId = candidate.channelId
                if (channelId && Exit.isSuccess(result) && result.value === "sent") {
                    noted.delete(channelId)
                    blocked.delete(channelId)
                }
                const refusedChannel =
                    channelId && Exit.isFailure(result) && channelRefused(result.cause) ? channelId : undefined
                if (refusedChannel && !noted.has(refusedChannel))
                    yield* noteChannel(client, serverId, candidate, refusedChannel, noted)
                if (Exit.isFailure(result)) {
                    let wait: { channelWaitMs?: number } = {}
                    if (refusedChannel) {
                        const tries = blocked.get(refusedChannel) ?? 0
                        blocked.set(refusedChannel, tries + 1)
                        closed.add(refusedChannel)
                        wait = {
                            channelWaitMs: Math.min(CHANNEL_WAIT_MAX_MS, CHANNEL_WAIT_MS * 2 ** Math.min(tries, 6)),
                        }
                    }
                    // Only unclaimed candidates can defer. An already reserved delivery cannot replay.
                    yield* store
                        .defer({ ...greetingsBinding(serverId, candidate), reason: "eligibility", ...wait })
                        .pipe(
                            Effect.catchCause((cause) =>
                                Cause.hasInterrupts(cause)
                                    ? Effect.failCause(cause)
                                    : warnFailure(
                                          "Greeting eligibility deferred. Inspect delivery status for claimed uncertainty",
                                          cause,
                                      ),
                            ),
                        )
                }
                // Fetch the next server pacing bound before considering another write.
                const pace = yield* store.pending({ serverId, ...(userId ? { userId } : {}) })
                const paced = yield* Clock.currentTimeMillis
                if (pace.nextClaimAt > paced) return { considered, nextWakeAt: pace.nextClaimAt }
                keep(eligibility(pace.nextCheckAt, paced))
            }
            keep(eligibilityWake)
            cursor = page.nextCursor
        } while (cursor && considered < greetingsCandidateBudget && ++pages < greetingsPagesPerPass)
        return {
            considered,
            ...(cursor
                ? { nextWakeAt: (yield* Clock.currentTimeMillis) + 60000 }
                : nextWakeAt !== undefined
                  ? { nextWakeAt }
                  : {}),
        }
    })
}

export function startGreetingsWorker(store: GreetingsStore, serverId: string, client: Client) {
    return Effect.gen(function* () {
        const scope = yield* Effect.scope
        const noted = new Set<string>(),
            blocked = new Map<string, number>()
        let timer: Fiber.Fiber<void, never> | undefined
        let scheduledAt: number | undefined
        let discoveryCursor: string | undefined
        let discoveryScanAt: number | undefined
        const worker: {
            readonly offer: (key: string) => Effect.Effect<boolean>
            readonly has: (key: string) => boolean
        } = yield* startKeyedWorker(1001, (key: string) =>
            Effect.gen(function* () {
                const result = yield* Effect.gen(function* () {
                    if (
                        discoveryScanAt !== undefined &&
                        (yield* Clock.currentTimeMillis) - discoveryScanAt >= 86400000
                    ) {
                        discoveryCursor = undefined
                        discoveryScanAt = undefined
                    }
                    let cursor = key === "server" ? discoveryCursor : undefined
                    let scanAt = key === "server" ? discoveryScanAt : undefined
                    for (let pages = 0; pages < 2; pages++) {
                        const found = yield* store.discover({
                            serverId,
                            ...(key !== "server" ? { userId: key } : {}),
                            ...(cursor ? { cursor, scanAt: scanAt! } : {}),
                        })
                        scanAt = found.scanAt
                        cursor = found.nextCursor
                        if (!cursor) break
                    }
                    if (key === "server") {
                        discoveryCursor = cursor
                        discoveryScanAt = cursor ? scanAt : undefined
                    }
                    const pass = yield* processGreetingsPass(
                        store,
                        serverId,
                        client,
                        key === "server" ? undefined : key,
                        noted,
                        blocked,
                    )
                    return cursor
                        ? {
                              ...pass,
                              nextWakeAt: Math.min(
                                  pass.nextWakeAt ?? Infinity,
                                  (yield* Clock.currentTimeMillis) + 60000,
                              ),
                          }
                        : pass
                }).pipe(
                    Effect.catchCause((cause) =>
                        Cause.hasInterrupts(cause)
                            ? Effect.failCause(cause)
                            : Effect.sync(() => {
                                  if (key === "server") {
                                      discoveryCursor = undefined
                                      discoveryScanAt = undefined
                                  }
                              }).pipe(
                                  Effect.andThen(
                                      warnFailure(
                                          "Greeting worker paused. Retained delivery status remains available",
                                          cause,
                                      ),
                                  ),
                                  Effect.andThen(Clock.currentTimeMillis),
                                  Effect.map((now) => ({ considered: 0, nextWakeAt: now + 60000 })),
                              ),
                    ),
                )
                if (
                    result &&
                    result.nextWakeAt !== undefined &&
                    (scheduledAt === undefined || result.nextWakeAt < scheduledAt)
                ) {
                    if (timer) yield* Fiber.interrupt(timer)
                    scheduledAt = result.nextWakeAt
                    const wait = Math.max(0, result.nextWakeAt - (yield* Clock.currentTimeMillis))
                    timer = yield* Effect.sleep(`${wait} millis`).pipe(
                        Effect.andThen(
                            Effect.sync(() => {
                                scheduledAt = undefined
                            }),
                        ),
                        Effect.andThen(notify()),
                        Effect.forkIn(scope, { startImmediately: true }),
                    )
                }
            }),
        )
        const notify = (userId?: string): Effect.Effect<void> => worker.offer(userId ?? "server").pipe(Effect.asVoid)
        yield* notify()
        return { notify }
    })
}
