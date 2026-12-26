import { errors, ignoreNotFound, type Client } from "@neontechspace/fluxerly/effect"
import { Cause, Effect, type Context, type Scope } from "effect"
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

/** Logs a warning with the summary of the failure behind it */
export const warnFailure = (warning: string, failure: unknown) =>
    Effect.logWarning(warning).pipe(Effect.annotateLogs(causeSummary(failure)))

/** Runs an effect to completion, turning any failure but an interruption into a logged warning */
export const contained = <A, E, R>(effect: Effect.Effect<A, E, R>, warning: string) =>
    effect.pipe(
        Effect.asVoid,
        Effect.catchCause((cause) =>
            Cause.hasInterrupts(cause) ? Effect.failCause(cause) : warnFailure(warning, cause),
        ),
    )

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
