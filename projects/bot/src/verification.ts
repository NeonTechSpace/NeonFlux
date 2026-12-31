import { errors, type Client, type MessageReference } from "@neontechspace/fluxerly/effect"
import type { VerificationReady } from "@neonflux/contracts/verification"
import { randomUUID } from "node:crypto"
import { Cause, Clock, Data, Effect, Exit } from "effect"
import type { BotConfig } from "./config.ts"
import type { RolesStore } from "./roles-store.ts"
import { VerificationStoreError, type VerificationStore } from "./verification-store.ts"
import { evaluateRoleRequest, RoleHandlingError, roleMemberContext, verifyRolePanel, withRoleMember } from "./roles.ts"
import { targetedReactionPresent } from "./role-permissions.ts"
import { verifyWelcomeMessage, verifyWelcomePrivateChannel } from "./welcome-permissions.ts"
import { code, renderCard, type Card } from "./reply-style.ts"
import { serverLabel } from "./server-scope.ts"
import { readRoleAuthority, RolePermissionError, rolePermissionFix } from "./role-permissions.ts"
import { SafetyPermissionError, shareServerReads } from "./safety-permissions.ts"
import { moderationActor } from "./moderation.ts"
import { startSignalledWorker } from "./signalled-worker.ts"
import { contained, warnFailure } from "./contained.ts"
import { replyPrefix, serverReplyStyle, withPrefix } from "./general-settings.ts"
import { postServerNote } from "./install-note.ts"

export class VerificationHandlingError extends Data.TaggedError("VerificationHandlingError")<{
    readonly stage: "configuration" | "panel" | "membership" | "delivery"
}> {}

export function reviewVerificationRequest(
    store: VerificationStore,
    roles: RolesStore,
    config: BotConfig,
    client: Client,
    challengeId: string,
    actorId: string,
) {
    return Effect.gen(function* () {
        const authority = yield* readRoleAuthority(client, config.serverId, actorId, { readOnly: true })
        if (!authority.isOwner && !authority.isAdmin)
            return yield* Effect.fail(new VerificationHandlingError({ stage: "configuration" }))
        const request = yield* store.request({ serverId: config.serverId, challengeId })
        const fresh = yield* roleMemberContext(client, config.serverId, request.userId, actorId)
        if (fresh.context.joinedAt !== request.joinedAt)
            return yield* Effect.fail(new VerificationHandlingError({ stage: "membership" }))
        const current = yield* roles.memberQuery({ serverId: config.serverId, context: fresh.context })
        const panel = current.panels.find(
            (panel) =>
                panel.kind === "verification" &&
                panel.name === request.panelName &&
                panel.published?.revision === request.revision,
        )
        if (!panel) return yield* Effect.fail(new VerificationHandlingError({ stage: "panel" }))
        // A review only promises a role NeonFlux can give
        yield* readRoleAuthority(client, config.serverId, actorId, {
            roleIds: panel.published!.mappings.map((mapping) => mapping.roleId),
        })
        yield* verifyRolePanel(client, config.serverId, actorId, panel)
        return yield* store.review({
            serverId: config.serverId,
            challengeId,
            context: fresh.context,
            actor: moderationActor(fresh.authority),
            panelVerified: true,
        })
    })
}

/** The answer to a !verify review that fails. Commands print with the prefix the administrator used */
export function verificationReviewFailure(error: unknown) {
    if (error instanceof VerificationHandlingError)
        return error.stage === "configuration"
            ? "Only the server owner and Administrators can review verification"
            : error.stage === "membership"
              ? "The member left or rejoined since the link was sent. They can send !verify again"
              : "The rules panel changed since the link was sent. The member can send !verify again"
    if (error instanceof SafetyPermissionError && error.operation === "target" && error.notFound)
        return "The member left or rejoined since the link was sent. They can send !verify again"
    if (error instanceof VerificationStoreError && error.status === 404)
        return "No verification request has that reference. Check it and try again"
    if (error instanceof VerificationStoreError && error.status === 409)
        return "That request is already complete, or its member changed. Check the member with !verify reconcile @user"
    if (error instanceof VerificationStoreError && error.status === 403)
        return "Rules verification is not open right now, or the rules panel changed since the link was sent"
    return (
        (error instanceof RolePermissionError && accessRoleFix(error)) ||
        "NeonFlux couldn't record the review. Try again in a minute"
    )
}
/** What staff change so that NeonFlux can give the access role again */
const accessRoleFix = (error: RolePermissionError) =>
    error.stage === "role" && error.reason === "missing"
        ? "The role members get for accepting the rules was deleted. Choose another one with `!verify set`"
        : rolePermissionFix(error)

// The notes about newcomers who cannot get in that a server already has, until one got in again or after a restart
const staffNotes = new WeakMap<Client, Map<string, Set<"role" | "limit">>>()
function notesOf(client: Client, serverId: string) {
    let servers = staffNotes.get(client)
    if (!servers) staffNotes.set(client, (servers = new Map()))
    let notes = servers.get(serverId)
    if (!notes) servers.set(serverId, (notes = new Set()))
    return notes
}
/** Tells the server once that newcomers cannot get in, since nothing else shows it to staff */
function noteStaff(client: Client, serverId: string, about: "role" | "limit", note: Card) {
    const notes = notesOf(client, serverId)
    if (notes.has(about)) return Effect.void
    notes.add(about)
    return contained(postServerNote(client, serverId, note), "A note about the rules check could not be posted")
}
/** Names what keeps NeonFlux from giving the access role, when that is something staff can change */
const noteAccessRole = (client: Client, serverId: string, userId: string, roleIds: readonly string[]) =>
    readRoleAuthority(client, serverId, userId, { roleIds }).pipe(
        Effect.asVoid,
        Effect.catchIf(
            (error) => error instanceof RolePermissionError,
            (error) => {
                const fix = accessRoleFix(error)
                return fix
                    ? noteStaff(client, serverId, "role", {
                          title: "New members cannot get in",
                          description: "They accept the rules, but NeonFlux cannot give them their role",
                          fields: [
                              ["What to do", withPrefix(fix, replyPrefix(serverId, serverId))],
                              [
                                  "Members who already tried",
                                  `They react to the rules again or send ${code(`${replyPrefix(serverId, serverId)}verify`)}`,
                              ],
                          ],
                      })
                    : Effect.void
            },
        ),
        Effect.catch(() => Effect.void),
    )

type LinkReply =
    | "sent"
    | "pending"
    | "verified"
    | "react-first"
    | "unavailable"
    | "refused"
    | "out-of-tries"
    | "republish"
    | "limit"
    | "server-limit"
    | "undelivered"
    | "failed"

/** The answer to !verify for each outcome of a link request. Commands print with the prefix the member used */
export const verificationLinkReplies = {
    sent: "Check your direct messages for your verification link",
    verified: "You are already verified",
    pending: "The rules are accepted, but your access is not confirmed yet. Check !verify status or ask server staff",
    "react-first": "React to the rules panel first, then send !verify again",
    unavailable: "Verification is not open right now. Ask server staff",
    refused:
        "NeonFlux sent no new link. You may have asked a moment ago, " +
        "so check your direct messages or try again in a minute",
    "out-of-tries":
        "All three tries are used up. Wait five minutes, then send !verify or react to the rules again for a new link",
    republish: "The rules panel was removed or changed after it was published. Ask server staff to publish it again",
    limit: "You asked for too many verification links. Try again in an hour or ask server staff",
    "server-limit":
        "This server gave out as many verification links as it can in one hour. Try again later or ask server staff",
    undelivered:
        "NeonFlux could not send your verification link. Allow direct messages from this server " +
        "and send !verify again in a minute, or ask server staff if it keeps failing",
    failed: "NeonFlux could not make your verification link. Send !verify again in a minute, or ask server staff if it keeps failing",
} as const satisfies Record<LinkReply, string>

/** The answer to a !verify link request that fails. Only a failure to reach the member's direct messages asks them to allow them */
export function verificationLinkFailure(error: unknown): LinkReply {
    if (error instanceof RoleHandlingError && (error.stage === "panel" || error.stage === "snapshot"))
        return "republish"
    if (error instanceof VerificationStoreError && error.status === 403) return "unavailable"
    // The server's own limit is refused with a sentence, and a member's without one
    if (error instanceof VerificationStoreError && error.status === 429)
        return error.code === "REFUSED" ? "server-limit" : "limit"
    if (error instanceof VerificationHandlingError && error.stage === "delivery") return "undelivered"
    return "failed"
}

/** A link request whose failure is an answer for the member as well. Staff hear once that the server gave out all of its links */
export const answerVerificationLink = (...args: Parameters<typeof requestVerificationLink>) => {
    const [, , config, client] = args
    return requestVerificationLink(...args).pipe(
        Effect.catchCause((cause) =>
            Cause.hasInterrupts(cause)
                ? Effect.failCause(cause)
                : warnFailure("A verification link could not be delivered", cause).pipe(
                      Effect.as(verificationLinkFailure(Cause.squash(cause))),
                  ),
        ),
        Effect.tap((link) =>
            link === "server-limit"
                ? noteStaff(client, config.serverId, "limit", {
                      title: "New members have to wait",
                      description: "This server gave out 500 verification links within one hour, the most it can",
                      note: `If many accounts join at once, look at ${code(`${replyPrefix(config.serverId, config.serverId)}security status`)}`,
                  })
                : Effect.void,
        ),
    )
}
/**
 * What a member who reacted to the rules message reads under it, in the words of !verify. Nothing when the link went to their direct messages,
 * when they are in already or when they took the reaction off again
 */
export const verificationReactionNote = (serverId: string, link: LinkReply) =>
    link === "sent" || link === "verified" || link === "react-first"
        ? {}
        : { note: withPrefix(verificationLinkReplies[link], replyPrefix(serverId, serverId)) }

/** The DM with a member's verification link. Staff look the member up by the reference when the link does not work for them */
const verificationLinkCard = (server: string, link: string, reference: string): Card => ({
    title: `Get access to ${server}`,
    description:
        "Open the link and sign in with this account. Then hold a glowing spark inside a ring of moving dots until it is full of light",
    fields: [
        ["Your link", link],
        ["Time", "10 minutes to open the link, then 2 minutes and three tries. After that, a new link takes 5 minutes"],
        ["If it does not work", `Send server staff this reference: ${code(reference)}`],
    ],
})

/** Sends a member their verification link. It is the member's own role request, so callers run it in the member's line with memberRoleWork */
export function requestVerificationLink(
    store: VerificationStore,
    roles: RolesStore,
    config: BotConfig,
    client: Client,
    userId: string,
    target?: MessageReference & { guildId?: string },
) {
    return Effect.gen(function* () {
        if (target?.guildId !== undefined && target.guildId !== config.serverId) return undefined
        // A reaction is evaluated from the bot's cached copies, while the verify command reads Fluxer
        const fresh = yield* roleMemberContext(client, config.serverId, userId, userId, false, target !== undefined),
            current = yield* roles.memberQuery({ serverId: config.serverId, context: fresh.context })
        const panel = current.panels.find(
            (panel) =>
                panel.kind === "verification" &&
                (!target ||
                    (panel.published?.messageId === target.id && panel.published.channelId === target.channelId)),
        )
        if (!panel && target) return undefined
        if (!panel?.enabled || panel.withdrawing || !current.settings.verificationEnabled) return "unavailable" as const
        if (current.acknowledgment.acknowledged && current.acknowledgment.accessRolePresent)
            return current.acknowledgment.accessConfirmed ? ("verified" as const) : ("pending" as const)
        if (!config.websiteUrl) return yield* Effect.fail(new VerificationHandlingError({ stage: "configuration" }))
        const snapshot = yield* verifyRolePanel(client, config.serverId, userId, panel).pipe(
            // Staff deleted the rules message or its channel
            Effect.mapError((error) =>
                errors.isNotFound(error) ||
                (error instanceof SafetyPermissionError && error.operation === "channel" && error.notFound)
                    ? new RoleHandlingError({ stage: "panel" })
                    : error,
            ),
        )
        const reactionTarget = target ?? { id: snapshot.messageId, channelId: snapshot.channelId }
        if (!(yield* targetedReactionPresent(client, reactionTarget, snapshot.mappings[0]!.emoji, userId)))
            return "react-first" as const
        const linkToken = randomUUID().replaceAll("-", "")
        const issued = yield* store.issue({
            serverId: config.serverId,
            createdAt: yield* Clock.currentTimeMillis,
            context: fresh.context,
            panelName: panel.name,
            revision: snapshot.revision,
            messageId: snapshot.messageId,
            panelVerified: true,
            reactionPresent: true,
            linkToken,
        })
        if (!issued.issued) return issued.outOfTries ? ("out-of-tries" as const) : ("refused" as const)
        const link = new URL("/verify", config.websiteUrl)
        link.searchParams.set("token", linkToken)
        const label = yield* serverLabel(client, config.serverId)
        // Only a failure to reach the member's direct messages is answered with advice about them
        yield* Effect.gen(function* () {
            const dm = yield* client.directMessages.open(userId, { timeoutMs: 5000 })
            yield* verifyWelcomePrivateChannel(dm, userId, fresh.context.botId)
            const [body] = renderCard(
                verificationLinkCard(label, link.href, issued.challengeId!),
                serverReplyStyle(config.serverId),
            )
            const returned = yield* client.messages.send(dm.id, { ...body! }, { timeoutMs: 5000 })
            yield* verifyWelcomeMessage(returned, { channelId: dm.id, botId: fresh.context.botId })
        }).pipe(
            // The member may ask again at once, since nothing reached them
            Effect.tapError(() =>
                store
                    .delivery({ serverId: config.serverId, challengeId: issued.challengeId!, outcome: "failed" })
                    .pipe(Effect.ignore),
            ),
            Effect.mapError(() => new VerificationHandlingError({ stage: "delivery" })),
        )
        return "sent" as const
    })
}

// Proofs stay discoverable until the member has the role or can no longer receive it. A member who left or rejoined settles
// the proof as failed, so stale proofs never block newer ones. Otherwise the role is observed after evaluation, which also
// finishes a proof whose grant was reserved before a restart
export function processVerificationRequest(
    store: VerificationStore,
    roles: RolesStore,
    config: BotConfig,
    client: Client,
    request: VerificationReady,
) {
    return withRoleMember(
        client,
        request.userId,
        Effect.gen(function* () {
            const settle = (outcome: "succeeded" | "failed") =>
                store.delivery({ serverId: config.serverId, challengeId: request.challengeId, outcome })
            const member = yield* Effect.exit(roleMemberContext(client, config.serverId, request.userId))
            // Only a missing membership of the human counts as departed. Other missing reads, such as the bot's own member, are retried
            if (
                (Exit.isFailure(member) &&
                    member.cause.reasons.some(
                        (reason) =>
                            reason._tag === "Fail" &&
                            reason.error instanceof SafetyPermissionError &&
                            reason.error.operation === "actor" &&
                            reason.error.notFound,
                    )) ||
                (Exit.isSuccess(member) && member.value.context.joinedAt !== request.joinedAt)
            )
                return yield* settle("failed")
            const fresh = yield* member
            const current = yield* roles.memberQuery({ serverId: config.serverId, context: fresh.context })
            const panel = current.panels.find(
                (panel) =>
                    panel.kind === "verification" &&
                    panel.name === request.panelName &&
                    panel.published?.revision === request.revision &&
                    panel.published.messageId === request.messageId,
            )
            if (!panel?.published) return yield* Effect.fail(new VerificationHandlingError({ stage: "panel" }))
            const accessRoleIds = panel.published.mappings.map((mapping) => mapping.roleId)
            yield* verifyRolePanel(client, config.serverId, request.userId, panel)
            const claimed = yield* store.claim({
                serverId: config.serverId,
                challengeId: request.challengeId,
                context: fresh.context,
                panelVerified: true,
            })
            if (!claimed.claimed) return
            const applied = yield* Effect.exit(
                evaluateRoleRequest(
                    roles,
                    config.serverId,
                    client,
                    { sourceId: claimed.sourceId!, createdAt: claimed.createdAt! },
                    request.userId,
                    {
                        type: "verify",
                        name: panel.name,
                        revision: request.revision,
                        messageId: request.messageId,
                        panelVerified: true,
                        reactionPresent: true,
                    },
                    request.userId,
                    false,
                    request.joinedAt,
                    undefined,
                    // The role change itself reads the member once more
                    fresh,
                ),
            )
            if (Exit.isFailure(applied)) {
                if (Cause.hasInterrupts(applied.cause)) return yield* Effect.failCause(applied.cause)
                yield* warnFailure("The role for a passed rules check could not be given yet", applied.cause)
            }
            const after = yield* roleMemberContext(client, config.serverId, request.userId)
            if (after.context.joinedAt !== request.joinedAt) return yield* settle("failed")
            if (!accessRoleIds.every((roleId) => after.context.roleIds.includes(roleId)))
                return yield* noteAccessRole(client, config.serverId, request.userId, accessRoleIds)
            notesOf(client, config.serverId).delete("role")
            // A native role can be present while its change is still unconfirmed in the backend.
            const confirmed = yield* roles.memberQuery({ serverId: config.serverId, context: after.context })
            if (
                confirmed.acknowledgment.accessConfirmed &&
                confirmed.acknowledgment.accessRolePresent &&
                confirmed.settings.verificationEnabled &&
                confirmed.panels.some(
                    (item) =>
                        item.kind === "verification" &&
                        item.enabled &&
                        !item.withdrawing &&
                        item.name === request.panelName &&
                        item.published?.revision === request.revision &&
                        item.published.messageId === request.messageId,
                )
            )
                yield* settle("succeeded")
        }),
        config.serverId,
    )
}

const NEWCOMERS_AT_ONCE = 4
export function startVerificationWorker(
    store: VerificationStore,
    roles: RolesStore,
    config: BotConfig,
    client: Client,
) {
    const pass = Effect.gen(function* () {
        const ready = yield* store.ready({ serverId: config.serverId })
        // Newcomers do not wait for each other. Each has a line and a claim of their own
        yield* Effect.forEach(
            ready.requests,
            (request) =>
                processVerificationRequest(store, roles, config, client, request).pipe(
                    Effect.catchCause((cause) =>
                        Cause.hasInterrupts(cause)
                            ? Effect.failCause(cause)
                            : warnFailure(
                                  "Access after a verification could not be confirmed yet. It is retried until the proof expires",
                                  cause,
                              ),
                    ),
                ),
            { concurrency: NEWCOMERS_AT_ONCE, discard: true },
        )
    }).pipe(shareServerReads)
    // The work dispatcher wakes this worker when the backend holds solved proofs for this server
    return Effect.gen(function* () {
        const { wake } = yield* startSignalledWorker(pass, Effect.logWarning("Verification worker paused this pass"))
        return { notify: () => wake }
    })
}
