import type { MutationCtx } from "./_generated/server.js"
import type { Doc } from "./_generated/dataModel.js"
import { retireSuggestionPost } from "./publishing.ts"
import { terminalSuggestion, SUGGESTIONS_BATCH } from "./suggestionsDomain.ts"
import { expiredSuggestion, patchSuggestionCard, suggestionCount } from "./suggestionsStore.ts"
import { fail } from "./validation.ts"

export async function forgetSuggestion(
    ctx: MutationCtx,
    row: Doc<"suggestions">,
): Promise<{ complete: boolean; removed: number }> {
    if (!terminalSuggestion(row.state) && !expiredSuggestion(row))
        fail(409, "Terminal suggestion required before forgetting")
    if (
        await ctx.db
            .query("publishingAttempts")
            .withIndex("by_suggestion_unresolved", (q) =>
                q.eq("serverId", row.serverId).eq("consumer.suggestionNo", row.suggestionNo).eq("unresolved", true),
            )
            .first()
    )
        fail(409, "Unresolved suggestion publication preserved")
    await ctx.db.patch(row._id, { forgetting: true })
    await patchSuggestionCard(ctx, row, { dirty: false, cardState: "current" })
    let removed = 0
    const votes = await ctx.db
        .query("suggestionVotes")
        .withIndex("by_suggestion_user", (q) => q.eq("serverId", row.serverId).eq("suggestionNo", row.suggestionNo))
        .take(SUGGESTIONS_BATCH + 1)
    const batchVotes = votes.slice(0, SUGGESTIONS_BATCH)
    for (const vote of batchVotes) {
        await ctx.db.delete(vote._id)
        removed++
    }
    if (removed) {
        await suggestionCount(ctx, row.serverId, "voters", -removed)
        await ctx.db.patch(row._id, {
            voters: row.voters - removed,
            up: row.up - batchVotes.filter((v) => v.choice === "up").length,
            down: row.down - batchVotes.filter((v) => v.choice === "down").length,
        })
    }
    if (votes.length > SUGGESTIONS_BATCH || removed === SUGGESTIONS_BATCH) return { complete: false, removed }
    const posts = await ctx.db
        .query("publishingPosts")
        .withIndex("by_suggestion", (q) => q.eq("serverId", row.serverId).eq("consumer.suggestionNo", row.suggestionNo))
        .take(2)
    for (const post of posts) {
        const retired = await retireSuggestionPost(ctx, post, SUGGESTIONS_BATCH - removed)
        removed += retired.removed
        if (!retired.complete || removed === SUGGESTIONS_BATCH) return { complete: false, removed }
        if (post.postNo === row.postNo) await ctx.db.patch(row._id, { postNo: undefined, attemptId: undefined })
    }
    if (
        await ctx.db
            .query("publishingPosts")
            .withIndex("by_suggestion", (q) =>
                q.eq("serverId", row.serverId).eq("consumer.suggestionNo", row.suggestionNo),
            )
            .first()
    )
        return { complete: false, removed }
    await ctx.db.delete(row._id)
    await suggestionCount(ctx, row.serverId, "suggestions", -1)
    return { complete: true, removed: removed + 1 }
}

export async function cleanupSuggestions(ctx: MutationCtx, now: number) {
    let removed = 0,
        continuation = false
    const receipts = await ctx.db
        .query("suggestionReceipts")
        .withIndex("by_expiry", (q) => q.lte("expiresAt", now))
        .take(SUGGESTIONS_BATCH)
    const receiptDeltas = new Map<string, { staff: number; member: number }>()
    for (const receipt of receipts) {
        await ctx.db.delete(receipt._id)
        let entry = receiptDeltas.get(receipt.serverId)
        if (!entry) {
            entry = { staff: 0, member: 0 }
            receiptDeltas.set(receipt.serverId, entry)
        }
        if (receipt.category === "staff") entry.staff++
        else entry.member++
        removed++
    }
    for (const [serverId, delta] of receiptDeltas) {
        if (delta.staff) await suggestionCount(ctx, serverId, "staffReceipts", -delta.staff)
        if (delta.member) await suggestionCount(ctx, serverId, "memberReceipts", -delta.member)
    }
    continuation ||= receipts.length === SUGGESTIONS_BATCH
    const rows = await ctx.db
        .query("suggestions")
        .withIndex("by_history", (q) => q.gt("cleanupAt", 0).lte("cleanupAt", now))
        .take(SUGGESTIONS_BATCH)
    continuation ||= rows.length === SUGGESTIONS_BATCH
    for (const [index, row] of rows.entries()) {
        if (
            await ctx.db
                .query("publishingAttempts")
                .withIndex("by_suggestion_unresolved", (q) =>
                    q.eq("serverId", row.serverId).eq("consumer.suggestionNo", row.suggestionNo).eq("unresolved", true),
                )
                .first()
        ) {
            await ctx.db.patch(row._id, { cleanupAt: now + 86400000 })
            continue
        }
        const result = await forgetSuggestion(ctx, row)
        removed += result.removed
        // Due definitions after this one wait for the next pass
        continuation ||= !result.complete || index < rows.length - 1
        // One retained definition per transaction bounds all dependent erasure work
        break
    }
    return { removed, more: continuation }
}
