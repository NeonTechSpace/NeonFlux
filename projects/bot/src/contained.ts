import { errors, ignoreNotFound, type Client } from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Effect, type Context, type Scope } from "effect"
import { noteTrouble } from "./trouble.ts"
import { codes, errorTags, operations, reasons, routes, stages } from "./cause-fields.ts"

// The fields of a non-SDK failure that say what failed, each kept only when its value is one cause-fields.ts lists or an HTTP status
const known = (values: ReadonlySet<string>) => (value: unknown) =>
    typeof value === "string" && values.has(value) ? value : undefined
const causeFields: Record<string, (value: unknown) => string | number | undefined> = {
    code: known(codes),
    status: (value) =>
        Number.isInteger(value) && Number(value) >= 100 && Number(value) <= 599 ? Number(value) : undefined,
    stage: known(stages),
    operation: known(operations),
    route: known(routes),
    reason: known(reasons),
}
const failureName = (error: unknown) => {
    if (typeof error !== "object" || error === null) return typeof error
    const tag = (error as { _tag?: unknown })._tag,
        name = error.constructor?.name
    return known(errorTags)(tag) ?? known(errorTags)(name) ?? "unknown"
}

/**
 * A short summary of why work failed, as log annotations: The failure's tag or class, whether it was a defect, and its code,
 * status, stage, operation, route, reason and outcome, except that an SDK error has no operation. SDK errors use Fluxerly's
 * PII-free errors.inspect summary; non-SDK errors keep only known names from cause-fields.ts or an HTTP status, and an unknown
 * class is named unknown. It never holds a message, a body or any other field, so no token, message text or member name reaches
 * the log. It takes a Cause or a failure
 */
export function causeSummary(failure: unknown): Record<string, string | number | boolean> {
    try {
        const cause = Cause.isCause(failure) ? failure : Cause.fail(failure),
            error = Cause.squash(cause)
        const defect = !Cause.hasFails(cause) && Cause.hasDies(cause)
        const inspected = errors.inspect(cause)
        if (inspected.tag !== undefined) {
            // An SDK error keeps its tag, status, reason and outcome, but not which SDK method it came from
            const summary: Record<string, string | number | boolean> = {
                "cause.error": inspected.tag,
                "cause.defect": defect,
            }
            if (inspected.status !== undefined) summary["cause.status"] = inspected.status
            if (inspected.reason !== undefined) summary["cause.reason"] = inspected.reason
            if (inspected.outcome !== undefined) summary["cause.outcome"] = inspected.outcome
            return summary
        }
        const summary: Record<string, string | number | boolean> = {
            "cause.error": failureName(error),
            "cause.defect": defect,
        }
        if (typeof error === "object" && error !== null) {
            for (const [field, keep] of Object.entries(causeFields)) {
                const value = keep((error as Record<string, unknown>)[field])
                if (value !== undefined) summary[`cause.${field}`] = value
            }
        }
        return summary
    } catch {
        // A failure whose fields cannot be read is named only as unknown
        return { "cause.error": "unknown" }
    }
}

/** Logs a warning with the summary of the failure behind it, and counts that failure for the server's problem report */
export const warnFailure = (warning: string, failure: unknown) => logFailure(Effect.logWarning(warning), failure)
export const logFailure = (warning: Effect.Effect<void>, failure: unknown) => {
    const summary = causeSummary(failure)
    return Effect.andThen(noteTrouble(summary), Effect.annotateLogs(warning, summary))
}

/** Runs an effect to completion, turning any failure but an interruption into a logged warning */
export const contained = <A, E, R>(effect: Effect.Effect<A, E, R>, warning: string) =>
    effect.pipe(
        Effect.asVoid,
        Effect.catchCause((cause) =>
            Cause.hasInterrupts(cause) ? Effect.failCause(cause) : warnFailure(warning, cause),
        ),
    )

/** How long settings that could not be read wait for each further try. The last wait repeats */
export const READ_AGAIN_MS = [60000, 120000, 300000, 600000]
/**
 * Reads what a feature keeps in memory. A failed read is tried again in the given scope until one works, so a change that was already
 * announced, or settings that were never read, do not stay unknown until the next start. A newer read ends the tries of the one before
 */
export function createLastingRead() {
    let latest = 0
    return <E, R>(read: Effect.Effect<unknown, E, R>, warning: string, scope: Scope.Scope | undefined) =>
        Effect.suspend(() => {
            const turn = ++latest
            const attempt = read.pipe(
                Effect.as(true),
                Effect.catchCause((cause) =>
                    Cause.hasInterrupts(cause)
                        ? Effect.failCause(cause)
                        : warnFailure(warning, cause).pipe(Effect.as(false)),
                ),
            )
            const again = Effect.gen(function* () {
                for (let tries = 0; ; tries++) {
                    yield* Effect.sleep(READ_AGAIN_MS[Math.min(tries, READ_AGAIN_MS.length - 1)]!)
                    if (turn !== latest || (yield* attempt)) return
                }
            })
            return Effect.flatMap(attempt, (done) =>
                done || !scope ? Effect.void : Effect.asVoid(Effect.forkIn(again, scope)),
            )
        })
}

/** How long an answer that nobody uses a feature holds, and one that somebody does */
const HELD_NO_MS = 3600000,
    HELD_YES_MS = 600000
/**
 * Remembers whether a feature has anyone it would have to look after, so events that come for every member ask the backend only where that is so.
 * The bot itself records every sign-up and answer, and says so with changed. A question that failed counts as yes
 */
export function createHeldAnswer<E, R>(question: Effect.Effect<boolean, E, R>) {
    let answer = true,
        until = 0
    return {
        ask: Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis
            if (now < until) return answer
            answer = yield* question
            until = now + (answer ? HELD_YES_MS : HELD_NO_MS)
            return answer
        }).pipe(Effect.catch(() => Effect.succeed(true))),
        surelyNot: Effect.map(Clock.currentTimeMillis, (now) => !answer && now < until),
        changed: () => {
            if (!answer) until = 0
        },
    }
}

/** Posts a short note in a channel and deletes it again after a while, beside the work that posted it. gone runs once it was deleted */
export const passingNote = (
    client: Client,
    channelId: string,
    message: Parameters<Client["messages"]["send"]>[1],
    showMs: number,
    scope: Scope.Scope | undefined,
    services: Context.Context<never> | undefined,
    gone: Effect.Effect<void> = Effect.void,
) =>
    client.messages
        .send(channelId, message, { timeoutMs: 5000 })
        .pipe(
            Effect.flatMap((sent) =>
                forkContained(
                    Effect.sleep(`${showMs} millis`).pipe(
                        Effect.andThen(client.messages.delete(sent, { timeoutMs: 5000 })),
                        ignoreNotFound(),
                        Effect.ensuring(gone),
                    ),
                    "A short note could not be deleted",
                    scope,
                    services,
                ),
            ),
        )

/** Starts a contained effect in the runtime's scope with its services, or detached before the runtime started */
export const forkContained = <E, R>(
    effect: Effect.Effect<void, E, R>,
    warning: string,
    scope: Scope.Scope | undefined,
    services: Context.Context<never> | undefined,
) => {
    const work = services ? Effect.provideContext(contained(effect, warning), services) : contained(effect, warning)
    return Effect.asVoid(scope ? Effect.forkIn(work, scope) : Effect.forkDetach(work))
}
