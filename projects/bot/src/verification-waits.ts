import { VERIFICATION_WAITS_PAGE } from "@neonflux/contracts/verification"
import type { RolesSettings } from "@neonflux/contracts/roles"
import { errors, Permissions, type Client, type GuildMember } from "@neontechspace/fluxerly/effect"
import { Cause, Effect, Exit } from "effect"
import type { BotConfig } from "./config.ts"
import { contained, warnFailure } from "./contained.ts"
import { serverReplyStyle } from "./general-settings.ts"
import { postServerNote } from "./install-note.ts"
import { fixSentence, permissionNames } from "./permission-fix.ts"
import { renderCard, type Card } from "./reply-style.ts"
import { readRoleAuthority } from "./role-permissions.ts"
import { roleMemberContext, verifyRolePanel, withRoleMember } from "./roles.ts"
import type { RolesStore } from "./roles-store.ts"
import {
    readAuthenticatedBotId,
    readSafetyAuthority,
    SafetyPermissionError,
    shareServerReads,
} from "./safety-permissions.ts"
import { serverLabel } from "./server-scope.ts"
import { startSignalledWorker } from "./signalled-worker.ts"
import type { VerificationStore } from "./verification-store.ts"

/** Pages of ten members one pass handles before the dispatcher wakes it again */
const PAGES_PER_PASS = 5
const reads = { timeoutMs: 5000 }

export const waitedHours = (hours: number) =>
    hours % 24 === 0 && hours > 24 ? `${hours / 24} days` : hours === 1 ? "an hour" : `${hours} hours`
/** The DM to someone who is kicked because they did not verify in time. It is their only way to learn why the server is gone */
export const notVerifiedCard = (server: string, hours: number): Card => ({
    title: `You were removed from ${server}`,
    description: `New members have ${waitedHours(hours)} to verify there, and that time is up`,
    note: "This is not a ban. Join again whenever you like and verify to stay",
})
/** What staff change so that NeonFlux can kick */
const cannotKick = (fix: string): Card => ({
    title: "Members who did not verify are still here",
    description: "Their time is up, but NeonFlux cannot kick them",
    fields: [["What to do", fix]],
})
/** Someone who left. Other missing reads, such as the bot's own member, are tried again */
const hasLeft = (cause: Cause.Cause<unknown>) =>
    cause.reasons.some(
        (reason) =>
            reason._tag === "Fail" &&
            reason.error instanceof SafetyPermissionError &&
            reason.error.operation === "actor" &&
            reason.error.notFound === true,
    )

/** Kicks the members of one server who joined and did not verify in time, after telling them why */
export function createVerificationWaits(store: VerificationStore, roles: RolesStore, config: BotConfig) {
    const { serverId } = config
    // Whether the last answer about the roles said that members are kicked. Unknown counts as yes, so a restart misses no join
    let kicks: boolean | undefined,
        noted = false
    const add = (members: readonly Pick<GuildMember, "userId" | "joinedAt" | "roleIds">[]) =>
        store.waits({
            serverId,
            operation: {
                type: "add",
                members: members.map(({ userId, joinedAt, roleIds }) => ({
                    userId,
                    joinedAt,
                    roleIds: roleIds.slice(0, 1000),
                })),
            },
        })

    /** Tells staff once what keeps NeonFlux from kicking, until it could again or after a restart */
    const noteStaff = (client: Client, fix: string) =>
        Effect.suspend(() => {
            if (noted) return Effect.void
            noted = true
            return contained(
                postServerNote(client, serverId, cannotKick(fix)),
                "A note about members who cannot be kicked could not be posted",
            )
        })

    const settleMember = (client: Client, waiting: { readonly userId: string; readonly joinedAt: string }) =>
        withRoleMember(
            client,
            waiting.userId,
            Effect.gen(function* () {
                const { userId, joinedAt } = waiting
                const settle = (outcome: "kicked" | "gone" | "wait") =>
                    store.waits({ serverId, operation: { type: "settle", userId, joinedAt, outcome } })
                const found = yield* Effect.exit(roleMemberContext(client, serverId, userId))
                if (Exit.isFailure(found) ? hasLeft(found.cause) : found.value.context.joinedAt !== joinedAt)
                    return yield* settle("gone")
                const { context } = yield* found
                const judged = yield* store.waits({ serverId, operation: { type: "judge", context } })
                if (judged.type !== "judged" || judged.hours === null) return
                // Nobody goes for rules they could not accept: Their message has to be there, and NeonFlux able to give their role
                const { panels } = yield* roles.memberQuery({ serverId, context }),
                    panel = panels.find((item) => item.kind === "verification")
                if (!panel?.published) return yield* settle("wait")
                yield* verifyRolePanel(client, serverId, userId, panel)
                yield* readRoleAuthority(client, serverId, userId, {
                    roleIds: panel.published.mappings.map((mapping) => mapping.roleId),
                })
                const authority = yield* readSafetyAuthority(client, serverId, yield* readAuthenticatedBotId(client), {
                    permission: Permissions.KickMembers,
                    targetId: userId,
                })
                if (authority.targetProtected) return yield* settle("gone")
                if (!authority.botPermissionAuthorized || !authority.botCanManageTarget) {
                    yield* noteStaff(
                        client,
                        fixSentence({
                            permissions: authority.botPermissionAuthorized
                                ? []
                                : permissionNames(Permissions.KickMembers),
                            roles: authority.botCanManageTarget ? [] : (authority.target?.roleIds ?? []).slice(0, 5),
                        }),
                    )
                    return yield* settle("wait")
                }
                // Before the kick, since a bot reaches nobody it shares no server with. Closed direct messages keep nobody in
                yield* Effect.gen(function* () {
                    const label = yield* serverLabel(client, serverId),
                        dm = yield* client.directMessages.open(userId, reads),
                        [body] = renderCard(notVerifiedCard(label, judged.hours!), serverReplyStyle(serverId))
                    yield* client.messages.send(dm.id, { ...body! }, reads)
                }).pipe(Effect.timeout("15 seconds"), Effect.ignore)
                const kicked = yield* Effect.exit(
                    client.members.kick(
                        { guildId: serverId, userId },
                        { ...reads, auditReason: `Did not verify within ${waitedHours(judged.hours)}` },
                    ),
                )
                if (Exit.isFailure(kicked)) {
                    if (Cause.hasInterrupts(kicked.cause)) return yield* Effect.failCause(kicked.cause)
                    if (errors.isNotFound(Cause.squash(kicked.cause))) return yield* settle("gone")
                    // Whether a kick without an answer worked shows the next look
                    yield* warnFailure("A member who did not verify in time could not be kicked", kicked.cause)
                    return yield* settle("wait")
                }
                noted = false
                yield* settle("kicked")
            }).pipe(
                Effect.catchCause((cause) =>
                    Cause.hasInterrupts(cause)
                        ? Effect.failCause(cause)
                        : warnFailure("A member whose time to verify is up is looked at again later", cause).pipe(
                              Effect.andThen(
                                  store.waits({ serverId, operation: { type: "settle", ...waiting, outcome: "wait" } }),
                              ),
                          ),
                ),
            ),
            serverId,
        )

    /** Puts the newest members who came while the bot was away on the list */
    const catchUp = (client: Client) =>
        Effect.gen(function* () {
            const asked = yield* add([])
            if (asked.type !== "added") return
            const { since, roleId } = asked
            kicks = since !== null
            if (since === null || roleId === null) return
            const found = yield* client.members.search(
                serverId,
                { isBot: false, joinedAtAfterSeconds: Math.floor(since / 1000), limit: VERIFICATION_WAITS_PAGE },
                reads,
            )
            const members: GuildMember[] = []
            for (const { userId, roleIds } of found.members) {
                if (roleIds.includes(roleId)) continue
                const member = yield* client.members
                    .getOrFetch({ guildId: serverId, userId }, reads)
                    .pipe(Effect.catchIf(errors.isNotFound, () => Effect.succeed(undefined)))
                if (member && !member.roleIds.includes(roleId)) members.push(member)
            }
            if (members.length) yield* add(members)
        })

    return {
        /** Every answer about the roles carries the settings, so a change reaches the next join */
        learn: (settings: Pick<RolesSettings, "verificationKickEnabled">) => {
            kicks = settings.verificationKickEnabled === true
        },
        joined: (member: Pick<GuildMember, "userId" | "joinedAt" | "roleIds" | "isBot">) =>
            Effect.suspend(() =>
                member.isBot || kicks === false
                    ? Effect.void
                    : contained(
                          add([member]).pipe(
                              Effect.tap((answer) =>
                                  Effect.sync(() => {
                                      if (answer.type === "added") kicks = answer.since !== null
                                  }),
                              ),
                          ),
                          "The time a new member has to verify could not be started, so they are not kicked",
                      ),
            ),
        start: (client: Client) =>
            Effect.gen(function* () {
                const pass = Effect.gen(function* () {
                    for (let page = 0; page < PAGES_PER_PASS; page++) {
                        const due = yield* store.waits({ serverId, operation: { type: "due" } })
                        if (due.type !== "due" || !due.members.length) return
                        yield* Effect.forEach(due.members, (waiting) => settleMember(client, waiting), {
                            discard: true,
                        })
                    }
                }).pipe(shareServerReads)
                const { wake } = yield* startSignalledWorker(
                    pass,
                    Effect.logWarning(
                        "Members who did not verify could not be read. They stay listed for the next check",
                    ),
                )
                yield* Effect.forkIn(
                    contained(
                        catchUp(client),
                        "Members who joined while NeonFlux was away could not be listed, so they are not kicked",
                    ),
                    yield* Effect.scope,
                )
                return { notify: () => wake }
            }),
    }
}
