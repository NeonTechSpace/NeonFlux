import { v } from "convex/values"
import {
    MEMBER_SEARCH_LETTERS,
    MemberSearchAnswerRequest,
    MemberSearchReadyRequest,
    MemberSearchText,
    type MemberSearchAnswerResult,
    type MemberSearchReadyResult,
} from "@neonflux/contracts/dashboard"
import type { DashboardMemberSearch, DashboardMemberSearchResult } from "../dashboard-contracts.js"
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server.js"
import { dashboardSession } from "./dashboard.ts"
import { serviceMutation, serviceQuery } from "./serviceGuard.ts"
import { decode, fail } from "./validation.ts"
import { ringWork } from "./workSignal.ts"

// Someone who manages a server types part of a name, and the bot asks Fluxer's own member search. Only the last search of each person is
// kept, for a few minutes, so there is no copy of who is in a server

/** How long the bot has to answer. The website offers to type an ID instead after that */
export const MEMBER_SEARCH_MS = 20000
/** How long the last search and its names stay */
const KEEP_MS = 600000
/** How many searches one person may start in a minute, far above what typing a few names takes */
export const MEMBER_SEARCHES = 40
const WINDOW_MS = 60000
const CLEANUP_BATCH = 128

const rowOf = (ctx: Pick<QueryCtx, "db">, serverId: string, userId: string) =>
    ctx.db
        .query("dashboardMemberJobs")
        .withIndex("by_member", (q) => q.eq("serverId", serverId).eq("userId", userId))
        .unique()

export const view = query({
    args: { sessionToken: v.string(), serverId: v.string() },
    handler: async (ctx, { sessionToken, serverId }): Promise<DashboardMemberSearch | null> => {
        const session = await dashboardSession(ctx, sessionToken, serverId),
            row = await rowOf(ctx, serverId, session.userId)
        if (!row) return null
        return {
            text: row.text,
            requestedAt: row.createdAt,
            state: row.state,
            ...(row.failure ? { failure: row.failure } : {}),
            members: row.members,
        }
    },
})

export const request = mutation({
    args: { sessionToken: v.string(), serverId: v.string(), text: v.string() },
    handler: async (ctx, { sessionToken, serverId, text }): Promise<DashboardMemberSearchResult> => {
        const session = await dashboardSession(ctx, sessionToken, serverId),
            wanted = decode(MemberSearchText, text.trim(), "Invalid member search")
        if (wanted.length < MEMBER_SEARCH_LETTERS) fail(400, "Invalid member search")
        const row = await rowOf(ctx, serverId, session.userId),
            now = Date.now(),
            running = row !== null && row.windowAt > now - WINDOW_MS,
            searches = running ? row.searches + 1 : 1
        if (searches > MEMBER_SEARCHES) return { status: "cooldown", retryAfterMs: row!.windowAt + WINDOW_MS - now }
        const next = {
            state: "queued" as const,
            text: wanted,
            createdAt: now,
            expiresAt: now + MEMBER_SEARCH_MS,
            cleanupAt: now + KEEP_MS,
            windowAt: running ? row.windowAt : now,
            searches,
            members: [],
        }
        if (row) await ctx.db.patch(row._id, { ...next, failure: undefined })
        else await ctx.db.insert("dashboardMemberJobs", { serverId, userId: session.userId, ...next })
        await ringWork(ctx)
        return { status: "queued", requestedAt: now }
    },
})

export const ready = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<MemberSearchReadyResult> => {
        const { serverId } = decode(MemberSearchReadyRequest, request)
        const rows = await ctx.db
            .query("dashboardMemberJobs")
            .withIndex("by_live_work", (q) =>
                q.eq("serverId", serverId).eq("state", "queued").gt("expiresAt", Date.now()),
            )
            .take(10)
        return { jobs: rows.map((row) => ({ userId: row.userId, requestedAt: row.createdAt, text: row.text })) }
    },
})

export const answer = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<MemberSearchAnswerResult> => {
        const input = decode(MemberSearchAnswerRequest, request, "Invalid member search answer"),
            row = await rowOf(ctx, input.serverId, input.userId)
        // Someone who typed on asks for another name by now
        if (!row || row.state !== "queued" || row.createdAt !== input.requestedAt || row.expiresAt <= Date.now())
            return { recorded: false }
        await ctx.db.patch(
            row._id,
            input.answer.ok
                ? { state: "done", members: input.answer.members }
                : { state: "failed", failure: input.answer.failure },
        )
        return { recorded: true }
    },
})

export async function cleanupMemberSearches(ctx: MutationCtx, now: number) {
    const old = await ctx.db
        .query("dashboardMemberJobs")
        .withIndex("by_cleanup", (q) => q.lte("cleanupAt", now))
        .take(CLEANUP_BATCH)
    for (const row of old) await ctx.db.delete(row._id)
    return { more: old.length === CLEANUP_BATCH }
}
