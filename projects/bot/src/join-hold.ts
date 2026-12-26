import { Clock, Effect, type Scope } from "effect"
import { warnFailure } from "./contained.ts"

/** Greetings and autorole refuse a join older than 15 minutes, so a held one ends then */
const HELD_MS = 900000
/** The most joins of one server that wait at once, so a raid during an outage never fills the memory */
const HELD_JOINS = 500
/** The pause before the next try, which doubles up to the last */
const FIRST_PAUSE_MS = 5000,
    LAST_PAUSE_MS = 60000

/**
 * Keeps one server's joins whose check the backend gave no answer to, and tries them again, oldest first, so members who join during a
 * short outage still get their welcome and roles. A failed try stands for every waiting join, so an outage costs one try per pause however
 * many members joined. admit answers whether the check got an answer
 */
export function createJoinHold() {
    const held: { readonly at: number; readonly admit: Effect.Effect<boolean, unknown> }[] = []
    let running = false
    const drain = Effect.gen(function* () {
        for (let pause = FIRST_PAUSE_MS; ; pause = Math.min(pause * 2, LAST_PAUSE_MS)) {
            yield* Effect.sleep(pause)
            for (let next = held[0]; next; next = held[0]) {
                if ((yield* Clock.currentTimeMillis) - next.at <= HELD_MS && !(yield* next.admit)) break
                held.shift()
            }
            if (!held.length) {
                running = false
                return
            }
        }
    })
    return (admit: Effect.Effect<boolean, unknown>, failure: unknown, scope: Scope.Scope) =>
        Effect.gen(function* () {
            if (held.length >= HELD_JOINS) return
            held.push({ at: yield* Clock.currentTimeMillis, admit })
            if (running) return
            running = true
            yield* warnFailure(
                "A member's join could not be checked. Their welcome and roles follow once the backend answers",
                failure,
            )
            yield* Effect.forkIn(drain, scope)
        })
}
