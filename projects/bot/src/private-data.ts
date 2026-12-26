import { dashboardPage } from "./signalled-worker.ts"
import {
    PrivateAccessReady,
    PrivateAccessRecordResult,
    PrivateDataExecuteResult,
    type PrivateAccessAnswer,
    type PrivateDataExecuteRequest,
} from "@neonflux/contracts/private-data"
import { permissionBits, type Client } from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Effect, Schema } from "effect"
import { createBackendRequest } from "./backend-http.ts"
import type { BackendConfig } from "./config.ts"
import { readNativeMember } from "./member-evidence.ts"
import { performActionGrant, sendAppealDecision } from "./moderation.ts"
import type { ModerationStore } from "./moderation-store.ts"
import { memberTimeout } from "./safety-permissions.ts"

export function createPrivateDataStore(backend: BackendConfig) {
    const request = createBackendRequest(backend)
    return {
        ready: (serverId: string) =>
            request("/private-data/ready", { serverId }).pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(PrivateAccessReady)),
            ),
        record: (serverId: string, userId: string, answer: PrivateAccessAnswer) =>
            request("/private-data/record", { serverId, userId, ...answer }).pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(PrivateAccessRecordResult)),
            ),
        execute: (payload: PrivateDataExecuteRequest) =>
            request("/private-data/execute", payload).pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(PrivateDataExecuteResult)),
            ),
    }
}
export type PrivateDataStore = ReturnType<typeof createPrivateDataStore>

/** One website viewer read fresh from Fluxer with the bot's own token: whether they own the server and which roles they hold.
 *  Permissions are not read, because only the owner and the private data role grant access */
function readPrivateAccess(client: Client, serverId: string, userId: string) {
    return Effect.gen(function* () {
        const guild = yield* client.guilds.fetch(serverId).pipe(Effect.timeout("5 seconds"))
        const { member } = yield* readNativeMember(client, serverId, userId)
        return {
            originServerId: guild.id,
            isOwner: guild.ownerId === userId,
            present: member !== undefined,
            roleIds: [...(member?.roleIds ?? [])],
        }
    })
}

/** Fresh membership, roles, administrator bit and timeout check for a private case or appeal action */
function readPrivateActionProof(
    client: Client,
    serverId: string,
    jobId: string,
    actorId: string,
): Effect.Effect<PrivateDataExecuteRequest, unknown> {
    return Effect.gen(function* () {
        const guild = yield* client.guilds.fetch(serverId).pipe(Effect.timeout("5 seconds"))
        const { member } = yield* readNativeMember(client, serverId, actorId)
        const observedAt = yield* Clock.currentTimeMillis
        if (!member) {
            return {
                originServerId: guild.id,
                serverId,
                jobId,
                actorId,
                observedAt,
                actor: {
                    originServerId: guild.id,
                    userId: actorId,
                    roleIds: [],
                    isOwner: guild.ownerId === actorId,
                    isAdministrator: false,
                    nativePermissionAuthorized: false,
                },
                present: false,
                actorTimedOut: false,
            }
        }
        const roles = yield* client.roles.fetchAll(serverId).pipe(Effect.timeout("5 seconds"))
        const bits = client.permissions.calculate({ guild, member, roles })
        return {
            originServerId: guild.id,
            serverId,
            jobId,
            actorId,
            observedAt,
            actor: {
                originServerId: guild.id,
                userId: actorId,
                roleIds: [...new Set([serverId, ...member.roleIds])],
                isOwner: guild.ownerId === actorId,
                isAdministrator: permissionBits.has(bits, "Administrator"),
                nativePermissionAuthorized: true,
            },
            present: true,
            actorTimedOut: memberTimeout(client, member, observedAt) !== "none",
        }
    })
}

/** The website's access checks and actions for private cases. Each waiting viewer and action is answered with the bot's own reads, never the viewer's sign-in */
export function processPrivateAccessPass(
    store: PrivateDataStore,
    serverId: string,
    client: Client,
    moderation?: ModerationStore,
    multi = false,
) {
    return Effect.gen(function* () {
        const ready = yield* store.ready(serverId)
        for (const { userId } of ready.checks) {
            const answer: PrivateAccessAnswer = yield* readPrivateAccess(client, serverId, userId).pipe(
                Effect.catchCause((cause) =>
                    Cause.hasInterrupts(cause) ? Effect.failCause(cause) : Effect.succeed({ failed: true as const }),
                ),
            )
            yield* store.record(serverId, userId, answer)
        }
        for (const action of ready.actions ?? []) {
            const payload: PrivateDataExecuteRequest = yield* readPrivateActionProof(
                client,
                serverId,
                action.id,
                action.actorId,
            ).pipe(
                Effect.catchCause((cause) =>
                    Cause.hasInterrupts(cause)
                        ? Effect.failCause(cause)
                        : Effect.succeed({
                              serverId,
                              jobId: action.id,
                              actorId: action.actorId,
                              failed: true as const,
                          }),
                ),
            )
            const result = yield* store.execute("failed" in payload ? payload : { ...payload, tellsAppeals: true })
            // The decision is saved, so the member hears of it once, whether or not the DM arrives
            if (result.appeal) yield* sendAppealDecision(client, serverId, result.appeal, multi)
            if (result.grant && moderation) {
                yield* performActionGrant(moderation, serverId, action.actorId, client, result.grant).pipe(
                    Effect.catchCause((cause) => (Cause.hasInterrupts(cause) ? Effect.failCause(cause) : Effect.void)),
                )
            }
        }
        return dashboardPage(ready.checks, 10) ?? dashboardPage(ready.actions ?? [])
    })
}
