import { ROLE_PICKER_PAGE, type RolePickerReadyJob } from "@neonflux/contracts/role-picker"
import type { Client } from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Effect, Exit } from "effect"
import type { RolesStore } from "./roles-store.ts"
import { rolePickerDisplay, type RolePickerStore } from "./rolepicker-store.ts"
import type { RolePickerWatch } from "./rolepicker-watch.ts"
import { contained } from "./contained.ts"
import { evaluateRoleRequest, inLine, roleMemberContext, withRoleMember } from "./roles.ts"
import { shareServerReads } from "./safety-permissions.ts"

/** Members whose requests run beside each other, and different roles of one member. Fluxer keeps the changes of one member apart itself */
const MEMBERS_AT_ONCE = 4,
    ROLES_AT_ONCE = 5
/** No further request of a member starts after this long, so the server's other dashboard work gets its turn */
const PASS_MS = 3000
type MemberRead = Effect.Success<ReturnType<typeof roleMemberContext>>
/** Requests that go one after another: Those for one role, and those for a menu with one choice, where the next choice replaces the last */
const chainOf = ({ operation, single }: RolePickerReadyJob) =>
    operation.type === "lookup" ? "lookup" : single ? `menu ${operation.menu}` : `role ${operation.roleId}`

// Website member requests from the dashboard job queue. The bot reads the member fresh, the backend decides with the current menus,
// access lists and role rules, and role writes use the shared role lifecycle with one-time claims and no replay of uncertain outcomes
export function processRolePickerPass(
    store: RolePickerStore,
    roles: RolesStore,
    serverId: string,
    client: Client,
    watch?: RolePickerWatch,
) {
    /** Handles the requests of one member. ready says whether another one may still start in this pass */
    const handleMember = (actorId: string, own: readonly RolePickerReadyJob[], ready: () => Effect.Effect<boolean>) =>
        Effect.gen(function* () {
            const first = yield* Effect.cached(roleMemberContext(client, serverId, actorId))
            // The member's roles with every change that Fluxer confirmed. Each answer to the website carries all of them, whichever change was
            // done first
            let held: Set<string> | undefined
            // The roles that went, whose reactions on role panels in chat would go on saying that the member has them
            const gone = new Set<string>()
            const learn = (before: MemberRead, after: MemberRead) => {
                const now = (held ??= new Set(before.context.roleIds)),
                    kept = new Set(after.context.roleIds)
                for (const id of before.context.roleIds)
                    if (!kept.has(id)) {
                        now.delete(id)
                        gone.add(id)
                    }
                for (const id of kept) if (!before.context.roleIds.includes(id)) now.add(id)
            }
            /** Handles one request and answers how the member stands after it, which the next request of its chain goes on with */
            const handle = (job: RolePickerReadyJob, known: MemberRead | undefined, again = false) =>
                Effect.gen(function* () {
                    if ((yield* Clock.currentTimeMillis) >= job.expiresAt) return known
                    // The same fresh read supplies the server's role names, which the backend keeps for menu roles only
                    const fresh = known ?? (yield* again ? roleMemberContext(client, serverId, actorId) : first)
                    const started = yield* store.start({
                        serverId,
                        jobId: job.id,
                        actorId,
                        context: fresh.context,
                        display: rolePickerDisplay(serverId, fresh.authority.roles),
                    })
                    const operation = started.job.operation
                    // Lookups finish at start with the member's role IDs. Refused requests are already recorded with their reason
                    if (!started.proceed || operation.type === "lookup") {
                        if (operation.type === "lookup")
                            yield* watch?.shown(actorId, fresh.context.roleIds) ?? Effect.void
                        return fresh
                    }
                    const applied = yield* Effect.exit(
                        evaluateRoleRequest(
                            roles,
                            serverId,
                            client,
                            { sourceId: `picker_${job.id}`, createdAt: job.createdAt },
                            actorId,
                            {
                                type: "pick",
                                jobId: job.id,
                                menu: operation.menu,
                                roleId: operation.roleId,
                                selected: operation.type === "claim",
                            },
                            actorId,
                            false,
                            fresh.context.joinedAt,
                            undefined,
                            fresh,
                        ),
                    )
                    if (Exit.isFailure(applied) && Cause.hasInterrupts(applied.cause))
                        return yield* Effect.failCause(applied.cause)
                    // The backend decides applied or failed from the member's roles after the change and the recorded attempts. A change
                    // that Fluxer confirmed is known without another read
                    const outcome = Exit.isSuccess(applied) ? applied.value.outcome : undefined,
                        after = outcome?.observed ?? (yield* roleMemberContext(client, serverId, actorId))
                    learn(fresh, after)
                    yield* inLine(
                        client,
                        `picked:${serverId}:${actorId}`,
                        Effect.suspend(() => {
                            const roleIds = [...held!]
                            return store
                                .complete({
                                    serverId,
                                    jobId: job.id,
                                    actorId,
                                    context: { ...after.context, roleIds },
                                    display: rolePickerDisplay(serverId, after.authority.roles),
                                    ...(outcome?.retryAfterMs !== undefined ? { waited: true as const } : {}),
                                })
                                .pipe(Effect.tap(() => watch?.shown(actorId, roleIds) ?? Effect.void))
                        }),
                    )
                    return after
                }).pipe(
                    Effect.catchCause((cause) =>
                        Cause.hasInterrupts(cause)
                            ? Effect.failCause(cause)
                            : store.fail({ serverId, jobId: job.id }).pipe(
                                  Effect.catch(() => Effect.void),
                                  Effect.as(undefined),
                              ),
                    ),
                )
            const chains = Map.groupBy(own, chainOf),
                lookups = chains.get("lookup") ?? []
            chains.delete("lookup")
            yield* Effect.forEach(
                chains.values(),
                (chain) =>
                    Effect.gen(function* () {
                        let known: MemberRead | undefined
                        for (const job of chain) {
                            if (!(yield* ready())) return
                            known = yield* handle(job, known)
                        }
                    }),
                { concurrency: ROLES_AT_ONCE, discard: true },
            )
            // A lookup answers with what the changes before it left
            for (const job of lookups) {
                if (!(yield* ready())) break
                yield* handle(job, undefined, chains.size > 0)
            }
            const dropped = [...gone].filter((id) => !held?.has(id))
            if (!dropped.length) return
            const { context } = yield* roleMemberContext(client, serverId, actorId, actorId, false, true),
                { panels } = yield* roles.memberQuery({ serverId, context })
            yield* Effect.forEach(
                panels.flatMap(({ kind, published }) =>
                    kind === "reaction" && published
                        ? published.mappings
                              .filter((mapping) => dropped.includes(mapping.roleId))
                              .map(({ emoji }) => ({ emoji, id: published.messageId, channelId: published.channelId }))
                        : [],
                ),
                // Most of these were never there, and without Manage messages they stay
                ({ emoji, ...message }) =>
                    client.messages
                        .removeUserReaction(message, emoji, actorId, { timeoutMs: 5000 })
                        .pipe(Effect.ignore),
                { concurrency: 5, discard: true },
            )
        })
    return Effect.gen(function* () {
        const { jobs } = yield* store.ready({ serverId, limit: ROLE_PICKER_PAGE }),
            until = (yield* Clock.currentTimeMillis) + PASS_MS
        let left = jobs.length
        yield* Effect.forEach(
            Map.groupBy(jobs, (job) => job.actorId),
            ([actorId, own]) => {
                let begun = false
                // The first one always runs, so a slow Fluxer never keeps the queue from moving
                const ready = () =>
                    Effect.map(Clock.currentTimeMillis, (now) => {
                        if (begun && now >= until) return false
                        begun = true
                        left--
                        return true
                    })
                // Whatever goes wrong for one member never cuts off the changes of the others
                return contained(
                    withRoleMember(client, actorId, handleMember(actorId, own, ready), serverId),
                    "Role picker requests of a member stopped",
                )
            },
            { concurrency: MEMBERS_AT_ONCE, discard: true },
        )
        // Requests left over, or a full page that may have a successor, run after the server's other dashboard work
        return left > 0 || jobs.length >= ROLE_PICKER_PAGE ? JSON.stringify(jobs.map((job) => job.id)) : undefined
    }).pipe(shareServerReads)
}
