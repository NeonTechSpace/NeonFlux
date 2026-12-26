import { v } from "convex/values"
import {
    MilestonesDeliveryRequest,
    type MilestonesDeliveryGrant,
    type MilestonesDeliveryResult,
    type MilestonesMemberTarget,
    type MilestonesMembershipObservation,
} from "@neonflux/contracts/milestones"
import { serviceMutation } from "./serviceGuard.ts"
import { internalMutation, type MutationCtx } from "./_generated/server.js"
import { internal } from "./_generated/api.js"
import { age, publicAttempt, reservePublishing } from "./publishing.ts"
import { milestoneDeliveryContext, renderMilestone, MILESTONES_BATCH } from "./milestonesDomain.ts"
import {
    type MilestoneBatchCache,
    availableMilestone,
    boundMilestoneDelivery,
    deliveryBinding,
    followedMilestoneTemplate,
    holdMilestone,
    milestoneEnrollment,
    milestoneParticipantEligible,
    milestoneState,
    progressMilestone,
    publicMilestoneDelivery,
    removeMilestoneEnrollment,
} from "./milestonesStore.ts"
import { defconHoldsAutomation, scheduleAutomation } from "./schedulesStore.ts"
import { recentObservation } from "./schedulesDomain.ts"
import { decode, fail, failedWith } from "./validation.ts"
import { ringWork } from "./workSignal.ts"
// The caller has checked that the observation is fresh
async function observeTarget(
    ctx: MutationCtx,
    serverId: string,
    target: MilestonesMemberTarget,
    observed: MilestonesMembershipObservation,
) {
    if (observed.userId !== target.userId) fail(409, "Milestone observed member changed")
    const row = await milestoneEnrollment(ctx, serverId, target.userId, target.kind)
    if (
        !row ||
        row.revision !== target.consentRevision ||
        row.joinedAt !== target.joinedAt ||
        row.consentedAt !== target.consentedAt ||
        observed.observedAt < Math.max(row.observedAt, row.consentedAt)
    )
        return false
    if (observed.status === "present" && observed.joinedAt === row.joinedAt) {
        await ctx.db.patch(row._id, { observedAt: observed.observedAt })
        return false
    }
    await removeMilestoneEnrollment(ctx, row, "membership")
    return true
}
export const delivery = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<MilestonesDeliveryResult> => {
        const { serverId, operation: op } = decode(MilestonesDeliveryRequest, request),
            now = Date.now()
        if (op.type === "enrolled")
            return {
                type: "progress",
                recorded: !!(await ctx.db
                    .query("milestoneEnrollments")
                    .withIndex("by_user_kind", (q) => q.eq("serverId", serverId))
                    .first()),
            }
        if (op.type === "member-targets") {
            const userId = op.userId
            // A member has at most one birthday and one anniversary enrollment
            const rows = await ctx.db
                .query("milestoneEnrollments")
                .withIndex("by_user_kind", (q) => q.eq("serverId", serverId).eq("userId", userId))
                .take(2)
            return {
                type: "member-targets",
                targets: rows.map((row) => ({
                    kind: row.kind,
                    userId: row.userId,
                    joinedAt: row.joinedAt,
                    consentRevision: row.revision,
                    consentedAt: row.consentedAt,
                })),
            }
        }
        if (op.type === "member-observation") {
            recentObservation(op.observation.observedAt)
            return { type: "progress", recorded: await observeTarget(ctx, serverId, op.target, op.observation) }
        }
        if (op.type === "list") {
            const current = await milestoneState(ctx, serverId),
                explicit = op.cursor
            if (explicit && explicit.throughAt > now) fail(400, "Invalid milestone due cursor")
            const throughAt = explicit?.throughAt ?? current.discoveryThroughAt ?? now
            const page = await ctx.db
                .query("milestoneEnrollments")
                .withIndex("by_discovery", (q) => q.eq("serverId", serverId).lte("nextCheckAt", throughAt))
                .paginate({
                    cursor: explicit ? explicit.cursor : (current.discoveryCursor ?? null),
                    numItems: MILESTONES_BATCH,
                })
            const deliveries = [],
                held = await defconHoldsAutomation(ctx, serverId),
                cache: MilestoneBatchCache = { settings: current, routes: new Map() }
            for (const enrollment of page.page) {
                const progressed = await progressMilestone(ctx, enrollment, cache)
                if (!progressed) continue
                const { row } = progressed
                const status = progressed.status ?? (await availableMilestone(ctx, row, cache, enrollment))
                // A post that is due but not ready is waiting for the route or the module to be on
                if ((status === "ready" && held) || (status === "waiting" && now >= row.dueAt))
                    await holdMilestone(ctx, enrollment, row)
                else if (status === "ready") deliveries.push(publicMilestoneDelivery(row))
            }
            await ctx.db.patch(current._id, {
                discoveryCursor: page.isDone ? undefined : page.continueCursor,
                discoveryThroughAt: page.isDone ? undefined : throughAt,
            })
            return {
                type: "deliveries",
                deliveries,
                hasMore: !page.isDone,
                ...(!page.isDone ? { nextCursor: { cursor: page.continueCursor, throughAt } } : {}),
            }
        }
        const row = await boundMilestoneDelivery(ctx, serverId, op.binding)
        if (op.type === "membership") {
            const observed = op.observation
            recentObservation(observed.observedAt)
            if (observed.userId !== row.userId) fail(409, "Milestone observed member changed")
            const enrollments = await ctx.db
                .query("milestoneEnrollments")
                .withIndex("by_member_epoch", (q) =>
                    q.eq("serverId", serverId).eq("userId", row.userId).eq("joinedAt", row.joinedAt),
                )
                .take(2)
            let recorded = false
            for (const enrollment of enrollments) {
                // The locator's exact consent protects later enrollment of the same raw epoch
                if (
                    (enrollment.kind === row.kind && enrollment.revision !== row.consentRevision) ||
                    enrollment.revision > row.consentRevision ||
                    enrollment.consentedAt > row.createdAt
                )
                    continue
                recorded =
                    (await observeTarget(
                        ctx,
                        serverId,
                        {
                            kind: enrollment.kind,
                            userId: enrollment.userId,
                            joinedAt: enrollment.joinedAt,
                            consentRevision: enrollment.revision,
                            consentedAt: enrollment.consentedAt,
                        },
                        observed,
                    )) || recorded
            }
            return { type: "progress", recorded }
        }
        const status = await availableMilestone(ctx, row)
        if (op.type === "defer") {
            if (status !== "ready" && status !== "waiting") return { type: "progress", recorded: false }
            await ctx.db.patch(row._id, {
                nextCheckAt: now + 60000,
                ...(!row.attemptId ? { state: "blocked" as const, reason: "permission" as const } : {}),
            })
            const enrollment = await milestoneEnrollment(ctx, serverId, row.userId, row.kind)
            if (enrollment?.deliveryId === row._id) await ctx.db.patch(enrollment._id, { nextCheckAt: now + 60000 })
            return { type: "progress", recorded: true }
        }
        if (status !== "ready") return { type: "reservation", status }
        const context = milestoneDeliveryContext(op.context)
        if (
            context.participant.member.userId !== row.userId ||
            context.participant.channelId !== row.channelId ||
            context.participant.botId !== context.automation.botId
        )
            fail(403, "Milestone participant identity changed")
        if (context.participant.member.joinedAt !== row.joinedAt) {
            const enrollment = await milestoneEnrollment(ctx, serverId, row.userId, row.kind)
            if (
                enrollment?.revision === row.consentRevision &&
                context.participant.observedAt >= Math.max(enrollment.consentedAt, enrollment.observedAt)
            )
                await removeMilestoneEnrollment(ctx, enrollment, "membership")
            return { type: "reservation", status: "cancelled" }
        }
        try {
            await scheduleAutomation(ctx, serverId, context.automation, row.channelId)
            await milestoneParticipantEligible(ctx, serverId, context.participant, row.channelId, row.userId)
        } catch (error) {
            if (!failedWith(error, 403)) throw error
            await ctx.db.patch(row._id, {
                nextCheckAt: now + 60000,
                ...(!row.attemptId ? { state: "blocked" as const, reason: "permission" as const } : {}),
            })
            return { type: "reservation", status: "waiting" }
        }
        if (row.attemptId) {
            const attempt = await ctx.db.get(row.attemptId)
            if (
                !attempt ||
                attempt.consumer?.type !== "milestone" ||
                attempt.consumer.deliveryId !== row._id ||
                attempt.botId !== context.automation.botId
            )
                fail(409, "Reserved milestone changed")
            if (now >= attempt.dispatchExpiresAt) {
                await age(ctx, attempt, now)
                return { type: "reservation", status: "terminal" }
            }
            const { outcome, createdAt, finishedAt, dispatchedAt, noDispatch, observation, resolution, ...grant } =
                publicAttempt(attempt)
            return { type: "reservation", status: "reserved", grant: grant as MilestonesDeliveryGrant }
        }
        // The delivery follows its template's latest content. The new template and content are saved in this same transaction,
        // so the publication fence matches them
        const followed = await followedMilestoneTemplate(ctx, serverId, row.kind, row)
        if (JSON.stringify(followed) !== JSON.stringify({ template: row.template, content: row.content }))
            await ctx.db.patch(row._id, { template: followed.template, content: followed.content })
        const reserved = await reservePublishing(ctx, {
            serverId,
            actorId: context.automation.botId,
            botId: context.automation.botId,
            channelId: row.channelId,
            sourceId: `milestone_timer_${row._id}`,
            source: { type: "milestone-timer", deliveryId: row._id, dueAt: row.dueAt },
            provenance: {
                type: "milestone",
                kind: row.kind,
                intentRevision: row.intentRevision,
                template: followed.template,
            },
            consumer: { type: "milestone", ...deliveryBinding(row) },
            content: renderMilestone(
                followed.content,
                row.kind,
                context.participant.userName,
                context.participant.serverName,
                row.completedYears,
                row.userId,
            ),
            expiresAt: now + 180000,
        })
        const attemptId = ctx.db.normalizeId("publishingAttempts", reserved.grant.attemptId)!
        await ctx.db.patch(row._id, {
            state: "reserved",
            reason: undefined,
            postNo: reserved.post.postNo,
            attemptId,
            nextCheckAt: now,
        })
        return { type: "reservation", status: "reserved", grant: reserved.grant as MilestonesDeliveryGrant }
    },
})
/**
 * Makes the due posts that DEFCON held due again once DEFCON is back at 3. Each transaction reads one page of the server's due
 * active deliveries, wakes each one's enrollment, which discovery reads, and schedules the next page. It stops if DEFCON falls
 * below 3 again
 */
export const wake = internalMutation({
    args: { serverId: v.string(), throughAt: v.number(), cursor: v.union(v.string(), v.null()) },
    handler: async (ctx, { serverId, throughAt, cursor }) => {
        if (await defconHoldsAutomation(ctx, serverId)) return
        const now = Date.now()
        const page = await ctx.db
            .query("milestoneDeliveries")
            .withIndex("by_server_due", (q) => q.eq("serverId", serverId).eq("active", true).lte("dueAt", throughAt))
            .paginate({ cursor, numItems: MILESTONES_BATCH })
        let woken = false
        for (const row of page.page) {
            if (row.claimedAt !== undefined) continue
            const enrollment = await milestoneEnrollment(ctx, serverId, row.userId, row.kind)
            if (enrollment?.deliveryId === row._id && enrollment.nextCheckAt > now) {
                await ctx.db.patch(enrollment._id, { nextCheckAt: now })
                woken = true
            }
            if (row.nextCheckAt > now) await ctx.db.patch(row._id, { nextCheckAt: now })
        }
        // No bot request reports this new due work, so the work signal tells the bot at once
        if (woken) await ringWork(ctx)
        if (!page.isDone)
            await ctx.scheduler.runAfter(0, internal.milestonesDelivery.wake, {
                serverId,
                throughAt,
                cursor: page.continueCursor,
            })
    },
})
