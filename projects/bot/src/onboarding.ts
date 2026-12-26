import type { OnboardingView } from "@neonflux/contracts/onboarding"
import type { Client } from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Effect } from "effect"
import type { OnboardingStore } from "./onboarding-store.ts"
import { memberRoleWork, performRoleGrant, roleMemberContext } from "./roles.ts"
import { RolesStoreError, type RolesStore } from "./roles-store.ts"
import { warnFailure } from "./contained.ts"

/** The checklist is read again after ten minutes, or after a minute while it could not be read */
const VIEW_MS = 600000,
    RETRY_MS = 60000
/** Memberships seen finished in this process, so their later role changes cost nothing */
const FINISHED_LIMIT = 10000

type MemberRoles = {
    readonly userId: string
    readonly joinedAt: string
    readonly roleIds: readonly string[]
    readonly isBot: boolean
}
export type OnboardingRuntime = ReturnType<typeof createOnboardingRuntime>
/** Each running server's onboarding runtime, so dashboard changes applied by the bot reach it */
export const onboardingRuntimes = new Map<string, OnboardingRuntime>()
/** What adding the completion role did. problem is a role store refusal with its code, such as BOT_PERMISSION */
export type CompletionRole = "added" | "uncertain" | "failed" | { problem: RolesStoreError }

/**
 * The newcomer checklist of one server. Members finish steps through rules verification, role panels and the role picker, so the bot watches
 * member role changes. It keeps the checklist and the roles that finish each step in memory and asks the backend only when a member holds a
 * role for every step, or when the member runs !onboarding. The backend records a completion once, and the completion role goes through the
 * shared role ownership, so an unconfirmed role change is never repeated
 */
export function createOnboardingRuntime(store: OnboardingStore, roles: RolesStore | undefined, serverId: string) {
    let view: OnboardingView | undefined,
        loadedAt = Number.NEGATIVE_INFINITY
    // The join time each finished member finished at. A member who leaves and rejoins has a new membership to finish
    const finished = new Map<string, string>()
    // Members whose roles changed while the checklist could not be read. They are looked at once it can
    const missed = new Map<string, MemberRoles>()
    const miss = (member: MemberRoles) => {
        if (missed.size < FINISHED_LIMIT) missed.set(member.userId, member)
    }
    const read = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        // Counts as failed until it answers, so the next one may follow after a minute
        loadedAt = view ? now - VIEW_MS + RETRY_MS : now
        view = yield* store.get({ serverId })
        loadedAt = now
        return view
    })
    // Between two reads the last answer counts, also while a new one fails
    const current = Effect.gen(function* () {
        if ((yield* Clock.currentTimeMillis) - loadedAt < (view ? VIEW_MS : RETRY_MS)) return view
        const last = view
        return yield* last ? read.pipe(Effect.catch(() => Effect.succeed(last))) : read
    })
    // Members whose check waits for its turn. It reads the member when it starts, so a role change meanwhile needs no other check
    const waiting = new Set<string>()
    const remember = (userId: string, joinedAt: string) => {
        if (finished.size >= FINISHED_LIMIT) finished.delete(finished.keys().next().value!)
        finished.set(userId, joinedAt)
    }
    // A changed checklist or completion role may concern members seen finished before
    const updated = (next: OnboardingView) =>
        Effect.gen(function* () {
            view = next
            loadedAt = yield* Clock.currentTimeMillis
            finished.clear()
        })
    /**
     * Reads the member fresh, records their progress and adds the completion role once. It runs in the member's line, which the caller takes
     * with memberRoleWork, so it never holds the event handlers while the member's other role work runs
     */
    const check = (client: Client, userId: string) =>
        Effect.gen(function* () {
            const fresh = yield* roleMemberContext(client, serverId, userId)
            const progress = yield* store.member({ serverId, context: fresh.context })
            if (progress.complete) remember(userId, fresh.context.joinedAt)
            if (!progress.grant || !roles) return { progress }
            const grant = progress.grant
            const role: CompletionRole = yield* Effect.gen(function* () {
                const result = yield* roles.evaluate({
                    serverId,
                    sourceId: grant.sourceId,
                    createdAt: yield* Clock.currentTimeMillis,
                    context: fresh.context,
                    operation: { type: "onboarding", roleId: grant.roleId },
                })
                if (!result.grant) return result.status === "blocked" ? ("uncertain" as const) : ("added" as const)
                const outcome = yield* performRoleGrant(
                    roles,
                    serverId,
                    client,
                    result.grant,
                    userId,
                    false,
                    "Newcomer checklist finished",
                )
                return outcome.outcome === "succeeded"
                    ? ("added" as const)
                    : outcome.outcome === "failed"
                      ? ("failed" as const)
                      : ("uncertain" as const)
            }).pipe(
                Effect.catchIf(
                    (error) => error instanceof RolesStoreError && error.status === 403,
                    (error) => Effect.succeed({ problem: error as RolesStoreError }),
                ),
            )
            return { progress, role }
        })
    const unchecked = Effect.catchCause((cause: Cause.Cause<unknown>) =>
        Cause.hasInterrupts(cause)
            ? Effect.failCause(cause)
            : warnFailure("Newcomer checklist progress could not be checked. The member can run !onboarding", cause),
    )
    const memberUpdated = (client: Client, member: MemberRoles): Effect.Effect<void, unknown> =>
        Effect.gen(function* () {
            if (member.isBot || finished.get(member.userId) === member.joinedAt) return
            const checklist = yield* current.pipe(Effect.tapError(() => Effect.sync(() => miss(member))))
            if (!checklist) return miss(member)
            const before = [...missed.values()]
            missed.clear()
            for (const other of before)
                if (other.userId !== member.userId) yield* memberUpdated(client, other).pipe(unchecked)
            if (
                !checklist.settings.enabled ||
                !checklist.roleSteps.length ||
                !checklist.roleSteps.every((ids) => ids.some((id) => member.roleIds.includes(id)))
            )
                return
            if (waiting.has(member.userId)) return
            waiting.add(member.userId)
            yield* memberRoleWork(
                client,
                serverId,
                member.userId,
                Effect.sync(() => waiting.delete(member.userId)).pipe(
                    Effect.andThen(check(client, member.userId)),
                    unchecked,
                ),
            )
        })
    return {
        current,
        /** The checklist as it is now, for staff who ask for it */
        read,
        updated,
        check,
        /** A channel was deleted. A link step to it leaves what members see */
        channelDeleted: (channelId: string) =>
            current.pipe(
                Effect.flatMap((checklist) =>
                    checklist?.settings.steps.some((step) => step.type === "link" && step.channelId === channelId)
                        ? store.gone({ serverId, channelIds: [channelId] })
                        : Effect.void,
                ),
                Effect.asVoid,
            ),
        reload: () =>
            Effect.suspend(() => {
                loadedAt = Number.NEGATIVE_INFINITY
                finished.clear()
                return current
            }).pipe(Effect.asVoid),
        /** A gateway member update. Only a member who may have just finished the last step causes a backend request */
        memberUpdated: (client: Client, member: MemberRoles) => memberUpdated(client, member).pipe(unchecked),
    }
}
/** Registers a server's runtime while its scope is open. The checklist is read on first use */
export function registerOnboardingRuntime(serverId: string, runtime: OnboardingRuntime) {
    return Effect.gen(function* () {
        onboardingRuntimes.set(serverId, runtime)
        yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
                if (onboardingRuntimes.get(serverId) === runtime) onboardingRuntimes.delete(serverId)
            }),
        )
    })
}
