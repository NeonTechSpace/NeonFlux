import { DashboardPublishingContext } from "@neonflux/contracts/publishing"
import { v } from "convex/values"
import { action, internalMutation } from "./_generated/server.js"
import { serviceMutation, serviceQuery } from "./serviceGuard.ts"
import type { MutationCtx } from "./_generated/server.js"
import type { Doc } from "./_generated/dataModel.js"
import { internal } from "./_generated/api.js"
import {
    DashboardJobFailRequest,
    DashboardPublishingReserveRequest,
    DashboardReadyRequest,
    type DashboardMessageCompleteResult,
    type DashboardMessageJob,
    type DashboardMessageReadyResult,
    type DashboardPublishingReserveResult,
} from "@neonflux/contracts/dashboard"
import { recordAudit } from "./auditLog.ts"
import { liveGrant, recordCreatorCheck, renewedDashboardSession, verifiedManager } from "./dashboard.ts"
import { renewalIdentity } from "./dashboardProvider.ts"
import { publishingContent } from "./publishingDomain.ts"
import { reservePublishing, publicAttempt, age } from "./publishing.ts"
import { canonicalJson, decode, fail, requireId, integer } from "./validation.ts"
import { ringWork } from "./workSignal.ts"

export function publicDashboardMessageJob(row: Doc<"dashboardMessageJobs">): DashboardMessageJob {
    return {
        id: row._id,
        actorId: row.actorId,
        channelId: row.channelId,
        content: row.content,
        state: row.state,
        createdAt: row.createdAt,
        expiresAt: row.expiresAt,
        ...(row.error ? { error: row.error } : {}),
        ...(row.messageId ? { messageId: row.messageId } : {}),
    }
}
const args = {
    sessionToken: v.string(),
    serverId: v.string(),
    requestId: v.string(),
    channelId: v.string(),
    content: v.any(),
}
export const queue = action({
    args,
    handler: async (ctx, input): Promise<{ jobId: string }> => {
        const { identity } = await verifiedManager(ctx, input.sessionToken, input.serverId)
        return ctx.runMutation(internal.dashboardMessages.enqueue, {
            ...input,
            identity: { user: identity.user, servers: identity.servers },
        })
    },
})
type MessageJobGrant =
    | { kind: "session"; sessionId: Doc<"dashboardSessions">["_id"]; actorId: string; expiresAt: number }
    | { kind: "mcp"; mcpTokenId: Doc<"dashboardMcpTokens">["_id"]; actorId: string; expiresAt: number }

async function queueMessageJob(
    ctx: MutationCtx,
    grant: MessageJobGrant,
    input: { serverId: string; requestId: string; channelId: string; content: unknown },
): Promise<{ jobId: string }> {
    const content = publishingContent(input.content, true),
        channelId = requireId(input.channelId)
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(input.requestId))
        fail(400, "Invalid message request")
    const previous =
        grant.kind === "session"
            ? await ctx.db
                  .query("dashboardMessageJobs")
                  .withIndex("by_request", (q) =>
                      q
                          .eq("sessionId", grant.sessionId)
                          .eq("serverId", input.serverId)
                          .eq("requestId", input.requestId),
                  )
                  .unique()
            : await ctx.db
                  .query("dashboardMessageJobs")
                  .withIndex("by_mcp_request", (q) =>
                      q
                          .eq("mcpTokenId", grant.mcpTokenId)
                          .eq("serverId", input.serverId)
                          .eq("requestId", input.requestId),
                  )
                  .unique()
    if (previous) {
        if (previous.channelId !== channelId || canonicalJson(previous.content) !== canonicalJson(content))
            fail(409, "Message request already used")
        return { jobId: previous._id }
    }
    await policy(ctx, input.serverId)
    const pending = await ctx.db
        .query("dashboardMessageJobs")
        .withIndex("by_work", (q) => q.eq("serverId", input.serverId).eq("state", "queued"))
        .take(MESSAGES_WAITING)
    const reserved = await ctx.db
        .query("dashboardMessageJobs")
        .withIndex("by_work", (q) => q.eq("serverId", input.serverId).eq("state", "reserved"))
        .take(MESSAGES_WAITING)
    if (pending.length + reserved.length >= MESSAGES_WAITING)
        fail(429, `${MESSAGES_WAITING} messages are already waiting to send. Try again when they finish`)
    const now = Date.now(),
        expiresAt = Math.min(now + 120000, grant.expiresAt)
    const id = await ctx.db.insert("dashboardMessageJobs", {
        serverId: input.serverId,
        actorId: grant.actorId,
        ...(grant.kind === "session" ? { sessionId: grant.sessionId } : { mcpTokenId: grant.mcpTokenId }),
        requestId: input.requestId,
        channelId,
        content,
        state: "queued",
        createdAt: now,
        expiresAt,
        cleanupAt: now + 86400000,
    })
    await ctx.scheduler.runAt(expiresAt + 10000, internal.dashboardMessages.expire, { id })
    await ctx.scheduler.runAt(now + 86400000, internal.dashboardMessages.cleanup, { id })
    await ringWork(ctx)
    return { jobId: id }
}

export async function queueMessageJobForMcp(
    ctx: MutationCtx,
    input: {
        serverId: string
        actorId: string
        mcpTokenId: Doc<"dashboardMcpTokens">["_id"]
        tokenExpiresAt: number
        requestId: string
        channelId: string
        content: unknown
    },
): Promise<{ jobId: string }> {
    return queueMessageJob(
        ctx,
        {
            kind: "mcp",
            mcpTokenId: input.mcpTokenId,
            actorId: input.actorId,
            expiresAt: input.tokenExpiresAt,
        },
        input,
    )
}

export const enqueue = internalMutation({
    args: { ...args, identity: renewalIdentity },
    handler: async (ctx, { identity, ...input }): Promise<{ jobId: string }> => {
        const session = await renewedDashboardSession(ctx, input.sessionToken, input.serverId, identity)
        return queueMessageJob(
            ctx,
            {
                kind: "session",
                sessionId: session._id,
                actorId: session.userId,
                expiresAt: session.expiresAt,
            },
            input,
        )
    },
})
/** Messages of one server that may wait for the bot at once */
const MESSAGES_WAITING = 10
async function policy(ctx: MutationCtx, serverId: string) {
    const moderation = await ctx.db
        .query("moderationSettings")
        .withIndex("by_server", (q) => q.eq("serverId", serverId))
        .unique()
    if (moderation?.config.defcon === 1) fail(403, "Sending messages is paused while DEFCON 1 is active")
}
async function boundJob(ctx: MutationCtx, serverId: string, jobId: string) {
    const id = ctx.db.normalizeId("dashboardMessageJobs", jobId),
        job = id ? await ctx.db.get(id) : null
    if (!job || job.serverId !== serverId) fail(403, "Dashboard message grant mismatch")
    return job
}
async function liveJob(ctx: MutationCtx, serverId: string, jobId: string) {
    const job = await boundJob(ctx, serverId, jobId)
    if (!(await liveGrant(ctx, job))) fail(403, "Dashboard permission grant expired")
    await policy(ctx, serverId)
    return job
}
function nativeContext(value: unknown) {
    const input = decode(DashboardPublishingContext, value)
    if (!input.managerAuthorized) fail(403, "Manage community permission required")
    integer(input.observedAt, Date.now() - 60000, Date.now() + 60000)
    return input
}
export async function dashboardMessagePublishingFence(
    ctx: MutationCtx,
    attempt: Doc<"publishingAttempts">,
    value: unknown,
) {
    const input = nativeContext(value)
    if (
        attempt.source?.type !== "dashboard-message" ||
        input.jobId !== attempt.source.jobId ||
        input.actorId !== attempt.actorId ||
        input.botId !== attempt.botId ||
        input.channelId !== attempt.channelId
    )
        fail(403, "Dashboard publishing grant mismatch")
    const job = await liveJob(ctx, attempt.serverId, input.jobId)
    if (
        job.state !== "reserved" ||
        job.attemptId !== attempt._id ||
        job.actorId !== attempt.actorId ||
        job.channelId !== attempt.channelId
    )
        fail(409, "Dashboard publishing binding changed")
}
export const ready = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<DashboardMessageReadyResult> => {
        const now = Date.now()
        const { serverId } = decode(DashboardReadyRequest, request)
        const queued = await ctx.db
            .query("dashboardMessageJobs")
            .withIndex("by_work", (q) => q.eq("serverId", serverId).eq("state", "queued"))
            .filter((q) => q.gt(q.field("expiresAt"), now))
            .take(4)
        const reserved = await ctx.db
            .query("dashboardMessageJobs")
            .withIndex("by_work", (q) => q.eq("serverId", serverId).eq("state", "reserved"))
            .filter((q) => q.gt(q.field("expiresAt"), now))
            .take(4)
        return {
            jobs: [...queued, ...reserved]
                .sort((a, b) => a.createdAt - b.createdAt)
                .slice(0, 4)
                .map(publicDashboardMessageJob),
        }
    },
})
export const reserve = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<DashboardPublishingReserveResult> => {
        const { serverId, ...context } = decode(DashboardPublishingReserveRequest, request),
            input = nativeContext(context)
        const job = await liveJob(ctx, serverId, input.jobId)
        if (job.actorId !== input.actorId || job.channelId !== input.channelId)
            fail(403, "Dashboard publishing grant mismatch")
        if (job.attemptId) {
            const attempt = await ctx.db.get(job.attemptId)
            if (!attempt) fail(503, "Dashboard publication missing")
            return { grant: null, attempt: publicAttempt(attempt) }
        }
        if (job.state !== "queued") fail(409, "Dashboard message job changed")
        await recordCreatorCheck(ctx, job.mcpTokenId, true)
        const reserved = await reservePublishing(ctx, {
            serverId,
            actorId: job.actorId,
            botId: input.botId,
            channelId: job.channelId,
            sourceId: `dashboard_message_${job._id}`,
            source: { type: "dashboard-message", jobId: job._id, createdAt: job.createdAt },
            provenance: { type: "dashboard-message", jobId: job._id },
            content: job.content,
            expiresAt: job.expiresAt,
        })
        await ctx.db.patch(job._id, {
            state: "reserved",
            attemptId: ctx.db.normalizeId("publishingAttempts", reserved.grant.attemptId)!,
        })
        return { grant: reserved.grant, attempt: null }
    },
})
async function completeJob(
    ctx: MutationCtx,
    job: Doc<"dashboardMessageJobs">,
    reason?: string,
): Promise<DashboardMessageCompleteResult> {
    if (job.attemptId && job.state === "reserved") {
        let attempt = await ctx.db.get(job.attemptId)
        if (!attempt || attempt.source?.type !== "dashboard-message" || attempt.source.jobId !== job._id)
            fail(409, "Dashboard publication changed")
        if (attempt.outcome === "pending") {
            await age(ctx, attempt, Date.now())
            attempt = (await ctx.db.get(attempt._id))!
        }
        if (attempt.outcome !== "pending") {
            await ctx.db.patch(job._id, {
                state: attempt.outcome,
                ...(attempt.messageId ? { messageId: attempt.messageId } : {}),
                ...(attempt.outcome === "sent"
                    ? {}
                    : {
                          error:
                              attempt.outcome === "uncertain"
                                  ? `NeonFlux could not confirm whether the message sent and will not send it again${reason ? `. ${reason}` : ""}`
                                  : (reason ?? "The message could not be sent"),
                      }),
            })
            if (attempt.outcome === "sent") {
                let actorName: string | undefined
                if (job.mcpTokenId) {
                    const token = await ctx.db.get(job.mcpTokenId)
                    if (token) actorName = `${token.createdByUserName} (AI access: ${token.name})`
                } else if (job.sessionId) {
                    const session = await ctx.db.get(job.sessionId)
                    actorName = session?.userName
                }
                await recordAudit(
                    ctx,
                    job.serverId,
                    {
                        userId: job.actorId,
                        ...(actorName ? { name: actorName } : {}),
                        source: job.mcpTokenId ? "mcp" : "dashboard",
                    },
                    {
                        kind: "setting",
                        feature: "publishing",
                        setting: "dashboard-message",
                        summary: `Sent ${job.mcpTokenId ? "MCP" : "dashboard"} message to <#${job.channelId}> · Request ${job._id}`,
                    },
                )
            }
        }
    }
    return { job: publicDashboardMessageJob((await ctx.db.get(job._id))!) }
}
export const complete = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }) => {
        const input = decode(DashboardJobFailRequest, request)
        return completeJob(ctx, await boundJob(ctx, input.serverId, input.jobId), input.reason)
    },
})
export const failJob = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }) => {
        const input = decode(DashboardJobFailRequest, request),
            job = await boundJob(ctx, input.serverId, input.jobId)
        if (job.state === "queued")
            await ctx.db.patch(job._id, {
                state: "failed",
                error:
                    input.reason ?? "NeonFlux could not check channel posting permissions right now. Try again shortly",
            })
        else if (job.state === "reserved") await completeJob(ctx, job)
        return null
    },
})
export const expire = internalMutation({
    args: { id: v.id("dashboardMessageJobs") },
    handler: async (ctx, { id }) => {
        const job = await ctx.db.get(id)
        if (!job || job.expiresAt > Date.now()) return
        if (job.state === "queued")
            await ctx.db.patch(id, {
                state: "failed",
                error: "The bot did not send this message in time. Check that it is online and try again",
            })
        else if (job.state === "reserved") await completeJob(ctx, job)
    },
})
export const cleanup = internalMutation({
    args: { id: v.id("dashboardMessageJobs") },
    handler: async (ctx, { id }) => {
        const job = await ctx.db.get(id)
        if (job && job.cleanupAt <= Date.now()) await ctx.db.delete(id)
    },
})
