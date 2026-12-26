import {
    SUGGESTIONS_POST_AGE_MS,
    SuggestionsManageRequest,
    SuggestionsMemberRequest,
    SuggestionsQueryRequest,
    SuggestionsManageOperation,
    SuggestionsReactionRequest,
    type SuggestionsManageResult,
    type SuggestionsMemberResult,
    type SuggestionsQueryResult,
    type SuggestionsReactionResult,
} from "@neonflux/contracts/suggestions"
import { changeConfiguration } from "./configurationChange.ts"
import { internalMutation, type MutationCtx } from "./_generated/server.js"
import type { Doc } from "./_generated/dataModel.js"
import { internal } from "./_generated/api.js"
import { v } from "convex/values"
import { serviceMutation, serviceQuery } from "./serviceGuard.ts"
import { administrator } from "./moderationDomain.ts"
import { epochOrder } from "./eventsDomain.ts"
import { automationGate } from "./schedulesStore.ts"
import { publicPost, reconcilePublishing } from "./publishing.ts"
import { advanceSuggestion, suggestionDigest, terminalSuggestion, SUGGESTIONS_DAY } from "./suggestionsDomain.ts"
import {
    applySuggestionVote,
    dirtySuggestion,
    expiredSuggestion,
    orderedSuggestionSource,
    patchSuggestionCard,
    publicSuggestion,
    publicSuggestionSettings,
    publicSuggestionVote,
    reactionCard,
    suggestionCount,
    suggestionDestination,
    suggestionManager,
    suggestionParticipant,
    suggestionReceipt,
    suggestionRow,
    suggestionSettings,
    suggestionState,
    suggestionViewer,
    suggestionVote,
} from "./suggestionsStore.ts"
import { forgetSuggestion } from "./suggestionsCleanup.ts"
import { ringWork } from "./workSignal.ts"
import { decode, fail, integer, source, type ConfigurationIdentity } from "./validation.ts"
import { composerContext } from "./publishingContext.ts"

/** Deletes the first batch of a suggestion's records now and the rest in the background, so one command is enough */
async function forgetInSteps(ctx: MutationCtx, row: Doc<"suggestions">) {
    const result = await forgetSuggestion(ctx, row)
    if (!result.complete)
        await ctx.scheduler.runAfter(0, internal.suggestions.finishForgetting, {
            serverId: row.serverId,
            suggestionNo: row.suggestionNo,
        })
    return result
}
export const finishForgetting = internalMutation({
    args: { serverId: v.string(), suggestionNo: v.number() },
    handler: async (ctx, { serverId, suggestionNo }) => {
        const row = await ctx.db
            .query("suggestions")
            .withIndex("by_number", (q) => q.eq("serverId", serverId).eq("suggestionNo", suggestionNo))
            .unique()
        if (row?.forgetting) await forgetInSteps(ctx, row)
    },
})

export const manage = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<SuggestionsManageResult> => {
        const input = decode(SuggestionsManageRequest, request)
        const identity = source(input, Date.now()),
            context = composerContext(input.context),
            op = input.operation
        const critical =
            ["status", "reconcile", "replace", "forget"].includes(String(op.type)) ||
            (op.type === "settings" && op.enabled === false)
        await suggestionManager(ctx, identity.serverId, context, critical)
        if (
            await ctx.db
                .query("suggestions")
                .withIndex("by_source", (q) => q.eq("serverId", identity.serverId).eq("sourceId", identity.messageId))
                .first()
        )
            fail(409, "Suggestion source binding changed")
        if (!(await suggestionReceipt(ctx, identity, context.actor.userId, "staff", op))) return { duplicate: true }
        if (op.type === "settings" || op.type === "configure") {
            return changeConfiguration(
                ctx,
                identity.serverId,
                "suggestions",
                {
                    kind: "chat",
                    createdAt: identity.createdAt,
                    actor: { userId: context.actor.userId, source: "command" },
                    operation: op,
                },
                () =>
                    applySuggestionsConfiguration(
                        ctx,
                        {
                            serverId: identity.serverId,
                            actorId: context.actor.userId,
                            createdAt: identity.createdAt,
                            source: { kind: "chat", messageId: identity.messageId },
                        },
                        context,
                        op,
                    ),
            )
        }
        const row = await suggestionRow(
            ctx,
            identity.serverId,
            op.suggestionNo,
            op.expectedRevision,
            ["forget", "reconcile", "replace"].includes(String(op.type)),
        )
        await suggestionViewer(context, row.channelId)
        if (identity.createdAt < row.createdAt || !orderedSuggestionSource(identity, row))
            fail(409, "Suggestion management source is stale")
        if (op.type === "forget") {
            const result = await forgetInSteps(ctx, row)
            return {
                duplicate: false,
                type: "forgotten",
                suggestionNo: row.suggestionNo,
                revision: row.revision,
                ...result,
            }
        }
        if (op.type !== "reconcile" && (row.forgetting || expiredSuggestion(row)))
            fail(409, "Suggestion history closed")
        if (op.type === "status") {
            const next = op.state,
                reason = op.reason
            if (row.state === "withdrawn") fail(409, "A withdrawn suggestion stays withdrawn", "REFUSED")
            const retainUntil = terminalSuggestion(next) ? Date.now() + 180 * SUGGESTIONS_DAY : undefined
            await ctx.db.patch(row._id, {
                state: next,
                reason,
                statusBy: context.actor.userId,
                statusAt: Date.now(),
                revision: advanceSuggestion(row.revision),
                historyExpiresAt: retainUntil,
                cleanupAt: retainUntil,
            })
            await dirtySuggestion(ctx, row)
        } else if (op.type === "reconcile" || op.type === "replace") {
            if (op.cardGeneration !== row.cardGeneration || op.postNo !== row.postNo || op.attemptId !== row.attemptId)
                fail(409, "Suggestion card changed")
            const post = await ctx.db
                    .query("publishingPosts")
                    .withIndex("by_server_post", (q) => q.eq("serverId", row.serverId).eq("postNo", row.postNo!))
                    .unique(),
                attempt = row.attemptId ? await ctx.db.get(row.attemptId) : null
            if (
                !post ||
                !attempt ||
                post.attemptId !== row.attemptId ||
                post.generation !== op.expectedGeneration ||
                attempt.generation !== post.generation ||
                attempt.serverId !== row.serverId ||
                attempt.postNo !== row.postNo ||
                attempt.consumer?.type !== "suggestion-card" ||
                attempt.consumer.suggestionNo !== row.suggestionNo ||
                attempt.consumer.cardGeneration !== row.cardGeneration
            )
                fail(409, "Suggestion publication binding changed")
            if (op.type === "reconcile") {
                const result = await reconcilePublishing(ctx, post, attempt, op.observation),
                    current = (await ctx.db.get(attempt._id))!
                if (current.resolution && !current.unresolved) {
                    const intended = current.resolution.matched === "intended",
                        confirmed = intended ? attempt.consumer.desiredRevision : row.publishedRevision
                    const synced = intended && confirmed === row.desiredRevision
                    await patchSuggestionCard(ctx, row, {
                        publishedRevision: confirmed,
                        dirty: !synced,
                        cardState: synced ? "current" : "queued",
                        nextCheckAt: Math.max(Date.now(), row.dueAt),
                    })
                } else if (current.unresolved)
                    await patchSuggestionCard(ctx, row, {
                        dirty: true,
                        cardState: "blocked",
                        nextCheckAt: Date.now() + 60000,
                    })
                // A forum post that a late outcome named keeps later card edits in that post
                await ctx.db.patch(row._id, {
                    acceptedCreatedAt: identity.createdAt,
                    acceptedMessageId: identity.messageId,
                    ...(post.channelId !== row.channelId ? { threadId: post.channelId } : {}),
                })
                return {
                    duplicate: false,
                    type: "reconciled",
                    recorded: result.recorded,
                    suggestion: publicSuggestion((await ctx.db.get(row._id))!),
                    post: result.post,
                }
            }
            const observation = op.observation
            if (
                op.confirm !== true ||
                observation.status !== "absent" ||
                !post.messageId ||
                observation.messageId !== post.messageId ||
                observation.channelId !== post.channelId ||
                observation.botId !== post.botId
            )
                fail(409, "Exact known card absence required")
            const observedAt = integer(
                observation.observedAt,
                Math.max(attempt.createdAt, Date.now() - 60000),
                Date.now() + 1000,
            )
            // An attempt that failed before it was dispatched can no longer reach Fluxer, so nothing is left to wait for
            const settledAt =
                attempt.outcome === "failed" && attempt.dispatchedAt === undefined
                    ? 0
                    : attempt.dispatchExpiresAt + attempt.nativeDeadlineMs + 5000
            if (
                attempt.outcome === "pending" ||
                Date.now() < settledAt ||
                observedAt < settledAt ||
                (await ctx.db
                    .query("publishingAttempts")
                    .withIndex("by_suggestion_unresolved", (q) =>
                        q
                            .eq("serverId", row.serverId)
                            .eq("consumer.suggestionNo", row.suggestionNo)
                            .eq("unresolved", true),
                    )
                    .first())
            )
                fail(
                    409,
                    "The card's last post is not settled yet. Wait a few minutes, or check it with reconcile, then try again",
                    "REFUSED",
                )
            // A replacement in a forum creates a new post
            await ctx.db.patch(row._id, {
                revision: advanceSuggestion(row.revision),
                cardGeneration: advanceSuggestion(row.cardGeneration),
                threadId: undefined,
            })
            await patchSuggestionCard(ctx, row, {
                dirty: true,
                cardState: "queued",
                postNo: undefined,
                attemptId: undefined,
                publishedRevision: 0,
                dueAt: Date.now() + 5000,
                nextCheckAt: Date.now() + 5000,
            })
        } else fail(400, "Invalid suggestion management operation")
        await ctx.db.patch(row._id, { acceptedCreatedAt: identity.createdAt, acceptedMessageId: identity.messageId })
        return { duplicate: false, type: "suggestion", suggestion: publicSuggestion((await ctx.db.get(row._id))!) }
    },
})

export const member = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<SuggestionsMemberResult> => {
        const input = decode(SuggestionsMemberRequest, request),
            identity = { serverId: input.serverId, messageId: input.messageId, createdAt: input.createdAt },
            context = composerContext(input.context),
            op = input.operation
        const state = await suggestionState(ctx, identity.serverId)
        if (op.type !== "withdraw") {
            await automationGate(ctx, identity.serverId)
            if (!state.enabled)
                fail(403, "Suggestions are off. The server owner or an Administrator can turn them on", "REFUSED")
        }
        if (op.type === "submit") {
            const old = await ctx.db
                .query("suggestions")
                .withIndex("by_source", (q) => q.eq("serverId", identity.serverId).eq("sourceId", identity.messageId))
                .unique()
            const channelId = old?.channelId ?? state.channelId
            if (!channelId) fail(409, "Suggestion destination unavailable")
            if (op.threadId !== undefined && (op.threadId === channelId || op.threadId !== identity.messageId))
                fail(400, "Invalid suggestion thread")
            const member = await suggestionParticipant(ctx, identity.serverId, context, channelId),
                body = op.text
            if (BigInt(identity.createdAt) * 1000000n < epochOrder(member.joinedAt))
                fail(409, "Submission predates membership")
            const key = await suggestionDigest({
                identity,
                actorId: member.userId,
                text: body,
                joinedAt: member.joinedAt,
                ...(op.threadId ? { threadId: op.threadId } : {}),
            })
            if (old) {
                if (
                    old.sourceKey !== key ||
                    old.authorId !== member.userId ||
                    old.sourceCreatedAt !== identity.createdAt
                )
                    fail(409, "Suggestion submission binding changed")
                if (expiredSuggestion(old) || old.forgetting) fail(409, "Suggestion history closed")
                await suggestionViewer(context, old.channelId)
                return { duplicate: true, type: "suggestion", suggestion: publicSuggestion(old) }
            }
            // A forum post the bot finds only after an outage keeps its own time. Its receipt stays for a day, so within that time a
            // suggestion staff already forgot does not come back
            if (op.threadId === undefined) source(input, Date.now())
            else integer(identity.createdAt, Date.now() - SUGGESTIONS_POST_AGE_MS, Date.now() + 60000)
            if (
                !(await suggestionReceipt(ctx, identity, member.userId, "member", { ...op, joinedAt: member.joinedAt }))
            )
                fail(409, "Suggestion submission unavailable")
            await suggestionCount(ctx, identity.serverId, "suggestions", 1)
            await suggestionCount(ctx, identity.serverId, "dirty", 1)
            const suggestionNo = state.nextSuggestionNo
            await ctx.db.patch(state._id, { nextSuggestionNo: advanceSuggestion(suggestionNo) })
            const id = await ctx.db.insert("suggestions", {
                serverId: identity.serverId,
                suggestionNo,
                revision: 1,
                authorId: member.userId,
                channelId,
                ...(op.threadId ? { threadId: op.threadId } : {}),
                text: body,
                state: "under-review",
                up: 0,
                down: 0,
                voters: 0,
                desiredRevision: 1,
                publishedRevision: 0,
                cardGeneration: 1,
                cardState: "queued",
                dirty: true,
                dueAt: Date.now() + 5000,
                nextCheckAt: Date.now() + 5000,
                createdAt: identity.createdAt,
                updatedAt: Date.now(),
                sourceId: identity.messageId,
                sourceCreatedAt: identity.createdAt,
                sourceKey: key,
                acceptedCreatedAt: identity.createdAt,
                acceptedMessageId: identity.messageId,
                forgetting: false,
            })
            return { duplicate: false, type: "suggestion", suggestion: publicSuggestion((await ctx.db.get(id))!) }
        }
        source(input, Date.now())
        const row = await suggestionRow(ctx, identity.serverId, op.suggestionNo),
            member = await (op.type === "withdraw"
                ? suggestionViewer(context, row.channelId)
                : suggestionParticipant(ctx, identity.serverId, context, row.channelId))
        if (row.forgetting) fail(409, "Suggestion history closed")
        if (identity.createdAt < row.createdAt || BigInt(identity.createdAt) * 1000000n < epochOrder(member.joinedAt))
            fail(409, "Suggestion command predates creation or membership")
        if (
            await ctx.db
                .query("suggestions")
                .withIndex("by_source", (q) => q.eq("serverId", identity.serverId).eq("sourceId", identity.messageId))
                .first()
        )
            fail(409, "Suggestion source binding changed")
        if (op.type === "withdraw") {
            if (row.authorId !== member.userId) fail(403, "Suggestion author required")
            if (
                !(await suggestionReceipt(ctx, identity, member.userId, "member", { ...op, joinedAt: member.joinedAt }))
            )
                return { duplicate: true, type: "suggestion", suggestion: publicSuggestion(row) }
            if (
                row.revision !== op.expectedRevision ||
                !orderedSuggestionSource(identity, row) ||
                row.state === "withdrawn"
            )
                fail(409, "Suggestion withdrawal changed")
            const retainUntil = Date.now() + 180 * SUGGESTIONS_DAY
            await ctx.db.patch(row._id, {
                revision: advanceSuggestion(row.revision),
                state: "withdrawn",
                reason: "Withdrawn by author",
                statusBy: member.userId,
                statusAt: Date.now(),
                historyExpiresAt: retainUntil,
                cleanupAt: retainUntil,
                acceptedCreatedAt: identity.createdAt,
                acceptedMessageId: identity.messageId,
            })
            await dirtySuggestion(ctx, row)
            return { duplicate: false, type: "suggestion", suggestion: publicSuggestion((await ctx.db.get(row._id))!) }
        }
        if (op.type !== "vote") fail(400, "Invalid suggestion member operation")
        if (terminalSuggestion(row.state)) votingClosed()
        const choice = op.choice,
            old = await suggestionVote(ctx, row.serverId, row.suggestionNo, member.userId)
        const response = async (accepted: boolean, duplicate = false): Promise<SuggestionsMemberResult> => ({
            duplicate,
            type: "vote",
            accepted,
            vote: publicSuggestionVote(await suggestionVote(ctx, row.serverId, row.suggestionNo, member.userId)),
            suggestion: publicSuggestion((await ctx.db.get(row._id))!),
        })
        const acceptedSourceKey = await suggestionDigest({
            identity,
            actorId: member.userId,
            category: "member",
            operation: { ...op, joinedAt: member.joinedAt },
        })
        if (old?.acceptedMessageId === identity.messageId) {
            if (old.acceptedSourceKey !== acceptedSourceKey) fail(409, "Suggestion vote source binding changed")
            return response(false, true)
        }
        if (!(await suggestionReceipt(ctx, identity, member.userId, "member", { ...op, joinedAt: member.joinedAt })))
            return response(false, true)
        if (
            old &&
            (!orderedSuggestionSource(identity, old) ||
                epochOrder(member.joinedAt) < epochOrder(old.joinedAt) ||
                (member.joinedAt !== old.joinedAt && epochOrder(member.joinedAt) === epochOrder(old.joinedAt)) ||
                context.observedAt < old.observedAt)
        )
            return response(false)
        await applySuggestionVote(ctx, row, old, member.userId, {
            choice,
            acceptedSourceKey,
            joinedAt: member.joinedAt,
            acceptedCreatedAt: identity.createdAt,
            acceptedMessageId: identity.messageId,
            observedAt: context.observedAt,
            via: undefined,
        })
        return response(true)
    },
})

/** Voting closes on a completed, declined or withdrawn suggestion, for commands and reactions alike */
const votingClosed = () =>
    fail(
        403,
        "Voting is closed on this suggestion because it is completed, declined or withdrawn. A staff member can reopen it unless it was withdrawn",
        "REFUSED",
    )
// A 👍 or 👎 on a card votes with the same checks as the command. The bot reads which of the two the member holds and
// sends the result, ordered by when it read it. A reaction message has no ID of its own, so the vote names the card
export const reaction = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<SuggestionsReactionResult> => {
        const input = decode(SuggestionsReactionRequest, request),
            serverId = input.serverId,
            context = composerContext(input.context),
            choice = input.choice
        const row = await reactionCard(ctx, serverId, input.channelId, input.messageId)
        if (!row) return { type: "not-card" }
        const state = await suggestionState(ctx, serverId)
        await automationGate(ctx, serverId)
        if (!state.enabled)
            fail(403, "Suggestions are off. The server owner or an Administrator can turn them on", "REFUSED")
        const member = await suggestionParticipant(ctx, serverId, context, row.channelId)
        if (terminalSuggestion(row.state)) votingClosed()
        const old = await suggestionVote(ctx, serverId, row.suggestionNo, member.userId)
        const response = async (accepted: boolean): Promise<SuggestionsReactionResult> => ({
            type: "vote",
            accepted,
            vote: publicSuggestionVote(await suggestionVote(ctx, serverId, row.suggestionNo, member.userId)),
            suggestion: publicSuggestion((await ctx.db.get(row._id))!),
        })
        if (
            old &&
            (epochOrder(member.joinedAt) < epochOrder(old.joinedAt) ||
                (member.joinedAt !== old.joinedAt && epochOrder(member.joinedAt) === epochOrder(old.joinedAt)) ||
                context.observedAt < old.observedAt)
        )
            return response(false)
        // Taking a reaction away clears only a vote a reaction set. A command vote stays until the member clears it
        if (
            choice === "clear"
                ? old?.via !== "reaction" || old.choice === "clear"
                : old?.via === "reaction" && old.choice === choice
        )
            return response(false)
        await applySuggestionVote(ctx, row, old, member.userId, {
            choice,
            acceptedSourceKey: await suggestionDigest({
                identity: { serverId, messageId: input.messageId },
                actorId: member.userId,
                category: "reaction",
                choice,
                observedAt: context.observedAt,
            }),
            joinedAt: member.joinedAt,
            // A later command still orders after the card, whose message it names
            acceptedCreatedAt: row.createdAt,
            acceptedMessageId: input.messageId,
            observedAt: context.observedAt,
            via: "reaction",
        })
        return response(true)
    },
})

export const query = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<SuggestionsQueryResult> => {
        const input = decode(SuggestionsQueryRequest, request),
            serverId = input.serverId
        const context = composerContext(input.context),
            op = input.operation
        if (op.type === "settings") {
            await suggestionManager(ctx, serverId, context, true)
            return { type: "settings", settings: publicSuggestionSettings(await suggestionSettings(ctx, serverId)) }
        }
        if (op.type === "list") {
            await suggestionViewer(context, context.channelId)
            const before = op.beforeSuggestionNo ?? Number.MAX_SAFE_INTEGER,
                state = op.state
            const base =
                state === undefined
                    ? ctx.db
                          .query("suggestions")
                          .withIndex("by_channel", (q) =>
                              q.eq("serverId", serverId).eq("channelId", context.channelId).lt("suggestionNo", before),
                          )
                    : ctx.db
                          .query("suggestions")
                          .withIndex("by_channel_state", (q) =>
                              q
                                  .eq("serverId", serverId)
                                  .eq("channelId", context.channelId)
                                  .eq("state", state)
                                  .lt("suggestionNo", before),
                          )
            const rows = await base.order("desc").take(11),
                selected = rows.slice(0, 10)
            return {
                type: "suggestions",
                suggestions: selected.filter((r) => !r.forgetting && !expiredSuggestion(r)).map(publicSuggestion),
                ...(rows.length > 10 ? { nextBeforeSuggestionNo: selected.at(-1)!.suggestionNo } : {}),
            }
        }
        const row = await suggestionRow(
            ctx,
            serverId,
            op.suggestionNo,
            undefined,
            op.type === "publication" && administrator(context.actor),
        )
        await suggestionViewer(context, row.channelId)
        if (row.forgetting && op.type !== "publication") fail(404, "Suggestion not found")
        if (op.type === "show") {
            return { type: "suggestion", suggestion: publicSuggestion(row) }
        }
        if (op.type === "mine") {
            return {
                type: "vote",
                vote: publicSuggestionVote(await suggestionVote(ctx, serverId, row.suggestionNo, context.actor.userId)),
                suggestion: publicSuggestion(row),
            }
        }
        if (op.type === "publication") {
            await suggestionManager(ctx, serverId, context, true)
            const post =
                row.postNo !== undefined
                    ? await ctx.db
                          .query("publishingPosts")
                          .withIndex("by_server_post", (q) => q.eq("serverId", serverId).eq("postNo", row.postNo!))
                          .unique()
                    : null
            return {
                type: "publication",
                suggestion: publicSuggestion(row),
                post: post ? await publicPost(ctx, post) : null,
            }
        }
        fail(400, "Invalid suggestion query")
    },
})

/** Sets where suggestions post. Without a destination there is nowhere to post, so suggestions are off too */
export const suggestionChannelPatch = (channelId: string | null) =>
    channelId === null ? { channelId: undefined, enabled: false } : { channelId }
export async function applySuggestionsConfiguration(
    ctx: MutationCtx,
    identity: ConfigurationIdentity,
    context: ReturnType<typeof composerContext> | undefined,
    value: unknown,
): Promise<SuggestionsManageResult> {
    const op = decode(SuggestionsManageOperation, value),
        state = await suggestionState(ctx, identity.serverId)
    if (op.type === "settings" || op.type === "configure") {
        if (
            op.expectedRevision !== state.revision ||
            (identity.source.kind === "chat" &&
                !orderedSuggestionSource(
                    { createdAt: identity.createdAt, messageId: identity.source.messageId },
                    state,
                ))
        )
            fail(409, "Suggestion settings changed")
        if (op.type === "configure") {
            const channelId = op.channelId
            if (channelId !== null) {
                if (!context) fail(403, "Native suggestion manager required")
                await suggestionDestination(ctx, identity.serverId, context, channelId)
            }
            await ctx.db.patch(state._id, suggestionChannelPatch(channelId))
        } else {
            if (op.enabled && !state.channelId) fail(409, "Choose the suggestions channel first", "REFUSED")
            if (
                op.enabled &&
                (await ctx.db
                    .query("responseDefinitions")
                    .withIndex("by_server_kind_name", (q) =>
                        q.eq("serverId", identity.serverId).eq("kind", "custom").eq("name", "suggest"),
                    )
                    .first())
            )
                fail(409, "Suggestion command namespace occupied")
            await ctx.db.patch(state._id, { enabled: op.enabled })
        }
        await ctx.db.patch(state._id, {
            revision: advanceSuggestion(state.revision),
            ...(identity.source.kind === "chat"
                ? { acceptedCreatedAt: identity.createdAt, acceptedMessageId: identity.source.messageId }
                : {}),
        })
        return {
            duplicate: false,
            type: "settings",
            settings: publicSuggestionSettings((await ctx.db.get(state._id))!),
        }
    }
    if (op.type === "status" || op.type === "forget") {
        const row = await suggestionRow(
            ctx,
            identity.serverId,
            op.suggestionNo,
            op.expectedRevision,
            op.type === "forget",
        )
        if (op.type === "forget") {
            const result = await forgetInSteps(ctx, row)
            return {
                duplicate: false,
                type: "forgotten",
                suggestionNo: row.suggestionNo,
                revision: row.revision,
                ...result,
            }
        }
        if (row.forgetting || expiredSuggestion(row)) fail(409, "Suggestion history closed")
        if (row.state === "withdrawn") fail(409, "A withdrawn suggestion stays withdrawn", "REFUSED")
        const retainUntil = terminalSuggestion(op.state) ? Date.now() + 180 * SUGGESTIONS_DAY : undefined
        await ctx.db.patch(row._id, {
            state: op.state,
            reason: op.reason,
            statusBy: identity.actorId,
            statusAt: Date.now(),
            revision: advanceSuggestion(row.revision),
            historyExpiresAt: retainUntil,
            cleanupAt: retainUntil,
        })
        await dirtySuggestion(ctx, row)
        await ringWork(ctx)
        return { duplicate: false, type: "suggestion", suggestion: publicSuggestion((await ctx.db.get(row._id))!) }
    }
    fail(400, "Invalid suggestion configuration")
}
