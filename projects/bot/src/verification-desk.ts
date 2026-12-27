import { RolesStaffResult, type RolesStaffRequest } from "@neonflux/contracts/roles"
import {
    VERIFICATION_LIST_PAGE,
    VerificationDeskAnswerResult,
    VerificationDeskBeginResult,
    VerificationDeskFinishResult,
    VerificationDeskReadyResult,
    type VerificationDeskAnswerRequest,
    type VerificationDeskBeginRequest,
    type VerificationDeskFinishRequest,
    type VerificationDeskJob,
    type VerificationListMember,
} from "@neonflux/contracts/verification"
import { errors, permissionBits, Permissions, type Client } from "@neontechspace/fluxerly/effect"
import { Clock, Effect, Schema } from "effect"
import { createBackendRequest } from "./backend-http.ts"
import type { BackendConfig, BotConfig } from "./config.ts"
import { contained, warnFailure } from "./contained.ts"
import { clip } from "./reply-style.ts"
import { evaluateRoleRequest, roleMemberContext, withRoleMember } from "./roles.ts"
import type { RolesStore } from "./roles-store.ts"
import { readSafetyAuthority, SafetyPermissionError, shareServerReads } from "./safety-permissions.ts"
import { dashboardPage } from "./signalled-worker.ts"
import { processVerificationRequest } from "./verification.ts"
import type { VerificationStore } from "./verification-store.ts"

/** Backend client for the members on the website's verification page, and for who never has to verify */
export function createVerificationDeskStore(backend: BackendConfig) {
    const request = createBackendRequest(backend)
    const call = <A>(path: string, input: unknown, schema: Schema.Codec<A>) =>
        request(path, input).pipe(Effect.flatMap(Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })))
    return {
        ready: (serverId: string) => call("/verification/desk/ready", { serverId }, VerificationDeskReadyResult),
        answer: (input: VerificationDeskAnswerRequest) =>
            call("/verification/desk/answer", input, VerificationDeskAnswerResult),
        begin: (input: VerificationDeskBeginRequest) =>
            call("/verification/desk/begin", input, VerificationDeskBeginResult),
        finish: (input: VerificationDeskFinishRequest) =>
            call("/verification/desk/finish", input, VerificationDeskFinishResult),
        staff: (input: RolesStaffRequest) => call("/roles/staff", input, RolesStaffResult),
    }
}
export type VerificationDeskStore = ReturnType<typeof createVerificationDeskStore>

const reads = { timeoutMs: 5000 }
/** Reads who the owner is and which roles make an administrator, from the SDK's cache where it has them */
const readStaff = (client: Client, serverId: string) =>
    Effect.gen(function* () {
        const guild = yield* client.guilds.getOrFetch(serverId, reads),
            roles = yield* client.roles.getAllOrFetch(serverId, reads)
        return {
            ownerId: guild.ownerId,
            adminRoleIds: roles
                .filter((role) => permissionBits.has(role.permissions, "Administrator"))
                .map((role) => role.id)
                .sort(),
        }
    })
/** Tells the backend who never has to verify, when the bot starts and whenever a role or the owner changes that */
export function createStaffReport(store: VerificationDeskStore, serverId: string) {
    let told: string | undefined
    return (client: Client) =>
        contained(
            Effect.gen(function* () {
                const staff = yield* readStaff(client, serverId),
                    now = JSON.stringify(staff)
                if (now === told) return
                yield* store.staff({ serverId, ...staff })
                told = now
            }),
            "The website could not be told who the administrators are, so they may be asked to verify",
        )
}

type Listing = Extract<VerificationDeskJob, { kind: "list" }>
type Change = Exclude<VerificationDeskJob, Listing>
/** Members one page looks at before it says how far it came, since Fluxer cannot be asked for those who lack a role */
const SCAN_PAGES = 5,
    SCAN = 100
/** One page of the members, the newest first. Fluxer's index can lag behind, so the roles of a member the bot knows come from its cache */
function listMembers(client: Client, serverId: string, job: Listing) {
    return Effect.gen(function* () {
        const { ownerId, adminRoleIds } = yield* readStaff(client, serverId),
            members: VerificationListMember[] = []
        let offset = job.offset
        for (let page = 0; page < SCAN_PAGES; page++) {
            const found = yield* client.members.search(
                serverId,
                {
                    ...(job.text ? { query: job.text } : {}),
                    ...(job.filter === "verified" ? { roleIds: [job.roleId] } : {}),
                    isBot: false,
                    limit: SCAN,
                    offset,
                },
                reads,
            )
            // Fluxer builds its member list when it is first asked, and answers an empty page until then
            if (found.indexing) return { ok: false as const, failure: "indexing" as const }
            for (const hit of found.members) {
                const known = yield* client.members.get({ guildId: serverId, userId: hit.userId }),
                    roleIds = known?.roleIds ?? hit.roleIds,
                    role = roleIds.includes(job.roleId),
                    staff = hit.userId === ownerId || adminRoleIds.some((id) => id === serverId || roleIds.includes(id))
                offset++
                if (job.filter === "verified" ? !role : job.filter === "waiting" && (role || staff)) continue
                const name = [hit.nickname, hit.displayName, hit.username, hit.userId].find((value) => value?.trim())!
                members.push({
                    id: hit.userId,
                    name: clip(name, 100, ""),
                    username: clip(hit.username.trim() ? hit.username : hit.userId, 100, ""),
                    role,
                    ...(staff ? { staff: true as const } : {}),
                })
                if (members.length === VERIFICATION_LIST_PAGE) break
            }
            const last = offset >= found.totalResultCount || !found.members.length
            if (last || members.length === VERIFICATION_LIST_PAGE)
                return { ok: true as const, members, ...(last ? {} : { next: offset }) }
        }
        return { ok: true as const, members, next: offset }
    })
}

const ROLE_KEPT = "Fluxer kept the role. Check that NeonFlux has Manage roles and that its role is above this one"
/** Marks a member as verified or takes that back, and answers why it did not work */
function changeMember(
    store: VerificationDeskStore,
    verification: VerificationStore,
    roles: RolesStore,
    config: BotConfig,
    client: Client,
    job: Change,
) {
    const { serverId } = config,
        { id, memberId } = job
    return Effect.gen(function* () {
        const { nativePermissionAuthorized: allowed } = yield* readSafetyAuthority(client, serverId, job.actorId, {
            permission: Permissions.ManageGuild,
        })
        const { context } = yield* roleMemberContext(client, serverId, memberId),
            begun = yield* store.begin({ serverId, id, allowed, context })
        if (begun.type === "ended") return
        if (begun.type === "grant") {
            yield* processVerificationRequest(verification, roles, config, client, begun.request)
            const after = yield* roleMemberContext(client, serverId, memberId),
                { acknowledgment } = yield* roles.memberQuery({ serverId, context: after.context })
            return yield* store.finish({
                serverId,
                id,
                ...(acknowledgment.acknowledged && acknowledgment.accessRolePresent ? {} : { error: ROLE_KEPT }),
            })
        }
        const { roleId, message } = begun
        const left = yield* withRoleMember(
            client,
            memberId,
            Effect.gen(function* () {
                for (const [index, consumerKey] of begun.consumerKeys.entries())
                    yield* evaluateRoleRequest(
                        roles,
                        serverId,
                        client,
                        { sourceId: `revoke_${id}_${index}`, createdAt: yield* Clock.currentTimeMillis },
                        memberId,
                        { type: "withdraw-member", consumerKey, roleId, jobId: id },
                        job.actorId,
                        false,
                        context.joinedAt,
                    )
                const target = { guildId: serverId, userId: memberId }
                // A role that someone else gave goes as well, since a person asked for it
                if ((yield* client.members.fetch(target, reads)).roleIds.includes(roleId))
                    yield* client.members.removeRole(target, roleId, {
                        ...reads,
                        auditReason: "Verification taken back on the NeonFlux dashboard",
                    })
                return (yield* client.members.fetch(target, reads)).roleIds.includes(roleId)
            }),
            serverId,
        )
        // Without their reaction the member can react again
        yield* client.messages
            .removeUserReaction({ id: message.messageId, channelId: message.channelId }, message.emoji, memberId, reads)
            .pipe(Effect.ignore)
        yield* store.finish({ serverId, id, ...(left ? { error: ROLE_KEPT } : {}) })
    }).pipe(
        Effect.timeout("60 seconds"),
        Effect.catch((error) =>
            store
                .finish({
                    serverId,
                    id,
                    error:
                        error instanceof SafetyPermissionError && error.memberAbsent
                            ? "This member is not in the server any more"
                            : // Everything else that can be missing here belongs to the rules
                              errors.isNotFound(error) || (error instanceof SafetyPermissionError && error.notFound)
                              ? "The rules message or its channel is gone. Post the rules again first"
                              : "NeonFlux could not change this member. Try again in a minute",
                })
                .pipe(
                    Effect.andThen(
                        error instanceof SafetyPermissionError && error.memberAbsent
                            ? Effect.void
                            : warnFailure("A change on the verification page did not work", error),
                    ),
                ),
        ),
    )
}

/** Answers what people who manage the server ask for on the verification page. Changes of different members run beside each other */
export function processVerificationDeskPass(
    store: VerificationDeskStore,
    verification: VerificationStore,
    roles: RolesStore,
    config: BotConfig,
    client: Client,
) {
    const { serverId } = config
    return Effect.gen(function* () {
        const { jobs } = yield* store.ready(serverId)
        yield* Effect.forEach(
            jobs,
            (job) =>
                contained(
                    job.kind !== "list"
                        ? changeMember(store, verification, roles, config, client, job)
                        : Effect.gen(function* () {
                              const { nativePermissionAuthorized } = yield* readSafetyAuthority(
                                  client,
                                  serverId,
                                  job.actorId,
                                  { permission: Permissions.ManageGuild, cached: true },
                              )
                              return nativePermissionAuthorized
                                  ? yield* listMembers(client, serverId, job)
                                  : { ok: false as const, failure: "access" as const }
                          }).pipe(
                              Effect.timeout("15 seconds"),
                              Effect.catch(() => Effect.succeed({ ok: false as const, failure: "error" as const })),
                              Effect.flatMap((answer) => store.answer({ serverId, id: job.id, answer })),
                          ),
                    "A request of the verification page could not be answered",
                ),
            { concurrency: 4, discard: true },
        )
        return dashboardPage(jobs, 10)
    }).pipe(shareServerReads)
}
