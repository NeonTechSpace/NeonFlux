import { wakeGreetings } from "./greetingLifecycle.ts"
import { v } from "convex/values"
import {
    RolesDispatchRequest,
    RolesObserveRequest,
    RolesOutcomeRequest,
    RolesReconcileRequest,
    type RolesDispatchResult,
    type RolesOutcomeResult,
    type RolesReconcileResult,
    type RolesObserveResult,
} from "@neonflux/contracts/roles"
import { serviceMutation } from "./serviceGuard.ts"
import type { MutationCtx } from "./_generated/server.js"
import type { Doc } from "./_generated/dataModel.js"
import { internal } from "./_generated/api.js"
import { memberContext, ROLES_BATCH, ROLES_DAY, ROLES_RETENTION, safeRole } from "./rolesDomain.ts"
import { dropUndesiredReferences, grantEligibility, participationAvailability, rolePolicy } from "./roleClaims.ts"
import {
    dispatchClosedAt,
    forgetRoleOwner,
    ownerReferences,
    publicRoleClaim,
    roleAttempt,
    rolesAcknowledgment,
    rolesReceipt,
} from "./rolesStore.ts"
import { requireAdministrator } from "./moderationStore.ts"
import { requireWithdrawal } from "./verificationDesk.ts"
import { decode, fail, requireServer, integer, source } from "./validation.ts"
import { cleanupAutoroleWaits } from "./autoroleWaits.ts"
import { reactionFence } from "./roleReactions.ts"
import { levelAttemptFence, levelRemovalEligibility } from "./levelingRoles.ts"
import { pickerAttemptFence, pickerRemovalEligibility } from "./rolePickerRoles.ts"
import { temporaryAttemptFence } from "./temporaryRoles.ts"
import { settleTemporaryGrant, TEMPORARY_ROLE_KEY } from "./temporaryRolesStore.ts"

async function boundAttempt(
    ctx: MutationCtx,
    input: Pick<RolesOutcomeRequest, "serverId" | "attemptId" | "ownershipId" | "generation" | "sourceId">,
) {
    const serverId = input.serverId
    requireServer(serverId)
    const attempt = await roleAttempt(ctx, serverId, input.attemptId),
        owner = await ctx.db.get(attempt.ownershipId)
    if (
        input.ownershipId !== attempt.ownershipId ||
        input.generation !== attempt.generation ||
        input.sourceId !== attempt.sourceId ||
        !owner ||
        owner.generation !== attempt.generation ||
        owner.attemptId !== attempt._id
    )
        fail(409, "Role attempt binding changed")
    return { serverId, attempt, owner }
}
export const dispatch = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<RolesDispatchResult> => {
        const input = decode(RolesDispatchRequest, request)
        const { serverId, attempt, owner } = await boundAttempt(ctx, input),
            member = memberContext(input.context),
            capability = input.claimToken,
            now = Date.now()
        const denied: RolesDispatchResult = {
            claimed: false,
            dispatchExpiresAt: attempt.dispatchExpiresAt,
            nativeDeadlineMs: 5000,
        }
        if (attempt.outcome !== "pending" || attempt.dispatchedAt !== undefined || now >= attempt.dispatchExpiresAt)
            return denied
        if (owner.intentSourceId !== attempt.sourceId) return denied
        if (attempt.reactionJob) await reactionFence(ctx, serverId, attempt.reactionJob)
        if (attempt.consumerKey === "level") await levelAttemptFence(ctx, serverId, attempt)
        await pickerAttemptFence(ctx, serverId, attempt)
        await temporaryAttemptFence(ctx, serverId, attempt)
        if (
            member.userId !== attempt.userId ||
            member.joinedAt !== attempt.joinedAt ||
            member.botId !== attempt.botId ||
            !member.botAuthorized ||
            member.roleIds.includes(attempt.roleId) !== attempt.expectedPresent
        )
            fail(409, "Role provider snapshot changed")
        const refs = await ownerReferences(ctx, owner._id)
        const operation = JSON.parse(attempt.operationKey) as {
            type: string
            name?: string
            revision?: number
            clearGeneration?: number
            jobId?: string
        }
        // A reaction check read under an earlier mapping of its posted panel never changes a role after an in-place change
        const panelChanged = (panel: Doc<"rolePanels"> | null) => {
            if (
                operation.type === "reaction" &&
                (operation.clearGeneration ?? 0) !== (panel?.published?.clearGeneration ?? 0)
            )
                fail(409, "Role panel reactions changed", "PANEL_CHANGED")
        }
        if (attempt.action === "add") {
            const panelName = attempt.consumerKey.startsWith("panel:") ? attempt.consumerKey.split(":")[1] : undefined
            const panel = panelName
                ? await ctx.db
                      .query("rolePanels")
                      .withIndex("by_server_name", (q) => q.eq("serverId", serverId).eq("name", panelName))
                      .unique()
                : null
            panelChanged(panel)
            await grantEligibility(
                ctx,
                serverId,
                member,
                attempt.consumerKey,
                attempt.roleId,
                panel?.kind === "verification",
            )
            if (
                panel?.kind === "verification" &&
                !(await rolesAcknowledgment(ctx, serverId, member.userId, member.joinedAt, member.roleIds)).acknowledged
            )
                fail(403, "Verification proof required before role dispatch")
            if (!refs.some((x) => x.desired && x.consumerKey === attempt.consumerKey))
                fail(409, "Role reference withdrawn")
        } else {
            const policy = await rolePolicy(ctx, serverId)
            // Level rewards and ended temporary roles leave at every DEFCON level, with only the bot's own role checks
            if (attempt.consumerKey === "level" || attempt.consumerKey === TEMPORARY_ROLE_KEY)
                await levelRemovalEligibility(ctx, serverId, member, attempt.roleId)
            else if (operation.type === "withdraw" || operation.type === "withdraw-member")
                await requireWithdrawal(ctx, serverId, operation, member.userId, input.actor)
            else if (attempt.consumerKey.startsWith("picker:"))
                await pickerRemovalEligibility(ctx, serverId, member, attempt.consumerKey, attempt.roleId)
            else {
                await participationAvailability(ctx, serverId, member)
                if (policy.defcon !== 3) fail(403, "DEFCON restriction")
                const panel = await ctx.db
                    .query("rolePanels")
                    .withIndex("by_server_name", (q) => q.eq("serverId", serverId).eq("name", operation.name!))
                    .unique()
                if (
                    !panel?.enabled ||
                    panel.withdrawing ||
                    !policy.settings.panelsEnabled ||
                    panel.published?.revision !== operation.revision
                )
                    fail(403, "Role panel unavailable")
                panelChanged(panel)
            }
            safeRole(serverId, attempt.roleId, member.roles, policy.staffRoleIds, false)
            if (!owner.owned || refs.some((x) => x.desired)) fail(409, "Role removal ownership changed")
        }
        await ctx.db.patch(attempt._id, { dispatchedAt: now, claimToken: capability })
        return { claimed: true, dispatchExpiresAt: attempt.dispatchExpiresAt, nativeDeadlineMs: 5000 }
    },
})
export const outcome = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<RolesOutcomeResult> => {
        const input = decode(RolesOutcomeRequest, request)
        const { serverId, attempt, owner } = await boundAttempt(ctx, input),
            now = Date.now(),
            capability = input.claimToken
        if (attempt.dispatchedAt === undefined) {
            if (capability !== undefined || input.outcome !== "failed") fail(409, "Role action was not claimed")
        } else if (attempt.claimToken !== capability) fail(409, "Role claim capability mismatch")
        if (attempt.outcome !== "pending") {
            if (attempt.outcome !== input.outcome) fail(409, "Role outcome is immutable")
            return { recorded: false }
        }
        const noDispatch = attempt.dispatchedAt === undefined
        await ctx.db.patch(attempt._id, {
            outcome: input.outcome,
            finishedAt: now,
            ...(noDispatch ? { noDispatch: true } : {}),
            ...(input.outcome !== "uncertain" ? { expiresAt: now + ROLES_RETENTION } : {}),
        })
        const owned = input.outcome === "succeeded" ? attempt.action === "add" : owner.owned
        await ctx.db.patch(owner._id, {
            status: input.outcome === "uncertain" ? "uncertain" : "idle",
            owned,
            protected: input.outcome === "uncertain" || owned,
            updatedAt: now,
        })
        if (input.outcome === "succeeded" && attempt.action === "remove") await dropUndesiredReferences(ctx, owner._id)
        // A temporary role that came back waits for its end time again
        if (input.outcome === "succeeded" && attempt.action === "add" && attempt.consumerKey === TEMPORARY_ROLE_KEY)
            await settleTemporaryGrant(ctx, serverId, owner, attempt.roleId, attempt.sourceId, now)
        await wakeGreetings(ctx, serverId, owner.userId, owner.joinedAt)
        return { recorded: true }
    },
})

export const reconcile = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<RolesReconcileResult> => {
        const input = decode(RolesReconcileRequest, request),
            now = Date.now(),
            identity = source(input, now)
        await requireAdministrator(ctx, identity.serverId, input.actor, true)
        const attempt = await roleAttempt(ctx, identity.serverId, input.attemptId),
            owner = await ctx.db.get(attempt.ownershipId)
        if (
            !owner ||
            input.generation !== attempt.generation ||
            owner.generation !== attempt.generation ||
            owner.attemptId !== attempt._id
        )
            fail(409, "Role recovery binding changed")
        const observation = input.observation,
            observedAt = integer(observation.observedAt, now - 60000, now + 1000),
            observedEpoch = observation.joinedAt
        if (observation.userId !== owner.userId || observation.roleId !== owner.roleId)
            fail(409, "Role recovery subject mismatch")
        // One command reconciles each unconfirmed role of a member once
        if (!(await rolesReceipt(ctx, identity.serverId, `${identity.messageId}:reconcile:${attempt._id}`, now)))
            return { recorded: false, claim: await publicRoleClaim(ctx, owner) }
        const closedAt = dispatchClosedAt(attempt)
        if (attempt.outcome === "pending" || observedAt < closedAt || now < closedAt)
            fail(409, "Role dispatch window remains open")
        // Someone who left, whose observation names no membership, took the role along like someone who rejoined
        const sameEpoch = observedEpoch === owner.joinedAt
        if (attempt.outcome !== "uncertain" && sameEpoch && observation.present)
            return { recorded: false, claim: await publicRoleClaim(ctx, owner) }
        // An uncertain addition never establishes ownership, so a present role is unlocked but left unmanaged
        const owned = sameEpoch && observation.present && owner.owned
        await ctx.db.patch(owner._id, { owned, protected: owned, status: "idle", updatedAt: now })
        if (!sameEpoch) {
            for (const ref of await ownerReferences(ctx, owner._id)) {
                await ctx.db.delete(ref._id)
            }
        } else if (!owned) await dropUndesiredReferences(ctx, owner._id)
        await ctx.db.patch(attempt._id, { observationAt: observedAt, expiresAt: now + ROLES_RETENTION })
        await wakeGreetings(ctx, identity.serverId, owner.userId, owner.joinedAt)
        return { recorded: true, claim: await publicRoleClaim(ctx, (await ctx.db.get(owner._id))!) }
    },
})

async function age(ctx: MutationCtx, now: number, serverId?: string) {
    const rows = await (
        serverId === undefined
            ? ctx.db
                  .query("roleAttempts")
                  .withIndex("by_pending", (q) => q.eq("outcome", "pending").lte("dispatchExpiresAt", now - 10000))
            : ctx.db.query("roleAttempts").withIndex("by_server_pending", (q) =>
                  q
                      .eq("serverId", serverId)
                      .eq("outcome", "pending")
                      .lte("dispatchExpiresAt", now - 10000),
              )
    ).take(ROLES_BATCH)
    let uncertain = 0
    for (const attempt of rows) if (!(await expire(ctx, attempt, now))) uncertain++
    return { processed: rows.length, uncertain }
}
async function expire(ctx: MutationCtx, attempt: Doc<"roleAttempts">, now: number) {
    const owner = await ctx.db.get(attempt.ownershipId)
    const noDispatch = attempt.dispatchedAt === undefined
    await ctx.db.patch(attempt._id, {
        outcome: noDispatch ? "failed" : "uncertain",
        finishedAt: now,
        ...(noDispatch ? { noDispatch: true, expiresAt: now + ROLES_RETENTION } : {}),
    })
    if (owner?.attemptId === attempt._id && owner.generation === attempt.generation) {
        await ctx.db.patch(owner._id, {
            status: noDispatch ? "idle" : "uncertain",
            protected: !noDispatch || owner.owned,
            updatedAt: now,
        })
    }
    return noDispatch
}
export const observe = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<RolesObserveResult> => {
        const input = decode(RolesObserveRequest, request),
            serverId = input.serverId
        if (input.mode === "left") {
            const now = Date.now()
            await recordDeparture(ctx, serverId, input.userId, integer(input.observedAt, now - 60000, now + 1000))
            return { uncertainAttempts: 0 }
        }
        // A restarted bot holds no unclaimed verification grant, so the proof can reserve it again within its own window
        for (const attempt of await ctx.db
            .query("roleAttempts")
            .withIndex("by_server_pending", (q) => q.eq("serverId", serverId).eq("outcome", "pending"))
            .take(ROLES_BATCH))
            if (attempt.dispatchedAt === undefined && attempt.sourceId.startsWith("verify_"))
                await expire(ctx, attempt, Date.now())
        const aged = await age(ctx, Date.now(), serverId)
        if (aged.processed === ROLES_BATCH)
            await ctx.scheduler.runAfter(0, internal.roleLifecycle.observe, { request: input })
        return { uncertainAttempts: aged.uncertain }
    },
})
/** Role records and an accepted rules message stay this long after their member left */
const DEPARTED_MS = 30 * ROLES_DAY
/** Members who left whose records one cleanup pass deletes, and role records of one of them it reads */
const DEPARTED_BATCH = 8
const roleRows = (ctx: MutationCtx, serverId: string, userId: string) =>
    ctx.db
        .query("roleOwnership")
        .withIndex("by_server_member_role", (q) => q.eq("serverId", serverId).eq("userId", userId))
const acknowledgmentRows = (ctx: MutationCtx, serverId: string, userId: string) =>
    ctx.db
        .query("roleAcknowledgments")
        .withIndex("by_server_member", (q) => q.eq("serverId", serverId).eq("userId", userId))
/** Notes that a member left. Someone NeonFlux keeps no role record or acceptance of needs no note */
async function recordDeparture(ctx: MutationCtx, serverId: string, userId: string, leftAt: number) {
    if (!(await roleRows(ctx, serverId, userId).first()) && !(await acknowledgmentRows(ctx, serverId, userId).first()))
        return
    const old = await ctx.db
            .query("roleDepartures")
            .withIndex("by_server_member", (q) => q.eq("serverId", serverId).eq("userId", userId))
            .unique(),
        value = { leftAt, expiresAt: leftAt + DEPARTED_MS }
    if (old) await ctx.db.patch(old._id, value)
    else await ctx.db.insert("roleDepartures", { serverId, userId, ...value })
}
/** Deletes the role records and acceptances of memberships that ended 30 days ago. A member who came back keeps the ones of the new membership */
async function cleanupDepartures(ctx: MutationCtx, now: number) {
    const departures = await ctx.db
        .query("roleDepartures")
        .withIndex("by_expiry", (q) => q.lte("expiresAt", now))
        .take(DEPARTED_BATCH)
    let more = departures.length === DEPARTED_BATCH
    for (const departure of departures) {
        const { serverId, userId, leftAt } = departure,
            ended = (row: { joinedAt: string }) => Date.parse(row.joinedAt) <= leftAt
        // Memberships follow each other in the index, so the ended ones come first
        const owners = await roleRows(ctx, serverId, userId).take(ROLES_BATCH)
        for (const owner of owners.filter(ended)) await forgetRoleOwner(ctx, owner, now)
        for (const row of (await acknowledgmentRows(ctx, serverId, userId).take(ROLES_BATCH)).filter(ended))
            await ctx.db.delete(row._id)
        // The rest of a member with more records goes with the next pass
        if (owners.length === ROLES_BATCH && owners.every(ended)) more = true
        else await ctx.db.delete(departure._id)
    }
    return more
}
export async function cleanupRoles(ctx: MutationCtx, now: number) {
    const aged = await age(ctx, now)
    const attempts = await ctx.db
        .query("roleAttempts")
        .withIndex("by_expiry", (q) => q.gt("expiresAt", 0).lte("expiresAt", now))
        .take(ROLES_BATCH)
    for (const attempt of attempts) {
        const owner = await ctx.db.get(attempt.ownershipId)
        if (owner?.attemptId === attempt._id && owner.status !== "idle") continue
        if (owner?.attemptId === attempt._id) {
            if (!owner.owned && !(await ownerReferences(ctx, owner._id)).length) {
                await ctx.db.delete(owner._id)
            } else await ctx.db.patch(owner._id, { attemptId: undefined })
        }
        await ctx.db.delete(attempt._id)
    }
    const receipts = await ctx.db
        .query("roleReceipts")
        .withIndex("by_expiry", (q) => q.lte("expiresAt", now))
        .take(ROLES_BATCH)
    for (const row of receipts) {
        await ctx.db.delete(row._id)
    }
    const participation = await ctx.db
        .query("roleParticipationReceipts")
        .withIndex("by_expiry", (q) => q.lte("expiresAt", now))
        .take(ROLES_BATCH)
    for (const row of participation) {
        await ctx.db.delete(row._id)
    }
    const jobs = await ctx.db
        .query("roleWithdrawals")
        .withIndex("by_expiry", (q) => q.gt("expiresAt", 0).lte("expiresAt", now))
        .take(ROLES_BATCH)
    for (const job of jobs) await ctx.db.delete(job._id)
    const reactions = await ctx.db
        .query("roleReactionJobs")
        .withIndex("by_expiry", (q) => q.gt("expiresAt", 0).lte("expiresAt", now))
        .take(ROLES_BATCH)
    for (const job of reactions) if (!job.active) await ctx.db.delete(job._id)
    const waits = await cleanupAutoroleWaits(ctx, now),
        departed = await cleanupDepartures(ctx, now)
    return {
        more:
            departed ||
            [
                aged.processed,
                attempts.length,
                receipts.length,
                participation.length,
                jobs.length,
                reactions.length,
                waits,
            ].some((x) => x === ROLES_BATCH),
    }
}
