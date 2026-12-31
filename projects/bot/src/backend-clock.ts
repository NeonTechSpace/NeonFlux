import { Clock, Effect } from "effect"

/** How far apart the two clocks may be before the bot corrects its own. An ordinary computer stays far below it */
const TOLERATED_MS = 500
/** How much two clocks may drift apart in a millisecond. Ordinary ones stay below 0.0001 */
const DRIFT = 0.0002

/**
 * How far the backend's clock is ahead of this computer's, learned from the Date header of its answers. The header holds whole seconds, so
 * one answer leaves about a second open, and each further one narrows that down. The backend refuses what was observed in its future, so on a
 * computer whose clock runs ahead every welcome, voice XP and other fresh observation would be refused
 */
export function createBackendOffset() {
    // The offset lies between these two
    let low = -Infinity,
        high = Infinity,
        learnedAt = 0
    return {
        /** An answer that left this computer's sight between sentAt and receivedAt */
        learn: (date: string | null, sentAt: number, receivedAt: number) => {
            const second = date ? Date.parse(date) : NaN
            if (!Number.isFinite(second) || receivedAt < sentAt) return
            const least = second - receivedAt,
                most = second + 1000 - sentAt,
                drifted = Math.abs(receivedAt - learnedAt) * DRIFT
            low = Math.max(low - drifted, least)
            high = Math.min(high + drifted, most)
            // One of the clocks was set anew, so what was learned before says nothing any more
            if (low > high) {
                low = least
                high = most
            }
            learnedAt = receivedAt
        },
        /** What to add to this computer's time. 0 while its clock may be right */
        current: () => {
            const offset = (low + high) / 2
            return Number.isFinite(offset) && Math.abs(offset) > TOLERATED_MS && (low > 0 || high < 0)
                ? Math.round(offset)
                : 0
        },
    }
}
export type BackendOffset = ReturnType<typeof createBackendOffset>

/** The process talks to one backend, and all of its requests go through one transport */
export const backendOffset = createBackendOffset()

/** The clock of the whole bot: This computer's, set to the backend's time. Waits and measured durations stay as they are */
export function backendClock(offset: BackendOffset, own: Clock.Clock): Clock.Clock {
    const millis = () => own.currentTimeMillisUnsafe() + offset.current(),
        nanos = () => own.currentTimeNanosUnsafe() + BigInt(offset.current()) * 1000000n
    return {
        currentTimeMillisUnsafe: millis,
        currentTimeMillis: Effect.sync(millis),
        currentTimeNanosUnsafe: nanos,
        currentTimeNanos: Effect.sync(nanos),
        monotonicTimeNanosUnsafe: () => own.monotonicTimeNanosUnsafe(),
        monotonicTimeNanos: own.monotonicTimeNanos,
        sleep: (duration) => own.sleep(duration),
    }
}
/** Runs the bot on the backend's time */
export const onBackendTime = <A, E, R>(program: Effect.Effect<A, E, R>, offset: BackendOffset = backendOffset) =>
    Effect.flatMap(Clock.Clock, (own) => Effect.provideService(program, Clock.Clock, backendClock(offset, own)))
