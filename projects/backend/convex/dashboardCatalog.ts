import { v } from "convex/values"
import {
    DashboardCatalogAnswerRequest,
    DashboardCatalogReadyRequest,
    type DashboardCatalogAnswerResult,
    type DashboardCatalogReadyResult,
    type DashboardCatalogSnapshot,
} from "@neonflux/contracts/dashboard"
import type { DashboardCatalog, DashboardCatalogRequestResult, DashboardCatalogView } from "../dashboard-contracts.js"
import { internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server.js"
import type { Doc } from "./_generated/dataModel.js"
import { dashboardSession } from "./dashboard.ts"
import type { ProviderGuildTemplateSnapshot } from "./dashboardProvider.ts"
import { serviceMutation, serviceQuery } from "./serviceGuard.ts"
import { decode, fail } from "./validation.ts"
import { ringWork } from "./workSignal.ts"

// On-demand channel and role catalog read through the bot with its bot token.
// Bots always see forum and media channels and full role permissions, whereas Fluxer user OAuth tokens omit them.
// One row per (serverId, userId) is updated in place only when a manager needs fresh choices, with zero background sync

/** How long the bot has to answer a queued catalog read (leaves headroom past Convex socket reconnect plus fallback polling) */
export const CATALOG_JOB_MS = 120000
/** Minimum time between bot catalog refreshes for the same manager and server */
export const CATALOG_INTERVAL_MS = 10000
/** A completed bot catalog stays fresh for this long before a non-forced request asks the bot again */
export const CATALOG_FRESH_MS = 2 * 60 * 1000
/** Stale catalog rows are removed by the shared retention pass after a day without activity */
export const CATALOG_KEEP_MS = 86400000
/** Maximum age of a bot catalog reused by settings template export and preview */
export const CATALOG_TEMPLATE_MAX_AGE_MS = 5 * 60 * 1000
const CATALOG_CLEANUP_BATCH = 128

type Row = Doc<"dashboardCatalogJobs">
const rowOf = (ctx: Pick<QueryCtx, "db">, serverId: string, userId: string) =>
    ctx.db
        .query("dashboardCatalogJobs")
        .withIndex("by_member", (q) => q.eq("serverId", serverId).eq("userId", userId))
        .unique()

function publicCatalog(snapshot: DashboardCatalogSnapshot): DashboardCatalog {
    return {
        serverId: snapshot.serverId,
        ...(snapshot.ownerId !== undefined ? { ownerId: snapshot.ownerId } : {}),
        channels: snapshot.channels.map((channel) => ({
            id: channel.id,
            name: channel.name,
            type: channel.type,
            ...(channel.parentId !== undefined ? { parentId: channel.parentId } : {}),
        })),
        roles: snapshot.roles.map((role) => ({
            id: role.id,
            name: role.name,
            position: role.position,
            hoist: role.hoist,
            hoistPosition: role.hoistPosition,
        })),
        ...(snapshot.voiceRegions ? { voiceRegions: snapshot.voiceRegions } : {}),
    }
}

function publicView(row: Row): DashboardCatalogView {
    return {
        serverId: row.serverId,
        state: row.state,
        requestedAt: row.createdAt,
        expiresAt: row.expiresAt,
        ...(row.checkedAt !== undefined ? { checkedAt: row.checkedAt } : {}),
        ...(row.failure !== undefined ? { failure: row.failure } : {}),
        catalog: row.snapshot ? publicCatalog(row.snapshot as DashboardCatalogSnapshot) : null,
    }
}

export const view = query({
    args: { sessionToken: v.string(), serverId: v.string() },
    handler: async (ctx, { sessionToken, serverId }): Promise<DashboardCatalogView | null> => {
        const session = await dashboardSession(ctx, sessionToken, serverId)
        const row = await rowOf(ctx, serverId, session.userId)
        return row ? publicView(row) : null
    },
})

/** Ask the bot for this manager's channels and roles. Reuses a recent completed answer when force is false */
export const request = mutation({
    args: { sessionToken: v.string(), serverId: v.string(), force: v.optional(v.boolean()) },
    handler: async (ctx, { sessionToken, serverId, force }): Promise<DashboardCatalogRequestResult> => {
        const session = await dashboardSession(ctx, sessionToken, serverId)
        const row = await rowOf(ctx, serverId, session.userId)
        const now = Date.now()
        if (row && row.state === "queued" && row.expiresAt > now) {
            return {
                status: "queued",
                requestedAt: row.createdAt,
                expiresAt: row.expiresAt,
                remainingMs: row.expiresAt - now,
            }
        }
        if (
            !force &&
            row?.state === "done" &&
            row.snapshot &&
            row.checkedAt !== undefined &&
            now - row.checkedAt < CATALOG_FRESH_MS
        ) {
            return { status: "fresh", requestedAt: row.createdAt, checkedAt: row.checkedAt }
        }
        if (row && row.createdAt > now - CATALOG_INTERVAL_MS) {
            if (row.state === "done" && row.snapshot && row.checkedAt !== undefined) {
                return { status: "fresh", requestedAt: row.createdAt, checkedAt: row.checkedAt }
            }
            return {
                status: "cooldown",
                requestedAt: row.createdAt,
                retryAfterMs: row.createdAt + CATALOG_INTERVAL_MS - now,
            }
        }
        const next = {
            state: "queued" as const,
            createdAt: now,
            expiresAt: now + CATALOG_JOB_MS,
            cleanupAt: now + CATALOG_KEEP_MS,
        }
        if (row) {
            await ctx.db.patch(row._id, { ...next, failure: undefined })
        } else {
            await ctx.db.insert("dashboardCatalogJobs", {
                serverId,
                userId: session.userId,
                ...next,
            })
        }
        await ringWork(ctx)
        return { status: "queued", requestedAt: now, expiresAt: next.expiresAt, remainingMs: CATALOG_JOB_MS }
    },
})

export const ready = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<DashboardCatalogReadyResult> => {
        const { serverId } = decode(DashboardCatalogReadyRequest, request)
        const now = Date.now()
        const rows = await ctx.db
            .query("dashboardCatalogJobs")
            .withIndex("by_live_work", (q) => q.eq("serverId", serverId).eq("state", "queued").gt("expiresAt", now))
            .take(10)
        return { jobs: rows.map((row) => ({ userId: row.userId, requestedAt: row.createdAt })) }
    },
})

export const answer = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<DashboardCatalogAnswerResult> => {
        const input = decode(DashboardCatalogAnswerRequest, request, "Invalid dashboard catalog answer")
        if (input.ok && input.snapshot.serverId !== input.serverId) fail(400, "Catalog server mismatch")
        const row = await rowOf(ctx, input.serverId, input.userId)
        const now = Date.now()
        if (!row || row.state !== "queued" || row.createdAt !== input.requestedAt || row.expiresAt <= now) {
            return { recorded: false }
        }
        if (input.ok) {
            await ctx.db.patch(row._id, {
                state: "done",
                checkedAt: now,
                failure: undefined,
                snapshot: input.snapshot,
                cleanupAt: now + CATALOG_KEEP_MS,
            })
        } else if (input.failure === "access") {
            await ctx.db.patch(row._id, {
                state: "failed",
                failure: "access",
                snapshot: undefined,
                checkedAt: undefined,
                cleanupAt: now + CATALOG_KEEP_MS,
            })
        } else {
            await ctx.db.patch(row._id, {
                state: "failed",
                failure: "error",
                cleanupAt: now + CATALOG_KEEP_MS,
            })
        }
        return { recorded: true }
    },
})

/** Reads a recent bot-supplied catalog snapshot for dashboard actions and settings templates */
export const readSnapshot = internalQuery({
    args: { serverId: v.string(), userId: v.string(), maxAgeMs: v.number() },
    handler: async (ctx, { serverId, userId, maxAgeMs }): Promise<ProviderGuildTemplateSnapshot | null> => {
        const row = await rowOf(ctx, serverId, userId)
        if (!row?.snapshot || row.checkedAt === undefined) return null
        if (Date.now() - row.checkedAt > maxAgeMs) return null
        const snapshot = row.snapshot as DashboardCatalogSnapshot
        return {
            serverId: snapshot.serverId,
            ...(snapshot.serverName !== undefined ? { serverName: snapshot.serverName } : {}),
            ...(snapshot.ownerId !== undefined ? { ownerId: snapshot.ownerId } : {}),
            channels: snapshot.channels.map((channel) => ({
                id: channel.id,
                name: channel.name,
                type: channel.type,
                ...(channel.parentId !== undefined ? { parentId: channel.parentId } : {}),
            })),
            roles: snapshot.roles.map((role) => ({
                id: role.id,
                name: role.name,
                position: role.position,
                hoist: role.hoist,
                hoistPosition: role.hoistPosition,
                permissions: role.permissions,
                managed: role.managed === true,
            })),
            ...(snapshot.higherRoleIds ? { higherRoleIds: snapshot.higherRoleIds } : {}),
        }
    },
})

export async function cleanupDashboardCatalogs(ctx: MutationCtx, now: number) {
    const expiredQueued = await ctx.db
        .query("dashboardCatalogJobs")
        .withIndex("by_live_state", (q) => q.eq("state", "queued").lte("expiresAt", now))
        .take(CATALOG_CLEANUP_BATCH)
    for (const row of expiredQueued) await ctx.db.patch(row._id, { state: "failed", failure: "unanswered" })
    const stale = await ctx.db
        .query("dashboardCatalogJobs")
        .withIndex("by_cleanup", (q) => q.lte("cleanupAt", now))
        .take(CATALOG_CLEANUP_BATCH)
    for (const row of stale) await ctx.db.delete(row._id)
    return { more: expiredQueued.length === CATALOG_CLEANUP_BATCH || stale.length === CATALOG_CLEANUP_BATCH }
}
