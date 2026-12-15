import type { MutationCtx } from "./_generated/server.js"
import { age, releaseConsumerPublication } from "./publishing.ts"
import { MILESTONES_BATCH, MILESTONES_DAY } from "./milestonesDomain.ts"
import { closeMilestoneDelivery, milestoneCount } from "./milestonesStore.ts"
import { panelPost } from "./rolesStore.ts"

export async function cleanupMilestones(ctx: MutationCtx, now: number) {
    let removed = 0
    const receiptDeltas = new Map<string, { staff: number; member: number }>()
    const addReceiptDelta = (serverId: string, category: string) => {
        let entry = receiptDeltas.get(serverId)
        if (!entry) {
            entry = { staff: 0, member: 0 }
            receiptDeltas.set(serverId, entry)
        }
        if (category === "staff") entry.staff++
        else entry.member++
    }
    const receipts = await ctx.db
        .query("milestoneReceipts")
        .withIndex("by_receipt_expiry", (q) => q.gt("receiptExpiresAt", 0).lte("receiptExpiresAt", now))
        .take(MILESTONES_BATCH)
    for (const row of receipts) {
        await ctx.db.patch(row._id, { receiptExpiresAt: undefined })
        addReceiptDelta(row.serverId, row.category)
    }
    const fences = await ctx.db
        .query("milestoneReceipts")
        .withIndex("by_expiry", (q) => q.lte("expiresAt", now))
        .take(MILESTONES_BATCH)
    for (const row of fences) {
        if (row.receiptExpiresAt !== undefined) addReceiptDelta(row.serverId, row.category)
        await ctx.db.delete(row._id)
        removed++
    }
    for (const [serverId, delta] of receiptDeltas) {
        if (delta.staff) await milestoneCount(ctx, serverId, "staffReceipts", -delta.staff)
        if (delta.member) await milestoneCount(ctx, serverId, "memberReceipts", -delta.member)
    }
    const consumed = await ctx.db
        .query("milestoneConsumed")
        .withIndex("by_expiry", (q) => q.lte("expiresAt", now))
        .take(MILESTONES_BATCH)
    for (const row of consumed) {
        await ctx.db.delete(row._id)
        removed++
    }
    const members = await ctx.db
        .query("milestoneMembers")
        .withIndex("by_expiry", (q) => q.lte("expiresAt", now))
        .take(MILESTONES_BATCH)
    for (const row of members) {
        const active = await ctx.db
            .query("milestoneEnrollments")
            .withIndex("by_user_kind", (q) => q.eq("serverId", row.serverId).eq("userId", row.userId))
            .first()
        if (active) await ctx.db.patch(row._id, { expiresAt: now + 400 * MILESTONES_DAY })
        else {
            await ctx.db.delete(row._id)
            removed++
        }
    }
    // Two days late is past any local due day. Visits close the rest sooner
    const late = await ctx.db
        .query("milestoneDeliveries")
        .withIndex("by_global_due", (q) => q.eq("active", true).lte("dueAt", now - 2 * MILESTONES_DAY))
        .take(MILESTONES_BATCH)
    for (const row of late) await closeMilestoneDelivery(ctx, row, "skipped", "late-window")
    const expired = await ctx.db
        .query("milestoneDeliveries")
        .withIndex("by_history", (q) => q.gt("historyExpiresAt", 0).lte("historyExpiresAt", now))
        .take(MILESTONES_BATCH)
    const deliveryCounts = new Map<string, number>()
    for (const row of expired) {
        let attempt = row.attemptId ? await ctx.db.get(row.attemptId) : null
        if (attempt?.outcome === "pending") {
            await age(ctx, attempt, now)
            attempt = await ctx.db.get(attempt._id)
        }
        if (
            attempt &&
            (attempt.outcome === "pending" ||
                attempt.unresolved ||
                (await panelPost(ctx, row.serverId, attempt.postNo)))
        ) {
            await ctx.db.patch(row._id, { historyExpiresAt: now + MILESTONES_DAY })
            continue
        }
        await releaseConsumerPublication(ctx, row, "milestone")
        await ctx.db.delete(row._id)
        deliveryCounts.set(row.serverId, (deliveryCounts.get(row.serverId) ?? 0) + 1)
        removed++
    }
    for (const [serverId, count] of deliveryCounts) await milestoneCount(ctx, serverId, "deliveries", -count)
    return {
        removed,
        more: [receipts, fences, consumed, members, late, expired].some((page) => page.length === MILESTONES_BATCH),
    }
}
