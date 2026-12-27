import type { ModerationActor } from "@neonflux/contracts/shared"
import { ROLES_WAIT_RETRY_MS } from "@neonflux/contracts/roles"
import type { Client } from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Deferred, Effect, Exit, Stream } from "effect"
import { warnFailure } from "./contained.ts"
import { readNativeMember } from "./member-evidence.ts"
import { backgroundRoleWork, giveJoinRoles, joinRolesRefusal, roleEventSource } from "./roles.ts"
import type { RolesStore } from "./roles-store.ts"
import { shareServerReads } from "./safety-permissions.ts"
import { startSignalledWorker } from "./signalled-worker.ts"

/** One role a second leaves half of Fluxer's 20 role additions per server every 10 seconds to members who join or pick a role meanwhile */
const PACE_MS = 1000
/** Pages of ten members one pass handles before the dispatcher wakes it again */
const PAGES_PER_PASS = 10
/** Members one request of a catch-up names, whose roles come along */
const CATCHUP_PAGE = 50

/** Runs a member's pass behind the server's earlier role work, and lets newcomers go before the next one */
const inTurn = (client: Client, serverId: string, work: Effect.Effect<void, unknown>) =>
    Effect.gen(function* () {
        const done = yield* Deferred.make<void>()
        yield* backgroundRoleWork(client, serverId, work.pipe(Effect.ensuring(Deferred.succeed(done, undefined))))
        yield* Deferred.await(done)
    })

/**
 * Gives one waiting member their autoroles. Someone who left or rejoined needs none here, a member who is still held back stays on the list,
 * and anything that may pass, such as a lost connection, is tried again later
 */
function settleMember(
    store: RolesStore,
    serverId: string,
    client: Client,
    waiting: { readonly userId: string; readonly joinedAt: string },
) {
    const { userId, joinedAt } = waiting
    const settle = (done: boolean, until?: number) =>
        store.waits({
            serverId,
            operation: { type: "settle", userId, joinedAt, done, ...(until !== undefined ? { until } : {}) },
        })
    return Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis,
            { member } = yield* readNativeMember(client, serverId, userId)
        if (!member || member.joinedAt !== joinedAt) {
            yield* settle(true)
            return 0
        }
        const until = Date.parse(member.communicationDisabledUntil ?? "")
        if (until > now) {
            yield* settle(false, until)
            return 0
        }
        // A bot gets its roles as a server policy, checked against the owner like on joining
        const actorId = member.isBot ? (yield* client.guilds.getOrFetch(serverId)).ownerId : userId
        const given = yield* Effect.exit(
            giveJoinRoles(
                store,
                serverId,
                client,
                roleEventSource("joinlater", userId, joinedAt, String(now)),
                userId,
                actorId,
                member.isBot,
                joinedAt,
            ),
        )
        if (Exit.isSuccess(given)) {
            yield* settle(true)
            return given.value
        }
        if (Cause.hasInterrupts(given.cause)) return yield* Effect.failCause(given.cause)
        yield* settle(joinRolesRefusal(given.cause) !== "held")
        if (joinRolesRefusal(given.cause) === undefined)
            yield* warnFailure("A waiting member's autoroles could not all be given", given.cause)
        return 0
    }).pipe(
        Effect.catchCause((cause) =>
            Cause.hasInterrupts(cause)
                ? Effect.failCause(cause)
                : Effect.gen(function* () {
                      yield* warnFailure("A waiting member's autoroles are tried again later", cause)
                      yield* settle(false, (yield* Clock.currentTimeMillis) + ROLES_WAIT_RETRY_MS)
                      return 0
                  }),
        ),
    )
}

/** Gives the members on the waiting list their autoroles, one after the other. The work dispatcher wakes it once someone's turn came */
export function startAutoroleWorker(store: RolesStore, serverId: string, client: Client) {
    return Effect.gen(function* () {
        const pass = Effect.gen(function* () {
            for (let page = 0; page < PAGES_PER_PASS; page++) {
                const due = yield* store.waits({ serverId, operation: { type: "due" } })
                if (due.type !== "due" || !due.members.length) return
                for (const waiting of due.members) {
                    let given = 0
                    yield* inTurn(
                        client,
                        serverId,
                        settleMember(store, serverId, client, waiting).pipe(
                            shareServerReads,
                            Effect.map((roles) => void (given = roles)),
                        ),
                    )
                    if (given) yield* Effect.sleep(`${given * PACE_MS} millis`)
                }
            }
        })
        const { wake } = yield* startSignalledWorker(
            pass,
            Effect.logWarning("Waiting autoroles could not be read. They stay listed for the next check"),
        )
        return { notify: () => wake }
    })
}

/**
 * Looks through all members and puts the ones who lack an autorole on the waiting list. It answers how many that are. givable leaves out the
 * roles nobody can get now, such as a deleted one, which every member would lack
 */
export function catchUpAutoroles(
    store: RolesStore,
    serverId: string,
    client: Client,
    actor: ModerationActor,
    settings: {
        readonly autoroleIds: readonly string[]
        readonly reservations?: readonly { readonly userId: string; readonly roleIds: readonly string[] }[]
        readonly humansOnly: boolean
    },
    givable: readonly string[],
) {
    return Effect.gen(function* () {
        const reserved = new Map((settings.reservations ?? []).map((row) => [row.userId, row.roleIds])),
            now = yield* Clock.currentTimeMillis
        let page: { userId: string; joinedAt: string; roleIds: string[]; until?: number }[] = [],
            added = 0
        const send = Effect.gen(function* () {
            if (!page.length) return
            const members = page
            page = []
            const answer = yield* store.waits({ serverId, operation: { type: "catchup", actor, members } })
            if (answer.type === "added") added += answer.added
        })
        yield* client.members.iterate(serverId, { maxItems: 200000, pageSize: 1000 }, { timeoutMs: 30000 }).pipe(
            Stream.runForEach((member) =>
                Effect.gen(function* () {
                    if (member.isBot && settings.humansOnly) return
                    const roleIds = [...settings.autoroleIds, ...(reserved.get(member.userId) ?? [])]
                    if (!roleIds.some((id) => givable.includes(id) && !member.roleIds.includes(id))) return
                    const until = Date.parse(member.communicationDisabledUntil ?? "")
                    page.push({
                        userId: member.userId,
                        joinedAt: member.joinedAt,
                        roleIds: member.roleIds.slice(0, 100),
                        ...(until > now ? { until } : {}),
                    })
                    if (page.length === CATCHUP_PAGE) yield* send
                }),
            ),
        )
        yield* send
        return added
    })
}
