import { isGameStore } from "@neonflux/contracts/feeds"
import { changeConfiguration } from "./configurationChange.ts"
import { bumpConfigurationRevision } from "./configurationRevision.ts"
import { v } from "convex/values"
import { cutText, isName } from "@neonflux/contracts/common"
import {
    PublishingObservation,
    equalPublishingContent,
    type PublishingAttempt,
    type PublishingConsumer,
    type PublishingContent,
    type PublishingGrant,
    type PublishingKind,
    type PublishingPost,
    type PublishingProvenance,
    type PublishingSource,
} from "@neonflux/contracts/publishing-base"
import {
    PublishingConfigurationOperation,
    PublishingDispatchRequest,
    PublishingManageOperation,
    PublishingManageRequest,
    PublishingObserveRequest,
    PublishingOutcomeRequest,
    PublishingQueryRequest,
    PublishingReconcileRequest,
    type PublishingDispatchPolicy,
    type PublishingDispatchResult,
    type PublishingDraft,
    type PublishingManageResult,
    type PublishingObserveResult,
    type PublishingOutcomeResult,
    type PublishingQueryResult,
    type PublishingReconcileResult,
} from "@neonflux/contracts/publishing"
import { serviceMutation, serviceQuery } from "./serviceGuard.ts"
import type { MutationCtx, QueryCtx } from "./_generated/server.js"
import type { Doc } from "./_generated/dataModel.js"
import { internal } from "./_generated/api.js"
import {
    canonicalPublishingContent,
    editPublishingContent,
    PUBLISHING_BATCH,
    PUBLISHING_DAY,
    publishingContent,
    publishingName,
} from "./publishingDomain.ts"
import { decode, fail, requireId, requireServer, fresh, integer, source } from "./validation.ts"
import { livePanelPost, protectedPanelPost } from "./rolesStore.ts"
import { requireAdministrator } from "./moderationStore.ts"
import {
    claimEventPublishing,
    eventPublishingFence,
    forgetReminderMentions,
    syncEventPublishing,
} from "./eventsStore.ts"
import { claimSchedulePublishing, schedulePublishingFence, syncSchedulePublishing } from "./schedulesStore.ts"
import { claimMilestonePublishing, milestonePublishingFence, syncMilestonePublishing } from "./milestonesStore.ts"
import { suggestionPublishingFence, syncSuggestionPublishing } from "./suggestionsStore.ts"
import { dashboardConfigurationPublishingFence } from "./dashboardConfiguration.ts"
import { dashboardPublishingFence } from "./dashboardRoles.ts"
import { dashboardMessagePublishingFence } from "./dashboardMessages.ts"
import { protectedShowcasePost, showcasePublishingFence } from "./showcases.ts"
import { syncYoutubePublishing, youtubePublishingFence } from "./youtubeStore.ts"
import { syncTwitchPublishing, twitchPublishingFence } from "./twitchStore.ts"
import { syncFeedPublishing, feedPublishingFence } from "./feedStore.ts"
import { syncGiveawayPublishing, giveawayPublishingFence } from "./giveawaysStore.ts"
import { syncBoardPublishing, boardPublishingFence } from "./boardsStore.ts"

// Retained posts and attempts protect exact native IDs even for disabled consumers
export async function publishingProtectsMessage(
    ctx: QueryCtx | MutationCtx,
    serverId: string,
    channelId: string,
    messageId: string,
) {
    return (
        !!(await ctx.db
            .query("publishingPosts")
            .withIndex("by_native_message", (q) =>
                q.eq("serverId", serverId).eq("channelId", channelId).eq("messageId", messageId),
            )
            .first()) ||
        !!(await ctx.db
            .query("publishingAttempts")
            .withIndex("by_native_message", (q) =>
                q.eq("serverId", serverId).eq("channelId", channelId).eq("messageId", messageId),
            )
            .first())
    )
}

type Read = MutationCtx | QueryCtx
const policy = { windowMs: 180000, nativeDeadlineMs: 5000, marginMs: 5000 } satisfies PublishingDispatchPolicy
const DISPATCH_WINDOW = policy.windowMs,
    NATIVE_DEADLINE = policy.nativeDeadlineMs,
    DISPATCH_MARGIN = policy.marginMs
const RETENTION = 180 * PUBLISHING_DAY
const dispatchClosed = (attempt: Doc<"publishingAttempts">, now: number) =>
    attempt.dispatchedAt === undefined
        ? attempt.outcome !== "pending" || now >= attempt.dispatchExpiresAt
        : now >= attempt.dispatchExpiresAt + attempt.nativeDeadlineMs + DISPATCH_MARGIN
async function settings(ctx: Read, serverId: string) {
    return ctx.db
        .query("publishingSettings")
        .withIndex("by_server", (q) => q.eq("serverId", serverId))
        .unique()
}
async function state(ctx: MutationCtx, serverId: string) {
    const existing = await settings(ctx, serverId)
    if (existing) return existing
    const id = await ctx.db.insert("publishingSettings", { serverId, enabled: false, nextPostNo: 1 })
    return (await ctx.db.get(id))!
}
async function reserveSource(ctx: MutationCtx, serverId: string, sourceId: string, now: number) {
    const old = await ctx.db
        .query("publishingReceipts")
        .withIndex("by_server_source", (q) => q.eq("serverId", serverId).eq("sourceId", sourceId))
        .unique()
    if (old) return false
    await ctx.db.insert("publishingReceipts", { serverId, sourceId, createdAt: now, expiresAt: now + PUBLISHING_DAY })
    return true
}
async function draft(ctx: Read, serverId: string, kind: PublishingKind, name: string, revision?: number) {
    const row = await ctx.db
        .query("publishingDrafts")
        .withIndex("by_server_kind_name", (q) =>
            q.eq("serverId", serverId).eq("kind", kind).eq("name", publishingName(name)),
        )
        .unique()
    if (!row) fail(404, "Publishing draft not found")
    if (revision !== undefined && row.revision !== revision) fail(409, "Publishing draft changed")
    return row
}
/** The template a route follows by name, as it is now, or null when it is gone or the name is not valid */
export async function currentTemplate(
    ctx: Read,
    serverId: string,
    name: string,
): Promise<Doc<"publishingDrafts"> | null> {
    const key = name.trim().toLowerCase()
    if (!isName(key)) return null
    return await ctx.db
        .query("publishingDrafts")
        .withIndex("by_server_kind_name", (q) => q.eq("serverId", serverId).eq("kind", "template").eq("name", key))
        .unique()
}
async function post(ctx: Read, serverId: string, postNo: number, generation?: number) {
    const row = await ctx.db
        .query("publishingPosts")
        .withIndex("by_server_post", (q) => q.eq("serverId", serverId).eq("postNo", postNo))
        .unique()
    if (!row) fail(404, "Tracked post not found")
    if (generation !== undefined && row.generation !== generation) fail(409, "Tracked post changed")
    return row
}
export function publicDraft(row: Doc<"publishingDrafts">): PublishingDraft {
    return {
        kind: row.kind,
        name: row.name,
        revision: row.revision,
        content: row.content,
        canonicalContent: row.canonicalContent,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    }
}
export function publicAttempt(row: Doc<"publishingAttempts">): PublishingAttempt {
    return {
        attemptId: row._id,
        postNo: row.postNo,
        generation: row.generation,
        sourceId: row.sourceId,
        actorId: row.actorId,
        botId: row.botId,
        action: row.action,
        channelId: row.channelId,
        ...(row.messageId ? { messageId: row.messageId } : {}),
        ...(row.draftKind
            ? { draftKind: row.draftKind, draftName: row.draftName!, draftRevision: row.draftRevision! }
            : {}),
        ...(row.source ? { source: row.source } : {}),
        ...(row.provenance ? { provenance: row.provenance } : {}),
        ...(row.consumer ? { consumer: row.consumer } : {}),
        content: row.content,
        canonicalContent: row.canonicalContent,
        ...(row.expectedContent ? { expectedContent: row.expectedContent } : {}),
        ...(row.forumPostName !== undefined ? { forumPostName: row.forumPostName } : {}),
        ...(row.threadId ? { threadId: row.threadId } : {}),
        dispatchExpiresAt: row.dispatchExpiresAt,
        nativeDeadlineMs: row.nativeDeadlineMs,
        ...(row.dispatchedAt !== undefined ? { dispatchedAt: row.dispatchedAt } : {}),
        ...(row.noDispatch ? { noDispatch: true } : {}),
        outcome: row.outcome,
        createdAt: row.createdAt,
        ...(row.finishedAt !== undefined ? { finishedAt: row.finishedAt } : {}),
        ...(row.observation ? { observation: row.observation } : {}),
        ...(row.resolution ? { resolution: row.resolution } : {}),
    }
}
export async function publicPost(ctx: Read, row: Doc<"publishingPosts">): Promise<PublishingPost> {
    const attempt = row.attemptId ? await ctx.db.get(row.attemptId) : null
    if (!attempt || attempt.serverId !== row.serverId || attempt.postNo !== row.postNo)
        fail(503, "Tracked post unavailable")
    return {
        postNo: row.postNo,
        generation: row.generation,
        channelId: row.channelId,
        botId: row.botId,
        ...(row.messageId ? { messageId: row.messageId } : {}),
        outcome: row.outcome,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        ...(row.confirmedContent ? { confirmedContent: row.confirmedContent } : {}),
        ...(row.confirmedCanonicalContent ? { confirmedCanonicalContent: row.confirmedCanonicalContent } : {}),
        ...(row.confirmedDraftRevision !== undefined ? { confirmedDraftRevision: row.confirmedDraftRevision } : {}),
        ...(row.consumer ? { consumer: row.consumer } : {}),
        attempt: publicAttempt(attempt),
    }
}
/** A forum post name: 1 to 100 code units after trimming, as Fluxer requires */
export const forumPostTitle = (value: string) =>
    cutText(value.replace(/[\u000C\u202E]/g, "").trim(), 100).trim() || "Post"
export async function reservePublishing(
    ctx: MutationCtx,
    input: {
        serverId: string
        actorId: string
        botId: string
        channelId: string
        sourceId: string
        source: PublishingSource
        provenance: PublishingProvenance
        content: PublishingAttempt["content"]
        consumer?: PublishingConsumer
        draft?: { kind: PublishingDraft["kind"]; name: string; revision: number }
        existing?: Doc<"publishingPosts">
        expiresAt?: number
        forumPostName?: string
    },
) {
    const now = Date.now(),
        current = await state(ctx, input.serverId),
        existing = input.existing
    if (existing && existing.serverId !== input.serverId) fail(409, "Publishing server changed")
    if (existing) {
        const prior = existing.attemptId ? await ctx.db.get(existing.attemptId) : null
        const retryUnclaimedCard =
            ((input.consumer?.type === "event" && input.consumer.purpose === "card") ||
                input.consumer?.type === "suggestion-card") &&
            !existing.messageId &&
            prior?.outcome === "failed" &&
            prior.noDispatch === true
        if (
            prior?.unresolved !== false ||
            (!retryUnclaimedCard && (!existing.messageId || !existing.confirmedCanonicalContent))
        )
            fail(409, "Tracked post cannot be edited")
        if (existing.channelId !== input.channelId || existing.botId !== input.botId)
            fail(409, "Publishing destination changed")
        if (existing.consumer?.type === "suggestion-card") {
            if (
                input.consumer?.type !== "suggestion-card" ||
                existing.consumer.suggestionNo !== input.consumer.suggestionNo ||
                existing.consumer.cardGeneration !== input.consumer.cardGeneration
            )
                fail(409, "Publishing suggestion consumer changed")
        } else if (existing.consumer?.type === "feed" && isGameStore(existing.consumer.provider)) {
            if (
                input.consumer?.type !== "feed" ||
                input.consumer.provider !== existing.consumer.provider ||
                input.consumer.accountId !== existing.consumer.accountId ||
                input.consumer.itemId !== existing.consumer.itemId
            )
                fail(409, "Game offer changed")
        } else if (existing.consumer?.type === "board") {
            if (
                input.consumer?.type !== "board" ||
                existing.consumer.boardId !== input.consumer.boardId ||
                existing.consumer.messageId !== input.consumer.messageId
            )
                fail(409, "Publishing board consumer changed")
        } else if (
            existing.consumer &&
            (existing.consumer.type !== "event" ||
                input.consumer?.type !== "event" ||
                existing.consumer.eventNo !== input.consumer.eventNo ||
                existing.consumer.purpose !== input.consumer.purpose)
        )
            fail(409, "Publishing consumer changed")
    }
    const postNo = existing?.postNo ?? current.nextPostNo,
        generation = integer((existing?.generation ?? 0) + 1, 1, Number.MAX_SAFE_INTEGER)
    const content = publishingContent(input.content, true),
        canonicalContent = canonicalPublishingContent(content),
        dispatchExpiresAt = input.expiresAt ?? now + DISPATCH_WINDOW
    if (dispatchExpiresAt <= now || dispatchExpiresAt > now + DISPATCH_WINDOW)
        fail(409, "Publishing dispatch window closed")
    if (!existing) await ctx.db.patch(current._id, { nextPostNo: integer(postNo + 1, 1, Number.MAX_SAFE_INTEGER) })
    const attemptId = await ctx.db.insert("publishingAttempts", {
        serverId: input.serverId,
        postNo,
        generation,
        sourceId: input.sourceId,
        actorId: input.actorId,
        botId: input.botId,
        channelId: input.channelId,
        action: existing?.messageId ? "edit" : "send",
        ...(existing?.messageId ? { messageId: existing.messageId } : {}),
        ...(input.draft
            ? { draftKind: input.draft.kind, draftName: input.draft.name, draftRevision: input.draft.revision }
            : {}),
        source: input.source,
        provenance: input.provenance,
        ...(input.consumer ? { consumer: input.consumer } : {}),
        content,
        canonicalContent,
        ...(existing?.confirmedCanonicalContent ? { expectedContent: existing.confirmedCanonicalContent } : {}),
        ...(input.forumPostName !== undefined && !existing?.messageId
            ? { forumPostName: forumPostTitle(input.forumPostName) }
            : {}),
        dispatchExpiresAt,
        nativeDeadlineMs: NATIVE_DEADLINE,
        outcome: "pending",
        unresolved: true,
        createdAt: now,
    })
    const fields = {
        generation,
        outcome: "pending" as const,
        attemptId,
        updatedAt: now,
        ...(input.consumer ? { consumer: input.consumer } : {}),
    }
    const id = existing
        ? existing._id
        : await ctx.db.insert("publishingPosts", {
              serverId: input.serverId,
              postNo,
              channelId: input.channelId,
              botId: input.botId,
              createdAt: now,
              ...fields,
          })
    if (existing) await ctx.db.patch(id, fields)
    const { outcome, createdAt, finishedAt, noDispatch, dispatchedAt, observation, resolution, ...grant } =
        publicAttempt((await ctx.db.get(attemptId))!)
    return { post: await publicPost(ctx, (await ctx.db.get(id))!), grant: grant as PublishingGrant }
}
export async function forgetConsumerPost(ctx: MutationCtx, row: Doc<"publishingPosts">) {
    if (
        await ctx.db
            .query("publishingAttempts")
            .withIndex("by_server_post_unresolved", (q) =>
                q.eq("serverId", row.serverId).eq("postNo", row.postNo).eq("unresolved", true),
            )
            .first()
    )
        fail(409, "Unresolved event publication preserved")
    await ctx.db.delete(row._id)
}
/** Deletes the post and attempt of a send that never reached Fluxer, once its feature queued it again */
export async function dropUndispatchedPost(ctx: MutationCtx, attempt: Doc<"publishingAttempts">) {
    const row = await ctx.db
        .query("publishingPosts")
        .withIndex("by_server_post", (q) => q.eq("serverId", attempt.serverId).eq("postNo", attempt.postNo))
        .unique()
    if (row?.attemptId === attempt._id) await ctx.db.delete(row._id)
    await ctx.db.delete(attempt._id)
}
export async function retireSuggestionPost(
    ctx: MutationCtx,
    row: Doc<"publishingPosts">,
    limit: number,
): Promise<{ complete: boolean; removed: number }> {
    if (row.consumer?.type !== "suggestion-card") fail(409, "Suggestion post required")
    if (
        await ctx.db
            .query("publishingAttempts")
            .withIndex("by_server_post_unresolved", (q) =>
                q.eq("serverId", row.serverId).eq("postNo", row.postNo).eq("unresolved", true),
            )
            .first()
    )
        fail(409, "Unresolved suggestion publication preserved")
    const attempts = await ctx.db
        .query("publishingAttempts")
        .withIndex("by_server_post", (q) => q.eq("serverId", row.serverId).eq("postNo", row.postNo))
        .take(limit + 1)
    let removed = 0
    for (const attempt of attempts.filter((a) => a._id !== row.attemptId).slice(0, Math.max(0, limit - 2))) {
        if (
            attempt.outcome === "pending" ||
            attempt.unresolved ||
            attempt.consumer?.type !== "suggestion-card" ||
            attempt.consumer.suggestionNo !== row.consumer.suggestionNo
        )
            fail(409, "Suggestion publication evidence preserved")
        await ctx.db.delete(attempt._id)
        removed++
    }
    const remaining = await ctx.db
        .query("publishingAttempts")
        .withIndex("by_server_post", (q) => q.eq("serverId", row.serverId).eq("postNo", row.postNo))
        .take(2)
    if (remaining.some((a) => a._id !== row.attemptId) || limit - removed < remaining.length + 1)
        return { complete: false, removed }
    for (const attempt of remaining) {
        await ctx.db.delete(attempt._id)
        removed++
    }
    await ctx.db.delete(row._id)
    return { complete: true, removed: removed + 1 }
}
async function syncPublishing(
    ctx: MutationCtx,
    attempt: Doc<"publishingAttempts">,
    outcome: "sent" | "failed" | "uncertain",
) {
    if (attempt.consumer?.type === "event") await syncEventPublishing(ctx, attempt, outcome)
    else if (attempt.consumer?.type === "schedule") await syncSchedulePublishing(ctx, attempt, outcome)
    else if (attempt.consumer?.type === "milestone") await syncMilestonePublishing(ctx, attempt, outcome)
    else if (attempt.consumer?.type === "suggestion-card") await syncSuggestionPublishing(ctx, attempt, outcome)
    else if (attempt.consumer?.type === "youtube") await syncYoutubePublishing(ctx, attempt, outcome)
    else if (attempt.consumer?.type === "twitch") await syncTwitchPublishing(ctx, attempt, outcome)
    else if (attempt.consumer?.type === "feed") await syncFeedPublishing(ctx, attempt, outcome)
    else if (attempt.consumer?.type === "giveaway") await syncGiveawayPublishing(ctx, attempt, outcome)
    else if (attempt.consumer?.type === "board") await syncBoardPublishing(ctx, attempt, outcome)
    if (outcome === "sent") await syncPanelPost(ctx, attempt)
}
// A confirmed edit of a reaction panel's posted message becomes the panel's posted text
async function syncPanelPost(ctx: MutationCtx, attempt: Doc<"publishingAttempts">) {
    if (attempt.action !== "edit") return
    const panel = await livePanelPost(ctx, attempt.serverId, attempt.postNo, attempt.messageId)
    if (panel?.published)
        await ctx.db.patch(panel._id, {
            published: { ...panel.published, content: attempt.canonicalContent, postGeneration: attempt.generation },
        })
}
export async function releaseConsumerPublication(
    ctx: MutationCtx,
    delivery: Doc<"milestoneDeliveries"> | Doc<"scheduleDeliveries">,
    type: "milestone" | "schedule",
) {
    if (!delivery.attemptId) return
    const attempt = await ctx.db.get(delivery.attemptId)
    if (
        !attempt ||
        attempt.consumer?.type !== type ||
        attempt.consumer.deliveryId !== delivery._id ||
        attempt.outcome === "pending" ||
        attempt.unresolved
    )
        fail(409, `Unresolved ${type} publication preserved`)
    const row = await ctx.db
        .query("publishingPosts")
        .withIndex("by_server_post", (q) => q.eq("serverId", delivery.serverId).eq("postNo", attempt.postNo))
        .unique()
    if (
        !row ||
        row.attemptId !== attempt._id ||
        row.consumer?.type !== type ||
        row.consumer.deliveryId !== delivery._id
    )
        fail(503, `${type[0]!.toUpperCase()}${type.slice(1)} publication unavailable`)
    await protectedPanelPost(ctx, delivery.serverId, row.postNo)
    if (
        await ctx.db
            .query("publishingAttempts")
            .withIndex("by_server_post_unresolved", (q) =>
                q.eq("serverId", row.serverId).eq("postNo", row.postNo).eq("unresolved", true),
            )
            .first()
    )
        fail(409, `Unresolved ${type} publication preserved`)
    await ctx.db.delete(row._id)
    await ctx.db.delete(attempt._id)
}
/** How many names a composed draft tries before it is refused */
const COMPOSE_TRIES = 20
/** Saves a composed text as a draft. A draft that already has the name and the same text is used again, and any other one is left as it is */
async function composeDraft(
    ctx: MutationCtx,
    serverId: string,
    value: string,
    content: PublishingContent,
    now: number,
) {
    const canonical = canonicalPublishingContent(publishingContent(content, true)),
        base = publishingName(value)
    for (let at = 1; at <= COMPOSE_TRIES; at++) {
        const suffix = at === 1 ? "" : `-${at}`,
            name = `${base.slice(0, 32 - suffix.length)}${suffix}`
        const taken = await ctx.db
            .query("publishingDrafts")
            .withIndex("by_server_kind_name", (q) => q.eq("serverId", serverId).eq("kind", "draft").eq("name", name))
            .unique()
        if (taken && equalPublishingContent(taken.canonicalContent, canonical)) return taken
        if (taken) continue
        await applyPublishingConfiguration(ctx, serverId, { type: "draft-create", kind: "draft", name, content }, now)
        await bumpConfigurationRevision(ctx, serverId, "publishing")
        return draft(ctx, serverId, "draft", name)
    }
    fail(409, `Too many drafts are named like ${base}. Delete one with !publish delete, then try again`, "REFUSED")
}
/** Saves the new text of a posted message in the draft that message came from. A draft that was changed since is left as it is */
async function composeEdit(
    ctx: MutationCtx,
    existing: Doc<"publishingPosts">,
    name: string,
    content: PublishingContent,
    now: number,
) {
    const { serverId } = existing,
        sent = existing.attemptId ? await ctx.db.get(existing.attemptId) : null
    const row =
        sent?.draftKind === "draft" && sent.draftName !== undefined
            ? await ctx.db
                  .query("publishingDrafts")
                  .withIndex("by_server_kind_name", (q) =>
                      q.eq("serverId", serverId).eq("kind", "draft").eq("name", sent.draftName!),
                  )
                  .unique()
            : null
    if (!row || row.revision !== sent!.draftRevision) return composeDraft(ctx, serverId, name, content, now)
    await applyPublishingConfiguration(
        ctx,
        serverId,
        { type: "draft-set", kind: "draft", name: row.name, expectedRevision: row.revision, content },
        now,
    )
    await bumpConfigurationRevision(ctx, serverId, "publishing")
    return draft(ctx, serverId, "draft", row.name)
}
const configuration = (op: PublishingManageOperation): op is PublishingConfigurationOperation =>
    op.type === "settings" || op.type.startsWith("draft-")
export const manage = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<PublishingManageResult> => {
        const input = decode(PublishingManageRequest, request),
            now = Date.now(),
            identity = source(input, now),
            op = input.operation
        const who = await requireAdministrator(
            ctx,
            identity.serverId,
            input.actor,
            op.type === "settings" && op.patch.enabled === false,
        )
        if (!(await reserveSource(ctx, identity.serverId, identity.messageId, now))) return { duplicate: true }
        if (configuration(op)) {
            return changeConfiguration(
                ctx,
                identity.serverId,
                "publishing",
                {
                    kind: "chat",
                    createdAt: identity.createdAt,
                    actor: { userId: who.userId, source: "command" },
                    operation: op,
                },
                () => applyPublishingConfiguration(ctx, identity.serverId, op, now),
            )
        }
        if (op.type === "forget") {
            const row = await post(ctx, identity.serverId, op.postNo, op.expectedGeneration)
            if (row.consumer) fail(409, "Tracked post retained by publishing consumer")
            await protectedPanelPost(ctx, identity.serverId, row.postNo)
            await protectedShowcasePost(ctx, identity.serverId, row.postNo)
            if (
                await ctx.db
                    .query("publishingAttempts")
                    .withIndex("by_server_post_unresolved", (q) =>
                        q.eq("serverId", identity.serverId).eq("postNo", row.postNo).eq("unresolved", true),
                    )
                    .first()
            )
                fail(409, "Unresolved tracked post preserved")
            await ctx.db.delete(row._id)
            return { duplicate: false, type: "forgotten", postNo: row.postNo }
        }
        if (op.type === "resolve") {
            const row = await post(ctx, identity.serverId, op.postNo, op.expectedGeneration)
            await protectedPanelPost(ctx, identity.serverId, row.postNo)
            const attempt = row.attemptId ? await ctx.db.get(row.attemptId) : null
            if (!attempt || attempt.outcome !== "uncertain" || !attempt.unresolved)
                fail(409, "That post has no unknown outcome to resolve, because it is already known", "REFUSED")
            const messageId = op.outcome === "sent" ? op.messageId : undefined
            if (messageId && (attempt.messageId ?? row.messageId ?? messageId) !== messageId)
                fail(409, "Tracked message changed")
            // The bot read the message back, so it must be the bot's own message in the post's channel with the attempt's content
            if (
                op.outcome === "sent" &&
                (op.channelId !== attempt.channelId ||
                    op.botId !== attempt.botId ||
                    !equalPublishingContent(canonicalPublishingContent(op.content), attempt.canonicalContent))
            )
                fail(409, "Publishing observation mismatch")
            await settle(ctx, row, attempt, op.outcome, now, messageId)
            return { duplicate: false, type: "resolved", post: await publicPost(ctx, (await ctx.db.get(row._id))!) }
        }
        const target = op.type === "edit" ? op : op.type === "compose" ? op.edits : undefined,
            existing = target ? await post(ctx, identity.serverId, target.postNo, target.expectedGeneration) : null
        const selected =
            op.type !== "compose"
                ? await draft(ctx, identity.serverId, op.kind, op.name, op.expectedRevision)
                : existing
                  ? await composeEdit(ctx, existing, op.name, op.content, now)
                  : await composeDraft(ctx, identity.serverId, op.name, op.content, now)
        const content = publishingContent(selected.content, true)
        if (op.type === "preview") return { duplicate: false, type: "preview", draft: publicDraft(selected) }
        const { botId, channelId, botAuthorized, actorAuthorized } = op.context
        if (!botAuthorized || !actorAuthorized) fail(403, "Publishing channel permission required")
        if (existing) {
            if (!(await livePanelPost(ctx, identity.serverId, existing.postNo, existing.messageId)))
                await protectedPanelPost(ctx, identity.serverId, existing.postNo)
            await protectedShowcasePost(ctx, identity.serverId, existing.postNo)
        }
        if (existing?.consumer) fail(409, "Tracked post retained by publishing consumer")
        const previousAttempt = existing?.attemptId ? await ctx.db.get(existing.attemptId) : null
        if (
            existing &&
            (previousAttempt?.unresolved !== false || !existing.messageId || !existing.confirmedCanonicalContent)
        )
            fail(409, "Tracked post cannot be edited")
        if (
            (existing && (channelId !== existing.channelId || botId !== existing.botId)) ||
            (op.type !== "edit" && channelId !== op.channelId)
        )
            fail(409, "Publishing destination changed")
        const reserved = await reservePublishing(ctx, {
            serverId: identity.serverId,
            actorId: who.userId,
            botId,
            channelId,
            sourceId: identity.messageId,
            source: { type: "human", messageId: identity.messageId, createdAt: identity.createdAt },
            provenance: { type: "draft", kind: selected.kind, name: selected.name, revision: selected.revision },
            content,
            draft: { kind: selected.kind, name: selected.name, revision: selected.revision },
            ...(existing ? { existing } : {}),
        })
        return { duplicate: false, type: "post", ...reserved }
    },
})
export const query = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<PublishingQueryResult> => {
        const input = decode(PublishingQueryRequest, request),
            serverId = input.serverId,
            op = input.operation
        await requireAdministrator(
            ctx,
            serverId,
            input.actor,
            op.type === "settings" || op.type === "post-show" || op.type === "post-list",
        )
        if (op.type === "settings") {
            const row = await settings(ctx, serverId)
            return { type: "settings", settings: { enabled: row?.enabled ?? false } }
        }
        if (op.type === "draft-show")
            return { type: "draft", draft: publicDraft(await draft(ctx, serverId, op.kind, op.name)) }
        if (op.type === "draft-list") {
            // Name order with a name cursor, so every draft can be reached however many there are
            const kind = op.kind,
                after = op.afterName
            const rows = await ctx.db
                    .query("publishingDrafts")
                    .withIndex("by_server_kind_name", (q) =>
                        after === undefined
                            ? q.eq("serverId", serverId).eq("kind", kind)
                            : q.eq("serverId", serverId).eq("kind", kind).gt("name", after),
                    )
                    .take(11),
                chosen = rows.slice(0, 10)
            return {
                type: "drafts",
                kind,
                drafts: chosen.map(publicDraft),
                ...(rows.length > 10 ? { nextAfterName: chosen.at(-1)!.name } : {}),
            }
        }
        if (op.type === "post-show")
            return { type: "post", post: await publicPost(ctx, await post(ctx, serverId, op.postNo)) }
        const before = op.beforePostNo ?? Number.MAX_SAFE_INTEGER
        const rows = await ctx.db
                .query("publishingPosts")
                .withIndex("by_server_post", (q) => q.eq("serverId", serverId).lt("postNo", before))
                .order("desc")
                .take(11),
            chosen = rows.slice(0, 10)
        return {
            type: "posts",
            posts: await Promise.all(chosen.map((row) => publicPost(ctx, row))),
            ...(rows.length > 10 ? { nextBeforePostNo: chosen.at(-1)!.postNo } : {}),
        }
    },
})
async function bound(ctx: Read, serverId: string, postNo: number, attemptId: string, generation: number) {
    requireServer(serverId)
    const row = await post(ctx, serverId, postNo, generation)
    const id = ctx.db.normalizeId("publishingAttempts", attemptId),
        attempt = id ? await ctx.db.get(id) : null
    if (
        !attempt ||
        attempt.serverId !== serverId ||
        attempt.postNo !== row.postNo ||
        attempt.generation !== row.generation ||
        row.attemptId !== id
    )
        fail(409, "Publishing attempt changed")
    return { row, attempt }
}
// Every source but a human message names its own work, and only a human message's source ID must be a real message ID
const claimedSourceId = (attempt: Doc<"publishingAttempts">, sourceId: string | undefined) =>
    attempt.source && attempt.source.type !== "human" ? sourceId : requireId(sourceId)
export const dispatch = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<PublishingDispatchResult> => {
        const input = decode(PublishingDispatchRequest, request)
        const { attempt } = await bound(ctx, input.serverId, input.postNo, input.attemptId, input.generation),
            now = Date.now()
        if (attempt.sourceId !== claimedSourceId(attempt, input.sourceId)) fail(409, "Publishing source changed")
        const response = { dispatchExpiresAt: attempt.dispatchExpiresAt, nativeDeadlineMs: attempt.nativeDeadlineMs }
        if (attempt.dispatchedAt !== undefined) return { claimed: false, ...response }
        if (attempt.source?.type === "dashboard-message")
            await dashboardMessagePublishingFence(ctx, attempt, input.dashboardContext)
        else if (attempt.source?.type === "dashboard-configuration") {
            await dashboardConfigurationPublishingFence(ctx, attempt, input.dashboardContext)
            if (attempt.consumer?.type === "event") await eventPublishingFence(ctx, attempt, input.eventContext)
        } else if (attempt.source?.type === "dashboard-role")
            await dashboardPublishingFence(ctx, attempt, input.dashboardContext)
        else if (input.dashboardContext !== undefined) fail(400, "Unexpected dashboard context")
        if (attempt.source?.type === "showcase") await showcasePublishingFence(ctx, attempt)
        if ((attempt.consumer?.type === "youtube") !== (input.youtubeContext !== undefined))
            fail(400, "Unexpected YouTube context")
        if ((attempt.consumer?.type === "twitch") !== (input.twitchContext !== undefined))
            fail(400, "Unexpected Twitch context")
        if ((attempt.consumer?.type === "feed") !== (input.feedContext !== undefined))
            fail(400, "Unexpected feed context")
        if ((attempt.consumer?.type === "board") !== (input.boardContext !== undefined))
            fail(400, "Unexpected board context")
        if ((attempt.consumer?.type === "giveaway") !== (input.giveawayContext !== undefined))
            fail(400, "Unexpected giveaway context")
        if (attempt.consumer?.type === "youtube") {
            if (
                input.eventContext !== undefined ||
                input.scheduleContext !== undefined ||
                input.milestoneContext !== undefined ||
                input.suggestionContext !== undefined
            )
                fail(400, "Unexpected publishing context")
            if (attempt.outcome !== "pending" || !(await youtubePublishingFence(ctx, attempt, input.youtubeContext)))
                return { claimed: false, ...response }
        } else if (attempt.consumer?.type === "twitch") {
            if (
                input.eventContext !== undefined ||
                input.scheduleContext !== undefined ||
                input.milestoneContext !== undefined ||
                input.suggestionContext !== undefined
            )
                fail(400, "Unexpected publishing context")
            if (attempt.outcome !== "pending" || !(await twitchPublishingFence(ctx, attempt, input.twitchContext)))
                return { claimed: false, ...response }
        } else if (attempt.consumer?.type === "feed") {
            if (
                input.eventContext !== undefined ||
                input.scheduleContext !== undefined ||
                input.milestoneContext !== undefined ||
                input.suggestionContext !== undefined
            )
                fail(400, "Unexpected publishing context")
            if (attempt.outcome !== "pending" || !(await feedPublishingFence(ctx, attempt, input.feedContext)))
                return { claimed: false, ...response }
        } else if (attempt.consumer?.type === "board") {
            if (
                input.eventContext !== undefined ||
                input.scheduleContext !== undefined ||
                input.milestoneContext !== undefined ||
                input.suggestionContext !== undefined
            )
                fail(400, "Unexpected publishing context")
            if (attempt.outcome !== "pending" || !(await boardPublishingFence(ctx, attempt, input.boardContext)))
                return { claimed: false, ...response }
        } else if (attempt.consumer?.type === "giveaway") {
            if (
                input.eventContext !== undefined ||
                input.scheduleContext !== undefined ||
                input.milestoneContext !== undefined ||
                input.suggestionContext !== undefined
            )
                fail(400, "Unexpected publishing context")
            if (attempt.outcome !== "pending" || !(await giveawayPublishingFence(ctx, attempt, input.giveawayContext)))
                return { claimed: false, ...response }
        } else if (attempt.consumer?.type === "suggestion-card") {
            if (
                input.eventContext !== undefined ||
                input.scheduleContext !== undefined ||
                input.milestoneContext !== undefined
            )
                fail(400, "Unexpected publishing context")
            if (
                attempt.outcome !== "pending" ||
                !(await suggestionPublishingFence(ctx, attempt, input.suggestionContext))
            )
                return { claimed: false, ...response }
        } else if (attempt.consumer?.type === "milestone") {
            if (input.suggestionContext !== undefined) fail(400, "Unexpected suggestion context")
            if (input.eventContext !== undefined || input.scheduleContext !== undefined)
                fail(400, "Unexpected publishing context")
            if (
                attempt.outcome !== "pending" ||
                !(await milestonePublishingFence(ctx, attempt, input.milestoneContext))
            )
                return { claimed: false, ...response }
        } else if (attempt.consumer?.type === "schedule") {
            if (input.suggestionContext !== undefined) fail(400, "Unexpected suggestion context")
            if (input.milestoneContext !== undefined) fail(400, "Unexpected milestone context")
            if (input.eventContext !== undefined) fail(400, "Unexpected event context")
            if (attempt.outcome !== "pending" || !(await schedulePublishingFence(ctx, attempt, input.scheduleContext)))
                return { claimed: false, ...response }
        } else {
            if (input.suggestionContext !== undefined) fail(400, "Unexpected suggestion context")
            if (input.milestoneContext !== undefined) fail(400, "Unexpected milestone context")
            if (input.scheduleContext !== undefined) fail(400, "Unexpected schedule context")
            if (attempt.outcome !== "pending" || now >= attempt.dispatchExpiresAt)
                fail(409, "Publishing dispatch expired")
            if (attempt.consumer?.type === "event") await eventPublishingFence(ctx, attempt, input.eventContext)
            else if (input.eventContext !== undefined) fail(400, "Unexpected event context")
        }
        await ctx.db.patch(attempt._id, { dispatchedAt: now, claimToken: input.claimToken })
        await claimEventPublishing(ctx, attempt, now)
        await claimSchedulePublishing(ctx, attempt, now)
        await claimMilestonePublishing(ctx, attempt, now)
        return { claimed: true, ...response }
    },
})
export const outcome = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<PublishingOutcomeResult> => {
        const input = decode(PublishingOutcomeRequest, request),
            { serverId, messageId, threadId, claimToken } = input
        const id = ctx.db.normalizeId("publishingAttempts", input.attemptId),
            attempt = id ? await ctx.db.get(id) : null,
            now = Date.now()
        if (
            !attempt ||
            attempt.serverId !== serverId ||
            attempt.postNo !== input.postNo ||
            attempt.generation !== input.generation
        )
            fail(409, "Publishing attempt changed")
        const row = await ctx.db
            .query("publishingPosts")
            .withIndex("by_server_post", (q) => q.eq("serverId", serverId).eq("postNo", attempt.postNo))
            .unique()
        if (attempt.sourceId !== claimedSourceId(attempt, input.sourceId)) fail(409, "Publishing outcome changed")
        // A forum post send names the post it created along with its first message
        if (
            threadId &&
            (attempt.forumPostName === undefined ||
                attempt.action !== "send" ||
                !messageId ||
                (attempt.threadId && attempt.threadId !== threadId))
        )
            fail(400, "Invalid publishing outcome")
        if (
            attempt.dispatchedAt !== undefined
                ? claimToken !== attempt.claimToken
                : claimToken !== undefined || input.outcome !== "failed"
        )
            fail(409, "Publishing dispatch ownership changed")
        if (
            (input.outcome === "sent" && !messageId) ||
            (input.outcome === "failed" && messageId) ||
            (attempt.action === "edit" && messageId && messageId !== attempt.messageId)
        )
            fail(400, "Invalid publishing outcome")
        if (attempt.messageId && messageId && attempt.messageId !== messageId) fail(409, "Tracked message changed")
        const result = input.outcome
        const late = attempt.outcome === "uncertain" && attempt.unresolved && attempt.dispatchedAt !== undefined
        if (attempt.outcome !== "pending" && !late) {
            if (attempt.outcome !== result || (messageId && attempt.messageId !== messageId))
                fail(409, "Publishing outcome already recorded")
            return { recorded: false }
        }
        if (!row || row.attemptId !== attempt._id || row.generation !== attempt.generation)
            fail(409, "Publishing attempt changed")
        if (attempt.dispatchedAt === undefined && result !== "failed") fail(409, "Publishing dispatch not claimed")
        if (row.messageId && messageId && row.messageId !== messageId) fail(409, "Tracked message changed")
        if (late && result === "uncertain") {
            if (!messageId || attempt.messageId) return { recorded: false }
            await ctx.db.patch(attempt._id, { messageId, ...(threadId ? { threadId } : {}) })
            await ctx.db.patch(row._id, { messageId, ...(threadId ? { channelId: threadId } : {}), updatedAt: now })
            return { recorded: true }
        }
        await settle(ctx, row, attempt, result, now, messageId, threadId)
        return { recorded: true }
    },
})
// A created forum post moves the tracked post into the post's thread, where later edits and reads find the message
async function settle(
    ctx: MutationCtx,
    row: Doc<"publishingPosts">,
    attempt: Doc<"publishingAttempts">,
    result: "sent" | "failed" | "uncertain",
    now: number,
    messageId?: string,
    threadId?: string,
) {
    if (threadId) attempt = { ...attempt, threadId }
    await ctx.db.patch(attempt._id, {
        outcome: result,
        unresolved: result === "uncertain",
        finishedAt: now,
        ...(messageId ? { messageId } : {}),
        ...(threadId ? { threadId } : {}),
        ...(attempt.dispatchedAt === undefined ? { noDispatch: true as const } : {}),
        ...(result !== "uncertain" ? { expiresAt: now + RETENTION } : {}),
    })
    const confirmed = {
        confirmedContent: attempt.content,
        confirmedCanonicalContent: attempt.canonicalContent,
        confirmedDraftRevision: attempt.draftRevision,
    }
    await ctx.db.patch(row._id, {
        outcome: result,
        updatedAt: now,
        ...(messageId ? { messageId } : {}),
        ...(threadId ? { channelId: threadId } : {}),
        ...(result === "sent" ? confirmed : {}),
    })
    await syncPublishing(ctx, attempt, result)
}
export const reconcile = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<PublishingReconcileResult> => {
        const input = decode(PublishingReconcileRequest, request),
            now = Date.now(),
            identity = source(input, now)
        await requireAdministrator(ctx, identity.serverId, input.actor, true)
        const { row, attempt } = await bound(
            ctx,
            identity.serverId,
            input.postNo,
            input.attemptId,
            input.expectedGeneration,
        )
        if (row.consumer?.type === "suggestion-card")
            fail(409, "Suggestion publication recovery uses its owning consumer")
        if (!(await reserveSource(ctx, identity.serverId, identity.messageId, now)))
            return { recorded: false, post: await publicPost(ctx, row) }
        return reconcilePublishing(ctx, row, attempt, input.observation)
    },
})
/** A scheduled or celebration post or a reminder read back after an unknown outcome is listed as sent */
async function confirmDelivery(ctx: MutationCtx, attempt: Doc<"publishingAttempts">) {
    const consumer = attempt.consumer
    if (consumer?.type === "schedule") {
        const id = ctx.db.normalizeId("scheduleDeliveries", consumer.deliveryId),
            row = id ? await ctx.db.get(id) : null
        if (row?.state === "uncertain" && row.attemptId === attempt._id) await ctx.db.patch(row._id, { state: "sent" })
    } else if (consumer?.type === "milestone") {
        const id = ctx.db.normalizeId("milestoneDeliveries", consumer.deliveryId),
            row = id ? await ctx.db.get(id) : null
        if (row?.state === "uncertain" && row.attemptId === attempt._id) await ctx.db.patch(row._id, { state: "sent" })
    } else if (consumer?.type === "event" && consumer.deliveryId) {
        const id = ctx.db.normalizeId("eventDeliveries", consumer.deliveryId),
            row = id ? await ctx.db.get(id) : null
        if (row?.state === "uncertain" && row.attemptId === attempt._id) {
            await ctx.db.patch(row._id, { state: "sent" })
            await forgetReminderMentions(ctx, attempt._id)
        }
    }
}
export async function reconcilePublishing(
    ctx: MutationCtx,
    row: Doc<"publishingPosts">,
    attempt: Doc<"publishingAttempts">,
    rawObservation: unknown,
): Promise<PublishingReconcileResult> {
    const now = Date.now(),
        value = decode(PublishingObservation, rawObservation)
    const observedAt = integer(value.observedAt, attempt.createdAt, now + 60000)
    fresh(observedAt, now)
    if (
        !row.messageId ||
        row.messageId !== value.messageId ||
        row.channelId !== value.channelId ||
        row.botId !== value.botId
    )
        fail(409, "Publishing observation mismatch")
    if ((attempt.observation?.observedAt ?? -1) >= observedAt)
        return { recorded: false, post: await publicPost(ctx, row) }
    const observation: PublishingObservation = {
        observedAt,
        messageId: row.messageId,
        channelId: row.channelId,
        botId: row.botId,
        content: canonicalPublishingContent(value.content),
    }
    await ctx.db.patch(attempt._id, { observation })
    if (
        (attempt.outcome === "uncertain" ||
            (attempt.consumer?.type === "suggestion-card" &&
                attempt.outcome === "failed" &&
                attempt.dispatchedAt !== undefined)) &&
        dispatchClosed(attempt, now) &&
        dispatchClosed(attempt, observedAt)
    ) {
        const intended = equalPublishingContent(observation.content, attempt.canonicalContent)
        const previous =
            row.confirmedCanonicalContent && equalPublishingContent(observation.content, row.confirmedCanonicalContent)
        if (intended || previous) {
            const resolution = {
                attemptId: attempt._id,
                generation: attempt.generation,
                sourceId: attempt.sourceId,
                observedAt,
                matched: intended ? ("intended" as const) : ("previous" as const),
            }
            await ctx.db.patch(attempt._id, { unresolved: false, resolution, expiresAt: now + RETENTION })
            if (intended) {
                await ctx.db.patch(row._id, {
                    confirmedContent: attempt.content,
                    confirmedCanonicalContent: attempt.canonicalContent,
                    confirmedDraftRevision: attempt.draftRevision,
                    updatedAt: now,
                })
                await syncPanelPost(ctx, attempt)
                await confirmDelivery(ctx, attempt)
            }
            // A card read back after an unknown outcome lets its giveaway go on
            if (intended) await syncGiveawayPublishing(ctx, attempt, "sent")
            // A board post read back after an unknown outcome stands, or its edit is settled, so its record stays right and it is never posted twice
            await syncBoardPublishing(ctx, attempt, "sent")
        } else if (attempt.resolution)
            await ctx.db.patch(attempt._id, { unresolved: true, resolution: undefined, expiresAt: undefined })
    }
    return { recorded: true, post: await publicPost(ctx, (await ctx.db.get(row._id))!) }
}
export async function age(ctx: MutationCtx, attempt: Doc<"publishingAttempts">, now: number) {
    if (attempt.outcome !== "pending" || !dispatchClosed(attempt, now)) return false
    const outcome = attempt.dispatchedAt === undefined ? "failed" : "uncertain"
    await ctx.db.patch(attempt._id, {
        outcome,
        unresolved: outcome === "uncertain",
        ...(outcome === "failed" ? { noDispatch: true as const, finishedAt: now, expiresAt: now + RETENTION } : {}),
    })
    const row = await ctx.db
        .query("publishingPosts")
        .withIndex("by_server_post", (q) => q.eq("serverId", attempt.serverId).eq("postNo", attempt.postNo))
        .unique()
    if (row?.attemptId === attempt._id) await ctx.db.patch(row._id, { outcome, updatedAt: now })
    await syncPublishing(ctx, attempt, outcome)
    return outcome === "uncertain"
}
export const observe = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<PublishingObserveResult> => {
        const input = decode(PublishingObserveRequest, request),
            serverId = input.serverId
        const now = Date.now(),
            before = now - NATIVE_DEADLINE - DISPATCH_MARGIN
        const rows = await ctx.db
            .query("publishingAttempts")
            .withIndex("by_pending_deadline", (q) =>
                q.eq("serverId", serverId).eq("outcome", "pending").lte("dispatchExpiresAt", before),
            )
            .take(PUBLISHING_BATCH)
        let uncertainAttempts = 0
        for (const attempt of rows) if (await age(ctx, attempt, now)) uncertainAttempts++
        if (rows.length === PUBLISHING_BATCH)
            await ctx.scheduler.runAfter(0, internal.publishing.observe, { request: input })
        return { uncertainAttempts }
    },
})
export async function cleanupPublishing(ctx: MutationCtx, now: number) {
    let removed = 0
    let continuation = false
    const pending = await ctx.db
        .query("publishingAttempts")
        .withIndex("by_global_pending_deadline", (q) =>
            q.eq("outcome", "pending").lte("dispatchExpiresAt", now - NATIVE_DEADLINE - DISPATCH_MARGIN),
        )
        .take(PUBLISHING_BATCH)
    for (const attempt of pending) await age(ctx, attempt, now)
    continuation ||= pending.length === PUBLISHING_BATCH
    const receipts = await ctx.db
        .query("publishingReceipts")
        .withIndex("by_expiry", (q) => q.lte("expiresAt", now))
        .take(PUBLISHING_BATCH)
    for (const row of receipts) {
        await ctx.db.delete(row._id)
        removed++
    }
    continuation ||= receipts.length === PUBLISHING_BATCH
    const attempts = await ctx.db
        .query("publishingAttempts")
        .withIndex("by_expiry", (q) => q.gt("expiresAt", 0).lte("expiresAt", now))
        .take(PUBLISHING_BATCH)
    for (const attempt of attempts) {
        if (attempt.unresolved) continue
        const row = await ctx.db
            .query("publishingPosts")
            .withIndex("by_server_post", (q) => q.eq("serverId", attempt.serverId).eq("postNo", attempt.postNo))
            .unique()
        if (row?.attemptId === attempt._id) {
            await ctx.db.patch(attempt._id, { expiresAt: now + PUBLISHING_DAY })
            continue
        }
        await ctx.db.delete(attempt._id)
        removed++
    }
    continuation ||= attempts.length === PUBLISHING_BATCH
    return { removed, more: continuation }
}

// Chat and dashboard share these rules. Chat passes its decoded operation, the dashboard the one its job stored
export async function applyPublishingConfiguration(
    ctx: MutationCtx,
    serverId: string,
    value: unknown,
    now: number,
    identity?: {
        actorId: string
        createdAt: number
        source: { kind: "job"; jobId: Doc<"dashboardConfigurationJobs">["_id"] }
    },
    context?: { botId: string; channelId: string; botAuthorized: boolean; actorAuthorized: boolean },
): Promise<PublishingManageResult> {
    const raw = (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, unknown>
    if (raw.type === "forget") {
        const op = decode(PublishingManageOperation, raw)
        if (op.type !== "forget") fail(400, "Invalid publishing operation")
        const row = await post(ctx, serverId, op.postNo, op.expectedGeneration)
        if (row.consumer) fail(409, "Tracked post retained by publishing consumer")
        await protectedPanelPost(ctx, serverId, row.postNo)
        await protectedShowcasePost(ctx, serverId, row.postNo)
        if (
            await ctx.db
                .query("publishingAttempts")
                .withIndex("by_server_post_unresolved", (q) =>
                    q.eq("serverId", serverId).eq("postNo", row.postNo).eq("unresolved", true),
                )
                .first()
        )
            fail(409, "Unresolved tracked post preserved")
        await ctx.db.delete(row._id)
        return { duplicate: false, type: "forgotten", postNo: row.postNo }
    }
    if (raw.type === "resolve") {
        const op = decode(PublishingManageOperation, raw)
        if (op.type !== "resolve") fail(400, "Invalid publishing operation")
        const row = await post(ctx, serverId, op.postNo, op.expectedGeneration)
        await protectedPanelPost(ctx, serverId, row.postNo)
        const attempt = row.attemptId ? await ctx.db.get(row.attemptId) : null
        if (!attempt || attempt.outcome !== "uncertain" || !attempt.unresolved)
            fail(409, "That post has no unknown outcome to resolve, because it is already known", "REFUSED")
        const messageId = op.outcome === "sent" ? op.messageId : undefined
        if (messageId && (attempt.messageId ?? row.messageId ?? messageId) !== messageId)
            fail(409, "Tracked message changed")
        if (
            op.outcome === "sent" &&
            (op.channelId !== attempt.channelId ||
                op.botId !== attempt.botId ||
                !equalPublishingContent(canonicalPublishingContent(op.content), attempt.canonicalContent))
        )
            fail(409, "Publishing observation mismatch")
        await settle(ctx, row, attempt, op.outcome, now, messageId)
        return { duplicate: false, type: "resolved", post: await publicPost(ctx, (await ctx.db.get(row._id))!) }
    }
    if (raw.type === "edit") {
        if (!identity || !context) fail(403, "Publishing channel permission required")
        const op = decode(PublishingManageOperation, {
            ...raw,
            context: {
                botId: context.botId,
                channelId: context.channelId,
                botAuthorized: context.botAuthorized,
                actorAuthorized: context.actorAuthorized,
            },
        })
        if (op.type !== "edit") fail(400, "Invalid publishing operation")
        const selected = await draft(ctx, serverId, op.kind, op.name, op.expectedRevision)
        const content = publishingContent(selected.content, true)
        if (!context.botAuthorized || !context.actorAuthorized) fail(403, "Publishing channel permission required")
        const existing = await post(ctx, serverId, op.postNo, op.expectedGeneration)
        if (!(await livePanelPost(ctx, serverId, existing.postNo, existing.messageId)))
            await protectedPanelPost(ctx, serverId, existing.postNo)
        await protectedShowcasePost(ctx, serverId, existing.postNo)
        if (existing.consumer) fail(409, "Tracked post retained by publishing consumer")
        const previousAttempt = existing.attemptId ? await ctx.db.get(existing.attemptId) : null
        if (previousAttempt?.unresolved !== false || !existing.messageId || !existing.confirmedCanonicalContent)
            fail(409, "Tracked post cannot be edited")
        if (context.channelId !== existing.channelId || context.botId !== existing.botId)
            fail(409, "Publishing destination changed")
        const reserved = await reservePublishing(ctx, {
            serverId,
            actorId: identity.actorId,
            botId: context.botId,
            channelId: context.channelId,
            sourceId: identity.source.jobId,
            source: {
                type: "dashboard-configuration",
                jobId: identity.source.jobId,
                family: "publishing",
                createdAt: identity.createdAt,
            },
            provenance: { type: "draft", kind: selected.kind, name: selected.name, revision: selected.revision },
            content,
            draft: { kind: selected.kind, name: selected.name, revision: selected.revision },
            existing,
        })
        return { duplicate: false, type: "post", ...reserved }
    }
    const op = decode(PublishingConfigurationOperation, value),
        current = await state(ctx, serverId)
    if (op.type === "settings") {
        const enabled = op.patch.enabled
        await ctx.db.patch(current._id, {
            ...(enabled !== undefined ? { enabled } : {}),
            ...(enabled === true && !current.enabled ? { activatedAt: now } : {}),
        })
        const next = (await ctx.db.get(current._id))!
        return { duplicate: false, type: "settings", settings: { enabled: next.enabled } }
    }
    if (op.type === "draft-create" || op.type === "draft-clone") {
        const from =
            op.type === "draft-clone" ? await draft(ctx, serverId, op.kind, op.name, op.expectedRevision) : null
        const kind = op.type === "draft-clone" ? op.toKind : op.kind,
            name = publishingName(op.type === "draft-clone" ? op.toName : op.name)
        if (
            await ctx.db
                .query("publishingDrafts")
                .withIndex("by_server_kind_name", (q) => q.eq("serverId", serverId).eq("kind", kind).eq("name", name))
                .unique()
        )
            fail(409, "A draft or template with that name already exists. Choose another name", "REFUSED")
        const content = from?.content ?? ((op.type === "draft-create" && op.content) || { content: "" }),
            canonicalContent = canonicalPublishingContent(content)
        const id = await ctx.db.insert("publishingDrafts", {
            serverId,
            kind,
            name,
            revision: 1,
            content,
            canonicalContent,
            createdAt: now,
            updatedAt: now,
        })
        return { duplicate: false, type: "draft", draft: publicDraft((await ctx.db.get(id))!) }
    }
    const selected = await draft(ctx, serverId, op.kind, op.name, op.expectedRevision)
    if (op.type === "draft-delete") {
        await ctx.db.delete(selected._id)
        return { duplicate: false, type: "deleted", kind: selected.kind, name: selected.name }
    }
    const content = op.type === "draft-set" ? op.content : editPublishingContent(selected.content, op.edit)
    await ctx.db.patch(selected._id, {
        revision: integer(selected.revision + 1, 1, Number.MAX_SAFE_INTEGER),
        content,
        canonicalContent: canonicalPublishingContent(content),
        updatedAt: now,
    })
    return { duplicate: false, type: "draft", draft: publicDraft((await ctx.db.get(selected._id))!) }
}
