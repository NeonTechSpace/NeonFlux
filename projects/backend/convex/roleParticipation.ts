import { wakeGreetings } from "./greetingLifecycle.ts"
import { v } from "convex/values"
import { RolesEvaluateRequest, type RolesEvaluateResult } from "@neonflux/contracts/roles"
import { serviceMutation } from "./serviceGuard.ts"
import {
    autoroleIds,
    consumerKey,
    eligible,
    evaluationKey,
    isSafeRole,
    memberContext,
    ROLES_DAY,
    rolesSource,
} from "./rolesDomain.ts"
import {
    desiredReference,
    droppedOnWebsite,
    dropUndesiredReferences,
    ensureOwner,
    grantEligibility,
    ownChoices,
    participationAvailability,
    releaseEarlierEpochs,
    reserveRole,
    roleOwner,
    rolePolicy,
} from "./roleClaims.ts"
import {
    keepRoleRemovalOpen,
    ownerReferences,
    roleAttempt,
    rolePanel,
    rolesAcknowledgment,
    roleWithdrawal,
} from "./rolesStore.ts"
import { requireWithdrawal } from "./verificationDesk.ts"
import { decode, fail } from "./validation.ts"
import { completeReactionTarget, reactionFence } from "./roleReactions.ts"
import { evaluateLevelRole } from "./levelingRoles.ts"
import { wakeHeldRewards } from "./levelingStore.ts"
import { pickIntent } from "./rolePickerRoles.ts"
import { evaluateTemporaryRole } from "./temporaryRoles.ts"
import { wakeTemporaryGrants } from "./temporaryRolesStore.ts"
import { evaluateOnboardingRole } from "./onboarding.ts"

export const evaluate = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<RolesEvaluateResult> => {
        const input = decode(RolesEvaluateRequest, request)
        const now = Date.now(),
            identity = rolesSource(input, now),
            member = memberContext(input.context),
            op = input.operation
        if (op.type === "level-sync") return evaluateLevelRole(ctx, identity, member, op)
        if (op.type === "temporary") return evaluateTemporaryRole(ctx, identity, member, op)
        if (op.type === "onboarding") return evaluateOnboardingRole(ctx, identity, member, op)
        const job =
            input.reactionJob === undefined ? null : await reactionFence(ctx, identity.serverId, input.reactionJob)
        if (job) {
            const target = job.row.targets[job.index]!
            if (
                member.userId !== target.userId ||
                member.joinedAt !== target.joinedAt ||
                identity.sourceId !== `job_${job.row._id}_${job.row.generation}_${job.row.pageStep}_${job.index}` ||
                (op.type !== "reaction" && op.type !== "verify") ||
                op.name !== job.row.name ||
                op.revision !== job.row.revision ||
                op.messageId !== job.row.messageId
            )
                fail(409, "Reaction page target changed")
        }
        const ack = () => rolesAcknowledgment(ctx, identity.serverId, member.userId, member.joinedAt, member.roleIds)
        const result = async (
            status: RolesEvaluateResult["status"],
            duplicate = false,
        ): Promise<RolesEvaluateResult> => {
            if (job && duplicate) {
                const latest = await ctx.db
                    .query("roleAttempts")
                    .withIndex("by_source", (q) =>
                        q.eq("serverId", identity.serverId).eq("sourceId", identity.sourceId),
                    )
                    .order("desc")
                    .first()
                if (latest?.outcome === "pending" || latest?.outcome === "uncertain") status = "blocked"
            }
            if (job) await completeReactionTarget(ctx, job.row, job.index, status === "blocked")
            return { duplicate, status, acknowledgment: await ack() }
        }
        if (op.type === "withdraw" || op.type === "withdraw-member")
            await requireWithdrawal(ctx, identity.serverId, op, member.userId, input.actor)
        // A source is applied once, a replay reports the earlier result
        const receipt = await ctx.db
            .query("roleParticipationReceipts")
            .withIndex("by_source", (q) => q.eq("serverId", identity.serverId).eq("sourceId", identity.sourceId))
            .unique()
        if (!receipt && input.continuationAttemptId !== undefined) fail(409, "Role source binding missing")
        // A source whose grant was never dispatched may be evaluated again, which lets a verification proof finish after a restart
        const sourceAttempt = await ctx.db
            .query("roleAttempts")
            .withIndex("by_source", (q) => q.eq("serverId", identity.serverId).eq("sourceId", identity.sourceId))
            .order("desc")
            .first()
        // Only the same membership epoch and operation may be evaluated again
        const reusable =
            sourceAttempt?.noDispatch === true &&
            sourceAttempt.userId === member.userId &&
            sourceAttempt.joinedAt === member.joinedAt &&
            sourceAttempt.operationKey === evaluationKey(op)
        if (input.continuationAttemptId === undefined && receipt && !reusable) {
            return result(
                sourceAttempt?.outcome === "pending" || sourceAttempt?.outcome === "uncertain"
                    ? "blocked"
                    : "unchanged",
                true,
            )
        }
        if (!receipt)
            await ctx.db.insert("roleParticipationReceipts", {
                serverId: identity.serverId,
                sourceId: identity.sourceId,
                expiresAt: now + ROLES_DAY,
            })
        if (input.continuationAttemptId !== undefined) {
            const previous = await roleAttempt(ctx, identity.serverId, input.continuationAttemptId)
            if (
                previous.sourceId !== identity.sourceId ||
                previous.userId !== member.userId ||
                previous.joinedAt !== member.joinedAt ||
                previous.outcome !== "succeeded" ||
                previous.operationKey !== evaluationKey(op)
            )
                fail(409, "Role continuation is not confirmed")
            if (previous.continued) return result("unchanged", true)
            const owner = await ctx.db.get(previous.ownershipId)
            if (
                !owner ||
                owner.attemptId !== previous._id ||
                owner.generation !== previous.generation ||
                owner.status !== "idle" ||
                owner.intentSourceId !== identity.sourceId
            )
                fail(409, "Role continuation intent changed")
            if (member.roleIds.includes(previous.roleId) !== (previous.action === "add"))
                fail(409, "Role continuation observation changed")
            await ctx.db.patch(previous._id, { continued: true })
        } else if (sourceAttempt && !reusable) {
            return result(
                sourceAttempt.outcome === "pending" || sourceAttempt.outcome === "uncertain" ? "blocked" : "unchanged",
                true,
            )
        }
        const policy = await rolePolicy(ctx, identity.serverId)
        if (policy.defcon !== 3 && op.type !== "join" && op.type !== "withdraw" && op.type !== "withdraw-member")
            fail(403, "DEFCON restriction")
        const givable = (roleId: string) =>
            isSafeRole(identity.serverId, roleId, member.roles, policy.staffRoleIds, false)
        let key: string,
            desiredRoleIds: string[] = [],
            consideredRoleIds: string[] = [],
            verifying = false,
            proofDeadline = Infinity,
            panelKeys: string | undefined,
            keepsEarlier = false,
            // Whether the choice takes the place of the others in a set with one choice
            replaces = false,
            // Which other references the member's choice of right now speaks for
            own: ((consumerKey: string) => boolean) | undefined
        if (op.type === "join") {
            // A join source is the join itself or a later verification that unlocks the autoroles
            if (identity.createdAt < Date.parse(member.joinedAt))
                fail(400, "Autorole source predates current membership")
            if (!policy.settings.autoroleEnabled || (policy.settings.humansOnly && member.isBot))
                return result("unchanged")
            key = `autorole:${policy.settings.revision}`
            desiredRoleIds = autoroleIds(policy.settings, member.userId)
            consideredRoleIds = desiredRoleIds
        } else if (op.type === "withdraw" || op.type === "withdraw-member") {
            key =
                op.type === "withdraw"
                    ? (await roleWithdrawal(ctx, identity.serverId, op.withdrawalId)).consumerKey
                    : op.consumerKey
            consideredRoleIds = [op.roleId]
            if (op.type === "withdraw") await keepRoleRemovalOpen(ctx, identity.serverId, key, now)
            const acknowledgment = await ctx.db
                .query("roleAcknowledgments")
                .withIndex("by_server_member", (q) =>
                    q.eq("serverId", identity.serverId).eq("userId", member.userId).eq("joinedAt", member.joinedAt),
                )
                .unique()
            if (acknowledgment && key === consumerKey(acknowledgment.panelName, acknowledgment.rulesRevision)) {
                await ctx.db.delete(acknowledgment._id)
            }
        } else if (op.type === "pick") {
            ;({ key, desiredRoleIds, consideredRoleIds } = await pickIntent(ctx, identity, member, op))
            own = await ownChoices(ctx, identity.serverId)
        } else {
            await participationAvailability(ctx, identity.serverId, member)
            if (member.isBot) fail(403, "Bot participation unavailable")
            const panel = await rolePanel(ctx, identity.serverId, op.name),
                published = panel.published
            if (!published || published.revision !== op.revision) fail(409, "Role panel publication changed")
            if (
                (op.type === "choose" || (op.type === "verify" && op.messageId === undefined)) &&
                (identity.createdAt < published.publishedAt || identity.createdAt < Date.parse(member.joinedAt))
            )
                fail(400, "Role command predates current publication or membership")
            key = consumerKey(panel.name, published.revision)
            // Every revision of the panel shares its choices
            panelKeys = `panel:${panel.name}:`
            consideredRoleIds = published.mappings.map((x) => x.roleId)
            if (op.type === "verify") {
                if (
                    panel.kind !== "verification" ||
                    !panel.enabled ||
                    panel.withdrawing ||
                    !policy.settings.verificationEnabled
                )
                    fail(
                        403,
                        "Rules verification, or this rules panel, is turned off. The server owner or an Administrator can turn it on",
                        "REFUSED",
                    )
                if (
                    job &&
                    op.messageId === published.messageId &&
                    op.panelVerified === true &&
                    op.reactionPresent === false
                )
                    return result("unchanged")
                if (
                    op.messageId !== undefined &&
                    (op.messageId !== published.messageId || op.panelVerified !== true || op.reactionPresent !== true)
                )
                    fail(403, "Current rules reaction required")
                if (op.messageId === undefined && (op.panelVerified !== undefined || op.reactionPresent !== undefined))
                    fail(400, "Invalid rules acknowledgment")
                if (op.messageId === undefined && identity.createdAt < Date.parse(member.joinedAt))
                    fail(400, "Rules command predates current membership")
                const challengeId = identity.sourceId.startsWith("verify_")
                    ? ctx.db.normalizeId("verificationLinks", identity.sourceId.slice(7))
                    : null
                const proof = challengeId ? await ctx.db.get(challengeId) : null
                if (
                    !proof ||
                    proof.serverId !== identity.serverId ||
                    proof.userId !== member.userId ||
                    proof.joinedAt !== member.joinedAt ||
                    proof.panelName !== panel.name ||
                    proof.rulesRevision !== published.revision ||
                    proof.publishedMessageId !== published.messageId ||
                    proof.sourceId !== identity.sourceId ||
                    proof.solvedAt !== identity.createdAt ||
                    proof.deliveryClaimedAt === undefined ||
                    (proof.status !== "solved" && proof.status !== "redeemed") ||
                    proof.solveExpiresAt === undefined ||
                    now >= proof.solveExpiresAt + 180000
                )
                    fail(403, "Complete the web check first")
                if (proof.status === "solved") await ctx.db.patch(proof._id, { status: "redeemed", redeemedAt: now })
                // A retried grant must not outlive the proof that authorized it
                proofDeadline = proof.solveExpiresAt + 180000
                verifying = true
                desiredRoleIds = consideredRoleIds
                await grantEligibility(ctx, identity.serverId, member, key, desiredRoleIds[0]!, true)
                const old = await ctx.db
                    .query("roleAcknowledgments")
                    .withIndex("by_server_member", (q) =>
                        q.eq("serverId", identity.serverId).eq("userId", member.userId).eq("joinedAt", member.joinedAt),
                    )
                    .unique()
                const value = {
                    rulesRevision: published.revision,
                    panelName: panel.name,
                    acknowledgedAt: now,
                    advancedVerified: true,
                }
                if (old) {
                    if (
                        old.rulesRevision !== published.revision ||
                        old.panelName !== panel.name ||
                        old.advancedVerified !== value.advancedVerified
                    )
                        await ctx.db.patch(old._id, value)
                } else {
                    await releaseEarlierEpochs(ctx, identity.serverId, member)
                    await ctx.db.insert("roleAcknowledgments", {
                        serverId: identity.serverId,
                        userId: member.userId,
                        joinedAt: member.joinedAt,
                        ...value,
                    })
                }
                await wakeGreetings(ctx, identity.serverId, member.userId, member.joinedAt)
                await wakeTemporaryGrants(ctx, identity.serverId, member.userId, member.joinedAt)
                await wakeHeldRewards(ctx, identity.serverId, member.userId, now)
            } else if (op.type === "reaction") {
                if (panel.kind !== "reaction" || op.messageId !== published.messageId || !op.panelVerified)
                    fail(400, "Invalid current panel reaction")
                if (!policy.settings.panelsEnabled || !panel.enabled || panel.withdrawing)
                    fail(
                        403,
                        "Role panels, or this panel, are turned off. The server owner or an Administrator can turn them on",
                        "REFUSED",
                    )
                // Reactions read before an in-place change never count under the new mapping, even once it is cleared
                if ((op.clearGeneration ?? 0) !== (published.clearGeneration ?? 0))
                    fail(409, "Role panel reactions changed", "PANEL_CHANGED")
                // An emoji whose meaning changed counts only once the bot cleared its reactions
                const present = [...new Set(op.presentEmojis)].filter((x) => !published.pendingClear?.includes(x))
                desiredRoleIds = published.mappings.filter((x) => present.includes(x.emoji)).map((x) => x.roleId)
                if (published.exclusive && desiredRoleIds.length > 1) return result("ambiguous")
                // Emojis whose reactions were not read say nothing about their roles, which stay. A pick on a panel with one choice still
                // replaces the earlier one
                if (op.checkedEmojis && !(published.exclusive && desiredRoleIds.length)) {
                    const checked = [...op.checkedEmojis, ...present]
                    consideredRoleIds = published.mappings.filter((x) => checked.includes(x.emoji)).map((x) => x.roleId)
                }
                keepsEarlier = !published.exclusive
            } else {
                if (panel.kind !== "reaction") fail(400, "Invalid role panel choice")
                if (!policy.settings.panelsEnabled || !panel.enabled || panel.withdrawing)
                    fail(
                        403,
                        "Role panels, or this panel, are turned off. The server owner or an Administrator can turn them on",
                        "REFUSED",
                    )
                const { selected, roleId } = op
                if (!consideredRoleIds.includes(roleId)) fail(400, "Role is not mapped")
                desiredRoleIds = selected ? [roleId] : []
                if (!published.exclusive || !selected) consideredRoleIds = [roleId]
            }
            // Picks on the website and reactions here are one choice made in two places, and this is the latest. Another panel's reaction is still
            // there and goes on counting. A check of the reactions left while the bot was away cannot tell which choice came last
            if (op.type !== "verify" && !job) own = (consumerKey) => consumerKey.startsWith("picker:")
            // An exclusive choice must never remove an unowned role or another consumer's reference
            replaces = published.exclusive && desiredRoleIds.length > 0
            if (replaces) {
                for (const roleId of consideredRoleIds.filter(
                    (x) => !desiredRoleIds.includes(x) && member.roleIds.includes(x),
                )) {
                    const owner = await roleOwner(ctx, identity.serverId, member, roleId),
                        refs = owner ? await ownerReferences(ctx, owner._id) : []
                    if (owner && owner.status !== "idle")
                        fail(
                            409,
                            `Your last change of <@&${roleId}> is not confirmed yet, and only one role is allowed here. Ask server staff to check it`,
                            "REFUSED",
                        )
                    if (
                        !owner?.owned ||
                        refs.some((x) => x.desired && !x.consumerKey.startsWith(panelKeys!) && !own?.(x.consumerKey))
                    )
                        fail(
                            409,
                            `Only one of these roles is allowed, and you already have <@&${roleId}> from somewhere else. Ask server staff to remove it first`,
                            "REFUSED",
                        )
                }
                // A role the panel granted under an earlier revision is still one of its choices. The release
                // below keeps it when another consumer wants it
                for (const roleId of member.roleIds.filter((x) => !consideredRoleIds.includes(x))) {
                    const owner = await roleOwner(ctx, identity.serverId, member, roleId)
                    if (
                        owner &&
                        (await ownerReferences(ctx, owner._id)).some(
                            (x) => x.desired && x.consumerKey.startsWith(panelKeys!),
                        )
                    )
                        consideredRoleIds.push(roleId)
                }
            }
            // A role the posted message gave but no longer maps has no emoji left to drop it, so a reaction check releases it. The
            // member's ownership rows, at most one per role, find it even when staff already took the role, so no claim of the panel
            // outlives its mapping
            if (op.type === "reaction")
                for (const owner of await ctx.db
                    .query("roleOwnership")
                    .withIndex("by_server_member_role", (q) =>
                        q.eq("serverId", identity.serverId).eq("userId", member.userId).eq("joinedAt", member.joinedAt),
                    )
                    .take(1001))
                    if (
                        !consideredRoleIds.includes(owner.roleId) &&
                        !published.mappings.some((x) => x.roleId === owner.roleId) &&
                        (await ownerReferences(ctx, owner._id)).some((x) => x.desired && x.consumerKey === key)
                    )
                        consideredRoleIds.push(owner.roleId)
            // A choice whose rule the member does not meet is refused once the member has the others
            const unmet = desiredRoleIds.filter(
                (roleId) =>
                    !eligible(
                        published.mappings.find((x) => x.roleId === roleId)!,
                        member.roleIds,
                    ),
            )
            if (
                unmet.length &&
                desiredRoleIds.every((x) => unmet.includes(x) || member.roleIds.includes(x) || !givable(x))
            )
                fail(
                    403,
                    "You need a role this choice requires, or you hold one it excludes. Check the panel's requirements",
                    "REFUSED",
                )
            desiredRoleIds = [...desiredRoleIds.filter((x) => !unmet.includes(x)), ...unmet]
        }
        // A role that was deleted or moved above NeonFlux fails last, so it never keeps the member from the others
        desiredRoleIds = [...desiredRoleIds.filter(givable), ...desiredRoleIds.filter((x) => !givable(x))]
        // A newer accepted desired-state refresh fences older multi-role continuations
        for (const roleId of consideredRoleIds) {
            const owner = await roleOwner(ctx, identity.serverId, member, roleId)
            if (owner) await ctx.db.patch(owner._id, { intentSourceId: identity.sourceId })
        }
        // First release undesired confirmed-owned roles, then grant after fresh observed absence
        for (const roleId of consideredRoleIds.filter((x) => !desiredRoleIds.includes(x))) {
            const owner = await roleOwner(ctx, identity.serverId, member, roleId)
            if (!owner) continue
            // A role picked on an earlier message of the panel has no reaction on this one, so its absence says nothing. The member
            // gives it back by reacting here and taking that off, or with !roles choose
            if (keepsEarlier) {
                const refs = await ownerReferences(ctx, owner._id)
                if (
                    !refs.some((x) => x.desired && x.consumerKey === key) &&
                    refs.some((x) => x.desired && x.consumerKey.startsWith(panelKeys!))
                )
                    continue
            }
            // A missing reaction only takes back what a reaction gave. Every other choice takes the role back wherever the member picked it
            const chose =
                op.type !== "reaction" ||
                replaces ||
                (await ownerReferences(ctx, owner._id)).some((x) => x.desired && x.consumerKey.startsWith(panelKeys!))
            await desiredReference(ctx, identity.serverId, owner, key, false, now)
            // A choice speaks for the panel's earlier revisions too, whose grants nothing else could release
            for (const old of await ownerReferences(ctx, owner._id))
                if (
                    old.desired &&
                    ((panelKeys && old.consumerKey.startsWith(panelKeys)) || (chose && own?.(old.consumerKey)))
                )
                    await ctx.db.patch(old._id, { desired: false })
            if (owner.status !== "idle") return result("blocked")
            const refs = await ownerReferences(ctx, owner._id)
            if (refs.some((x) => x.desired)) {
                await dropUndesiredReferences(ctx, owner._id)
                continue
            }
            if (owner.owned && member.roleIds.includes(roleId))
                return {
                    duplicate: false,
                    status: desiredRoleIds.length ? "partial" : "reserved",
                    acknowledgment: await ack(),
                    grant: await reserveRole(
                        ctx,
                        identity.serverId,
                        member,
                        owner,
                        key,
                        "remove",
                        identity.sourceId,
                        now,
                        evaluationKey(op),
                        job?.binding,
                    ),
                }
            await dropUndesiredReferences(ctx, owner._id)
            await ctx.db.patch(owner._id, { owned: false, protected: false, updatedAt: now })
            // The row of a role given up on the website stays, so a reaction that is still there never brings the role back
            if (!(await ownerReferences(ctx, owner._id)).length && !(await droppedOnWebsite(ctx, owner))) {
                await ctx.db.delete(owner._id)
            }
        }
        for (const roleId of desiredRoleIds) {
            await grantEligibility(ctx, identity.serverId, member, key!, roleId, verifying)
            const owner = await ensureOwner(ctx, identity.serverId, member, roleId, now)
            await ctx.db.patch(owner._id, { intentSourceId: identity.sourceId })
            await desiredReference(ctx, identity.serverId, owner, key!, true, now)
            if (owner.status !== "idle") return result("blocked")
            if (member.roleIds.includes(roleId)) continue
            return {
                duplicate: false,
                status: "reserved",
                acknowledgment: await ack(),
                grant: await reserveRole(
                    ctx,
                    identity.serverId,
                    member,
                    owner,
                    key!,
                    "add",
                    identity.sourceId,
                    now,
                    evaluationKey(op),
                    job?.binding,
                    proofDeadline,
                ),
            }
        }
        return result(verifying ? "acknowledged" : "unchanged")
    },
})
