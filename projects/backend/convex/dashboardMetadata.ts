import { v } from "convex/values"
import { action, query, internalMutation, type MutationCtx, type QueryCtx } from "./_generated/server.js"
import { serviceMutation, serviceQuery } from "./serviceGuard.ts"
import { internal } from "./_generated/api.js"
import type { Doc } from "./_generated/dataModel.js"
import {
    DashboardJobFailRequest,
    DashboardMetadataExecuteRequest,
    DashboardReadyRequest,
    type DashboardMetadataExecuteResult,
    type DashboardMetadataJob,
    type DashboardMetadataReadyResult,
} from "@neonflux/contracts/dashboard"
import type { DashboardMetadataQueueResult, DashboardMetadataSnapshot } from "../dashboard-contracts.js"
import { dashboardSession, liveGrant, renewedDashboardSession, verifiedManager } from "./dashboard.ts"
import { renewalIdentity } from "./dashboardProvider.ts"
import { evaluateMetadataMerge, isDirectCommitMetadataEligible, validExpectedBase } from "./configurationMerge.ts"
import { markRuntimeReload } from "./configurationReload.ts"
import {
    MAX_ACTIVE_DASHBOARD_JOBS,
    activeDashboardJobCount,
    configurationScopes,
    hasOverlappingActiveDashboardJob,
} from "./configurationScope.ts"
import { readScopeFieldRevisions, validExpectedFieldRevs } from "./configurationScopeRevisions.ts"
import {
    applyMetadataConfiguration,
    metadataConfigurationCritical,
    metadataConfigurationOperation,
    publicMetadataSettings,
    readMetadataSettings,
} from "./metadataLogsStore.ts"
import { canonicalJson, decode, fail, integer } from "./validation.ts"
import { ringWork } from "./workSignal.ts"

const METADATA_JOB_EXPIRY_MS = 60000

export function publicDashboardMetadataJob(row: Doc<"dashboardMetadataJobs">): DashboardMetadataJob {
    return {
        id: row._id,
        actorId: row.actorId,
        expectedConfigRevision: row.expectedConfigRevision,
        operation: row.operation as DashboardMetadataJob["operation"],
        state: row.state,
        createdAt: row.createdAt,
        expiresAt: row.expiresAt,
        ...(row.error ? { error: row.error } : {}),
        ...(row.conflictKeys?.length ? { conflictKeys: row.conflictKeys } : {}),
    }
}
const args = {
    sessionToken: v.string(),
    serverId: v.string(),
    requestId: v.string(),
    expectedConfigRevision: v.number(),
    operation: v.any(),
    expectedBase: v.optional(v.any()),
    expectedFieldRevs: v.optional(v.any()),
}
export async function readMetadataSnapshotForServer(
    ctx: QueryCtx,
    serverId: string,
): Promise<DashboardMetadataSnapshot> {
    const fieldMeta = await readScopeFieldRevisions(ctx, serverId, "metadata", "settings")
    return {
        serverId,
        settings: publicMetadataSettings(await readMetadataSettings(ctx, serverId)),
        ...(fieldMeta ? { fieldMeta } : {}),
        jobs: (
            await ctx.db
                .query("dashboardMetadataJobs")
                .withIndex("by_server", (q) => q.eq("serverId", serverId))
                .order("desc")
                .take(10)
        ).map(publicDashboardMetadataJob),
    }
}

export const snapshot = query({
    args: { sessionToken: v.string(), serverId: v.string() },
    handler: async (ctx, input): Promise<DashboardMetadataSnapshot> => {
        await dashboardSession(ctx, input.sessionToken, input.serverId)
        return readMetadataSnapshotForServer(ctx, input.serverId)
    },
})

export async function queueMetadataJobForMcp(
    ctx: MutationCtx,
    input: {
        serverId: string
        actorId: string
        mcpTokenId: Doc<"dashboardMcpTokens">["_id"]
        tokenExpiresAt: number
        requestId: string
        expectedConfigRevision: number
        operation: unknown
    },
): Promise<DashboardMetadataQueueResult> {
    const operation = metadataConfigurationOperation(input.operation)
    integer(input.expectedConfigRevision, 0, Number.MAX_SAFE_INTEGER)
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(input.requestId))
        fail(400, "Invalid configuration request")
    const existing = await ctx.db
        .query("dashboardMetadataJobs")
        .withIndex("by_mcp_request", (q) =>
            q.eq("mcpTokenId", input.mcpTokenId).eq("serverId", input.serverId).eq("requestId", input.requestId),
        )
        .unique()
    const settings = publicMetadataSettings(await readMetadataSettings(ctx, input.serverId)),
        revision = settings.configRevision
    if (existing) {
        if (
            existing.expectedConfigRevision !== input.expectedConfigRevision ||
            canonicalJson(existing.operation) !== canonicalJson(operation)
        )
            fail(409, "Configuration request already used")
        return { queued: true, conflict: false, revision, jobId: existing._id }
    }
    if (revision !== input.expectedConfigRevision) return { queued: false, conflict: true, revision }
    const retained = await ctx.db
        .query("dashboardMetadataJobs")
        .withIndex("by_server", (q) => q.eq("serverId", input.serverId))
        .take(201)
    if (retained.length >= 200)
        fail(429, "Too many recent setting changes are stored for this section. Wait a moment and try again")
    const createdAt = Date.now(),
        scopeKeys = configurationScopes("metadata", operation)
    if (await hasOverlappingActiveDashboardJob(ctx, input.serverId, "metadata", scopeKeys, createdAt))
        fail(409, "A logging configuration change is still pending")
    if ((await activeDashboardJobCount(ctx, input.serverId, "metadata", createdAt)) >= MAX_ACTIVE_DASHBOARD_JOBS)
        fail(429, "Too many pending configuration changes")
    const expiresAt = Math.min(createdAt + METADATA_JOB_EXPIRY_MS, input.tokenExpiresAt)
    const id = await ctx.db.insert("dashboardMetadataJobs", {
        serverId: input.serverId,
        actorId: input.actorId,
        mcpTokenId: input.mcpTokenId,
        requestId: input.requestId,
        expectedConfigRevision: input.expectedConfigRevision,
        operation,
        scopeKeys,
        state: "queued",
        createdAt,
        expiresAt,
        cleanupAt: createdAt + 86400000,
    })
    await ctx.scheduler.runAt(expiresAt, internal.dashboardMetadata.expire, { id })
    await ctx.scheduler.runAt(createdAt + 86400000, internal.dashboardMetadata.cleanup, { id })
    await ringWork(ctx)
    return {
        queued: true,
        conflict: false,
        revision,
        jobId: id,
    }
}

export const queue = action({
    args,
    handler: async (ctx, input): Promise<DashboardMetadataQueueResult> => {
        const { identity } = await verifiedManager(ctx, input.sessionToken, input.serverId)
        return ctx.runMutation(internal.dashboardMetadata.enqueue, {
            ...input,
            identity: { user: identity.user, servers: identity.servers },
        })
    },
})

export const enqueue = internalMutation({
    args: { ...args, identity: renewalIdentity },
    handler: async (ctx, { identity, ...input }): Promise<DashboardMetadataQueueResult> => {
        const session = await renewedDashboardSession(ctx, input.sessionToken, input.serverId, identity),
            operation = metadataConfigurationOperation(input.operation)
        integer(input.expectedConfigRevision, 0, Number.MAX_SAFE_INTEGER)
        if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(input.requestId))
            fail(400, "Invalid configuration request")
        const existing = await ctx.db
            .query("dashboardMetadataJobs")
            .withIndex("by_request", (q) =>
                q.eq("sessionId", session._id).eq("serverId", input.serverId).eq("requestId", input.requestId),
            )
            .unique()
        const settings = publicMetadataSettings(await readMetadataSettings(ctx, input.serverId)),
            revision = settings.configRevision
        if (existing) {
            if (
                existing.expectedConfigRevision !== input.expectedConfigRevision ||
                canonicalJson(existing.operation) !== canonicalJson(operation)
            )
                fail(409, "Configuration request already used")
            if (existing.state === "applied" && existing.expiresAt === existing.createdAt)
                return { queued: false, applied: true, conflict: false, revision, jobId: existing._id }
            return { queued: true, conflict: false, revision, jobId: existing._id }
        }
        const expectedBase = validExpectedBase(input.expectedBase)
        const expectedFieldRevs = validExpectedFieldRevs(input.expectedFieldRevs)
        let resolvedOperation = operation
        let mergedFromRevision: number | undefined
        if (revision !== input.expectedConfigRevision) {
            const merge = await evaluateMetadataMerge(
                ctx,
                input.serverId,
                operation,
                expectedBase,
                expectedFieldRevs,
                input.expectedConfigRevision,
            )
            if (!merge.mergeable)
                return {
                    queued: false,
                    conflict: true,
                    revision,
                    ...(merge.conflicts.length ? { conflicts: merge.conflicts } : {}),
                }
            resolvedOperation = merge.operation
            mergedFromRevision = input.expectedConfigRevision
        }
        const retained = await ctx.db
            .query("dashboardMetadataJobs")
            .withIndex("by_server", (q) => q.eq("serverId", input.serverId))
            .take(201)
        if (retained.length >= 200)
            fail(429, "Too many recent setting changes are stored for this section. Wait a moment and try again")
        const createdAt = Date.now(),
            scopeKeys = configurationScopes("metadata", resolvedOperation)
        if (await hasOverlappingActiveDashboardJob(ctx, input.serverId, "metadata", scopeKeys, createdAt))
            fail(409, "A logging configuration change is still pending")
        if ((await activeDashboardJobCount(ctx, input.serverId, "metadata", createdAt)) >= MAX_ACTIVE_DASHBOARD_JOBS)
            fail(429, "Too many pending configuration changes")
        if (isDirectCommitMetadataEligible(resolvedOperation)) {
            const moderation = await ctx.db
                .query("moderationSettings")
                .withIndex("by_server", (q) => q.eq("serverId", input.serverId))
                .unique()
            if (moderation?.config.defcon === 1 && !metadataConfigurationCritical(resolvedOperation))
                fail(403, "This setting cannot be changed while DEFCON 1 is active")
            const id = await ctx.db.insert("dashboardMetadataJobs", {
                serverId: input.serverId,
                actorId: session.userId,
                sessionId: session._id,
                requestId: input.requestId,
                expectedConfigRevision: input.expectedConfigRevision,
                operation,
                scopeKeys,
                ...(expectedBase ? { expectedBase } : {}),
                state: "applied",
                createdAt,
                expiresAt: createdAt,
                cleanupAt: createdAt + 86400000,
            })
            const result = await applyMetadataConfiguration(
                ctx,
                input.serverId,
                { userId: session.userId, name: session.userName, source: "dashboard" },
                resolvedOperation,
            )
            await ctx.scheduler.runAt(createdAt + 86400000, internal.dashboardMetadata.cleanup, { id })
            await markRuntimeReload(ctx, input.serverId, "metadata")
            return {
                queued: false,
                applied: true,
                conflict: false,
                revision: result.settings.configRevision,
                jobId: id,
                ...(mergedFromRevision !== undefined ? { mergedFromRevision } : {}),
            }
        }
        const expiresAt = Math.min(createdAt + METADATA_JOB_EXPIRY_MS, session.expiresAt)
        const id = await ctx.db.insert("dashboardMetadataJobs", {
            serverId: input.serverId,
            actorId: session.userId,
            sessionId: session._id,
            requestId: input.requestId,
            expectedConfigRevision: input.expectedConfigRevision,
            operation,
            scopeKeys,
            ...(expectedBase ? { expectedBase } : {}),
            ...(expectedFieldRevs ? { expectedFieldRevs } : {}),
            state: "queued",
            createdAt,
            expiresAt,
            cleanupAt: createdAt + 86400000,
        })
        await ctx.scheduler.runAt(expiresAt, internal.dashboardMetadata.expire, { id })
        await ctx.scheduler.runAt(createdAt + 86400000, internal.dashboardMetadata.cleanup, { id })
        await ringWork(ctx)
        return {
            queued: true,
            conflict: false,
            revision,
            jobId: id,
            ...(mergedFromRevision !== undefined ? { mergedFromRevision } : {}),
        }
    },
})

export const expire = internalMutation({
    args: { id: v.id("dashboardMetadataJobs") },
    handler: async (ctx, { id }) => {
        const row = await ctx.db.get(id)
        if (row && row.state === "queued" && row.expiresAt <= Date.now())
            await ctx.db.patch(id, {
                state: "failed",
                error: "The bot did not finish this change in time. Check that it is online and try again",
            })
    },
})
export const cleanup = internalMutation({
    args: { id: v.id("dashboardMetadataJobs") },
    handler: async (ctx, { id }) => {
        const row = await ctx.db.get(id)
        if (row && row.cleanupAt <= Date.now()) await ctx.db.delete(id)
    },
})
export const ready = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<DashboardMetadataReadyResult> => {
        const now = Date.now()
        const input = decode(DashboardReadyRequest, request)
        return {
            jobs: (
                await ctx.db
                    .query("dashboardMetadataJobs")
                    .withIndex("by_work", (q) => q.eq("serverId", input.serverId).eq("state", "queued"))
                    .filter((q) => q.gt(q.field("expiresAt"), now))
                    .take(4)
            ).map(publicDashboardMetadataJob),
        }
    },
})

export const execute = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<DashboardMetadataExecuteResult> => {
        const input = decode(DashboardMetadataExecuteRequest, request)
        const id = ctx.db.normalizeId("dashboardMetadataJobs", input.jobId),
            job = id ? await ctx.db.get(id) : null
        if (!job || job.serverId !== input.serverId || job.actorId !== input.actorId)
            fail(403, "Dashboard configuration grant mismatch")
        if (job.state !== "queued") return { job: publicDashboardMetadataJob(job), settings: null }
        const session = input.managerAuthorized === true ? await liveGrant(ctx, job) : null,
            now = Date.now()
        if (!session) {
            await ctx.db.patch(job._id, {
                state: "failed",
                error: "Manage community permission or sign-in expired. Refresh the page and try again",
            })
            return { job: publicDashboardMetadataJob((await ctx.db.get(job._id))!), settings: null }
        }
        integer(input.observedAt, Math.max(0, now - 60000), now + 60000)
        let operation = metadataConfigurationOperation(job.operation)
        const settings = publicMetadataSettings(await readMetadataSettings(ctx, job.serverId))
        if (settings.configRevision !== job.expectedConfigRevision) {
            const merge = await evaluateMetadataMerge(
                ctx,
                job.serverId,
                operation,
                job.expectedBase,
                job.expectedFieldRevs,
                job.expectedConfigRevision,
            )
            if (!merge.mergeable) {
                const conflictKeys = merge.conflicts.map((item) => item.key)
                await ctx.db.patch(job._id, {
                    state: "conflict",
                    error: "Logging configuration changed after this request was queued",
                    ...(conflictKeys.length ? { conflictKeys } : {}),
                })
                return { job: publicDashboardMetadataJob((await ctx.db.get(job._id))!), settings: null }
            }
            operation = merge.operation
        }
        const moderation = await ctx.db
            .query("moderationSettings")
            .withIndex("by_server", (q) => q.eq("serverId", job.serverId))
            .unique()
        if (moderation?.config.defcon === 1 && !metadataConfigurationCritical(operation))
            fail(403, "DEFCON restriction")
        if (input.recipientOwner !== undefined && operation.type !== "route" && operation.type !== "event-route")
            fail(400, "Unexpected metadata recipient")
        if (input.recipientOwners !== undefined && operation.type !== "routes-batch")
            fail(400, "Unexpected metadata batch recipients")
        const result = await applyMetadataConfiguration(
            ctx,
            job.serverId,
            { userId: job.actorId, name: session.userName, source: job.mcpTokenId ? "mcp" : "dashboard" },
            operation,
            input.recipientOwner,
            {
                ...(input.recipientOwners ? { recipientOwners: input.recipientOwners } : {}),
                ...(input.resolvedOwnerId ? { resolvedOwnerId: input.resolvedOwnerId } : {}),
            },
        )
        await ctx.db.patch(job._id, { state: "applied" })
        return { job: publicDashboardMetadataJob((await ctx.db.get(job._id))!), settings: result.settings }
    },
})
export const failJob = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }) => {
        const input = decode(DashboardJobFailRequest, request)
        const id = ctx.db.normalizeId("dashboardMetadataJobs", input.jobId),
            job = id ? await ctx.db.get(id) : null
        if (!job || job.serverId !== input.serverId) fail(403, "Dashboard configuration grant mismatch")
        if (job.state === "queued")
            await ctx.db.patch(job._id, {
                state: "failed",
                error:
                    input.reason ??
                    "NeonFlux could not check manager permissions or the log channel right now. Try again shortly",
            })
        return null
    },
})
