import { requireTurnstileBackend } from "./turnstile.ts"
import { DashboardPublishingContext } from "@neonflux/contracts/publishing"
import type { RolesManageResult } from "@neonflux/contracts/roles"
import { v } from "convex/values"
import { action, internalMutation } from "./_generated/server.js"
import { serviceMutation, serviceQuery } from "./serviceGuard.ts"
import { internal } from "./_generated/api.js"
import type { Doc } from "./_generated/dataModel.js"
import {
    DashboardJobFailRequest,
    DashboardJobRequest,
    DashboardPublishingReserveRequest,
    DashboardReadyRequest,
    DashboardRoleExecuteRequest,
    DashboardRoleOperation,
    type DashboardPublishingReserveResult,
    type DashboardRoleCompleteResult,
    type DashboardRoleExecuteResult,
    type DashboardRoleJob,
    type DashboardRoleReadyResult,
} from "@neonflux/contracts/dashboard"
import { liveGrant, renewedDashboardSession, verifiedManager } from "./dashboard.ts"
import { renewalIdentity } from "./dashboardProvider.ts"
import { evaluateRolesMerge, validExpectedBase } from "./configurationMerge.ts"
import {
    MAX_ACTIVE_DASHBOARD_JOBS,
    activeDashboardJobCount,
    configurationScopes,
    hasOverlappingActiveDashboardJob,
} from "./configurationScope.ts"
import { validExpectedFieldRevs } from "./configurationScopeRevisions.ts"
import { publicRolePanel, readRolesSettings } from "./rolesStore.ts"
import { applyRoleManagement, changeRoles } from "./roles.ts"
import { mappings, rolesCritical } from "./rolesDomain.ts"
import { publishingContent } from "./publishingDomain.ts"
import { canonicalJson, decode, fail, requireId, name, integer } from "./validation.ts"
import { ringWork } from "./workSignal.ts"
import type { MutationCtx } from "./_generated/server.js"
import type { FieldConflictDetail } from "../dashboard-contracts.js"
import { publicAttempt, reservePublishing } from "./publishing.ts"

const ROLE_JOB_EXPIRY_MS = 60000
const ROLE_PUBLICATION_EXPIRY_MS = 120000

export function publicDashboardRoleJob(row: Doc<"dashboardRoleJobs">): DashboardRoleJob {
    return {
        id: row._id,
        actorId: row.actorId,
        section: row.section,
        expectedRevision: row.expectedRevision,
        operation: row.operation as DashboardRoleOperation,
        state: row.state,
        createdAt: row.createdAt,
        expiresAt: row.expiresAt,
        ...(row.error ? { error: row.error } : {}),
        ...(row.conflictKeys?.length ? { conflictKeys: row.conflictKeys } : {}),
        ...(row.state === "failed" && row.result !== undefined ? { saved: true as const } : {}),
        ...(row.publication ? { publication: row.publication } : {}),
    }
}
// Each section changes only its own settings
const sectionSettings: Record<"reaction" | "autorole" | "verification", string[]> = {
    reaction: ["panelsEnabled"],
    autorole: ["autoroleEnabled", "humansOnly", "autoroleIds", "reservations"],
    verification: ["verificationEnabled", "advancedVerificationEnabled"],
}
const isWithdrawalOperation = (op: DashboardRoleOperation) =>
    op.type === "panel-retire" || op.type === "panel-delete" || op.type === "autorole-retire"

function operation(value: unknown, section: "reaction" | "autorole" | "verification"): DashboardRoleOperation {
    const op = decode(DashboardRoleOperation, value)
    if (op.type === "settings") {
        if (Object.keys(op.patch).some((key) => !sectionSettings[section].includes(key))) fail(400, "Invalid request")
        return op
    }
    if (op.type === "autorole-retire") {
        if (section !== "autorole") fail(400, "Wrong role section")
        return op
    }
    if (section === "autorole") fail(400, "Autorole has no reaction panel")
    if (op.type === "panel-create") {
        if (op.kind !== (section === "reaction" ? "reaction" : "verification")) fail(400, "Wrong panel section")
        return { ...op, name: name(op.name), mappings: mappings(op.mappings) }
    }
    return { ...op, name: name(op.name) }
}
const args = {
    sessionToken: v.string(),
    serverId: v.string(),
    section: v.union(v.literal("reaction"), v.literal("autorole"), v.literal("verification")),
    requestId: v.optional(v.string()),
    expectedRevision: v.number(),
    operation: v.any(),
    expectedBase: v.optional(v.any()),
    expectedFieldRevs: v.optional(v.any()),
    publication: v.optional(v.object({ channelId: v.string(), content: v.any(), edit: v.optional(v.literal(true)) })),
}
export type DashboardRoleQueueResult = {
    queued: boolean
    conflict: boolean
    revision: number
    jobId?: string
    mergedFromRevision?: number
    conflicts?: FieldConflictDetail[]
}

type RoleJobGrant =
    | { kind: "session"; sessionId: Doc<"dashboardSessions">["_id"]; actorId: string; expiresAt: number }
    | { kind: "mcp"; mcpTokenId: Doc<"dashboardMcpTokens">["_id"]; actorId: string; expiresAt: number }

async function queueRoleJob(
    ctx: MutationCtx,
    grant: RoleJobGrant,
    input: {
        serverId: string
        section: "reaction" | "autorole" | "verification"
        requestId?: string | undefined
        expectedRevision: number
        operation: unknown
        expectedBase?: unknown
        expectedFieldRevs?: unknown
        publication?: { channelId: string; content: unknown; edit?: true | undefined } | undefined
    },
): Promise<DashboardRoleQueueResult> {
    const op = operation(input.operation, input.section),
        roles = await readRolesSettings(ctx, input.serverId),
        revision = roles?.dashboardRevision ?? 0
    integer(input.expectedRevision, 0, Number.MAX_SAFE_INTEGER)
    const publication = input.publication
        ? (() => {
              const channelId = requireId(input.publication.channelId)
              if (op.type === "settings" || isWithdrawalOperation(op)) fail(400, "Invalid panel message")
              return {
                  channelId,
                  content: publishingContent(input.publication.content, true),
                  ...(input.publication.edit ? { edit: true as const } : {}),
              }
          })()
        : undefined
    if (input.requestId !== undefined) {
        if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(input.requestId))
            fail(400, "Invalid role configuration request")
        const existing =
            grant.kind === "session"
                ? await ctx.db
                      .query("dashboardRoleJobs")
                      .withIndex("by_request", (q) =>
                          q
                              .eq("sessionId", grant.sessionId)
                              .eq("serverId", input.serverId)
                              .eq("requestId", input.requestId),
                      )
                      .unique()
                : await ctx.db
                      .query("dashboardRoleJobs")
                      .withIndex("by_mcp_request", (q) =>
                          q
                              .eq("mcpTokenId", grant.mcpTokenId)
                              .eq("serverId", input.serverId)
                              .eq("requestId", input.requestId),
                      )
                      .unique()
        if (existing) {
            if (
                existing.section !== input.section ||
                existing.expectedRevision !== input.expectedRevision ||
                canonicalJson(existing.operation) !== canonicalJson(op) ||
                canonicalJson(existing.publication ?? null) !== canonicalJson(publication ?? null)
            )
                fail(409, "Role configuration request already used")
            return { queued: true, conflict: false, revision, jobId: existing._id }
        }
    }
    if (op.type === "settings" && op.patch.advancedVerificationEnabled === true) requireTurnstileBackend()
    const expectedBase = validExpectedBase(input.expectedBase)
    const expectedFieldRevs = validExpectedFieldRevs(input.expectedFieldRevs)
    let mergedFromRevision: number | undefined
    if (revision !== input.expectedRevision) {
        const merge = await evaluateRolesMerge(
            ctx,
            input.serverId,
            op,
            expectedBase,
            expectedFieldRevs,
            input.expectedRevision,
        )
        if (!merge.mergeable)
            return {
                queued: false,
                conflict: true,
                revision,
                ...(merge.conflicts.length ? { conflicts: merge.conflicts } : {}),
            }
        mergedFromRevision = input.expectedRevision
    }
    if (op.type === "panel-update") {
        const panel = await ctx.db
            .query("rolePanels")
            .withIndex("by_server_name", (q) => q.eq("serverId", input.serverId).eq("name", op.name))
            .unique()
        if (!panel || panel.kind !== (input.section === "reaction" ? "reaction" : "verification"))
            fail(400, "Wrong panel section")
        // The verification panel binds one message to each revision, so a second one could never be bound. A reaction
        // panel's fresh message takes a new revision
        if (
            publication &&
            panel.kind === "verification" &&
            op.patch.mappings === undefined &&
            op.patch.exclusive === undefined &&
            panel.published?.revision === panel.revision
        )
            fail(409, "This panel is already posted with these settings. Change its roles or mode first")
        // An edit changes the posted message of a panel that changes in place
        if (
            publication?.edit &&
            (!op.inPlace || !panel.published || publication.channelId !== panel.published.channelId)
        )
            fail(400, "Invalid panel message")
    }
    if (op.type === "panel-retire" || op.type === "panel-delete") {
        const panel = await ctx.db
            .query("rolePanels")
            .withIndex("by_server_name", (q) => q.eq("serverId", input.serverId).eq("name", op.name))
            .unique()
        if (!panel || panel.kind !== (input.section === "reaction" ? "reaction" : "verification"))
            fail(400, "Wrong panel section")
    }
    if (publication?.edit && op.type !== "panel-update") fail(400, "Invalid panel message")
    const now = Date.now(),
        scopeKeys = configurationScopes("roles", op)
    if (await hasOverlappingActiveDashboardJob(ctx, input.serverId, "roles", scopeKeys, now))
        fail(409, "A role configuration change is still pending")
    if ((await activeDashboardJobCount(ctx, input.serverId, "roles", now)) >= MAX_ACTIVE_DASHBOARD_JOBS)
        fail(429, "Too many pending configuration changes")
    const ttlMs = publication || isWithdrawalOperation(op) ? ROLE_PUBLICATION_EXPIRY_MS : ROLE_JOB_EXPIRY_MS,
        expiresAt = Math.min(now + ttlMs, grant.expiresAt)
    const id = await ctx.db.insert("dashboardRoleJobs", {
        serverId: input.serverId,
        actorId: grant.actorId,
        ...(grant.kind === "session" ? { sessionId: grant.sessionId } : { mcpTokenId: grant.mcpTokenId }),
        ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
        section: input.section,
        expectedRevision: input.expectedRevision,
        operation: op,
        scopeKeys,
        ...(expectedBase ? { expectedBase } : {}),
        ...(expectedFieldRevs ? { expectedFieldRevs } : {}),
        state: "queued",
        createdAt: now,
        expiresAt,
        cleanupAt: now + 86400000,
        ...(publication ? { publication } : {}),
    })
    // Expiry runs at the job's own deadline, which a shorter session or token can bring forward
    await ctx.scheduler.runAt(expiresAt, internal.dashboardRoles.expire, { id })
    await ctx.scheduler.runAt(now + 86400000, internal.dashboardRoles.cleanup, { id })
    await ringWork(ctx)
    return {
        queued: true,
        conflict: false,
        revision,
        jobId: id,
        ...(mergedFromRevision !== undefined ? { mergedFromRevision } : {}),
    }
}

export async function queueRoleJobForMcp(
    ctx: MutationCtx,
    input: {
        serverId: string
        actorId: string
        mcpTokenId: Doc<"dashboardMcpTokens">["_id"]
        tokenExpiresAt: number
        section: "reaction" | "autorole" | "verification"
        requestId: string
        expectedRevision: number
        operation: unknown
        publication?: { channelId: string; content: unknown; edit?: true | undefined } | undefined
    },
): Promise<DashboardRoleQueueResult> {
    return queueRoleJob(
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
    handler: async (ctx, { identity, ...input }): Promise<DashboardRoleQueueResult> => {
        const session = await renewedDashboardSession(ctx, input.sessionToken, input.serverId, identity)
        return queueRoleJob(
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
export const queue = action({
    args,
    handler: async (ctx, input): Promise<DashboardRoleQueueResult> => {
        const { identity } = await verifiedManager(ctx, input.sessionToken, input.serverId)
        return ctx.runMutation(internal.dashboardRoles.enqueue, {
            ...input,
            identity: { user: identity.user, servers: identity.servers },
        })
    },
})
export const expire = internalMutation({
    args: { id: v.id("dashboardRoleJobs") },
    handler: async (ctx, { id }) => {
        const row = await ctx.db.get(id)
        if (row && (row.state === "queued" || row.state === "configured") && row.expiresAt <= Date.now())
            await ctx.db.patch(id, {
                state: "failed",
                error: "The bot did not finish this change in time. Check that it is online and try again",
            })
    },
})
export const cleanup = internalMutation({
    args: { id: v.id("dashboardRoleJobs") },
    handler: async (ctx, { id }) => {
        const row = await ctx.db.get(id)
        if (row && row.cleanupAt <= Date.now()) await ctx.db.delete(id)
    },
})
export const ready = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<DashboardRoleReadyResult> => {
        const now = Date.now()
        const { serverId } = decode(DashboardReadyRequest, request)
        const rows = await ctx.db
            .query("dashboardRoleJobs")
            .withIndex("by_work", (q) => q.eq("serverId", serverId).eq("state", "queued"))
            .filter((q) => q.gt(q.field("expiresAt"), now))
            .take(4)
        const configured = await ctx.db
            .query("dashboardRoleJobs")
            .withIndex("by_work", (q) => q.eq("serverId", serverId).eq("state", "configured"))
            .filter((q) => q.gt(q.field("expiresAt"), now))
            .take(4)
        return {
            jobs: [...rows, ...configured]
                .sort((a, b) => a.createdAt - b.createdAt)
                .slice(0, 4)
                .map(publicDashboardRoleJob),
        }
    },
})
export const execute = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<DashboardRoleExecuteResult> => {
        const input = decode(DashboardRoleExecuteRequest, request)
        const id = ctx.db.normalizeId("dashboardRoleJobs", input.jobId),
            job = id ? await ctx.db.get(id) : null
        if (!job || job.serverId !== input.serverId || job.actorId !== input.actorId)
            fail(403, "Dashboard grant mismatch")
        if (job.state !== "queued") return { job: publicDashboardRoleJob(job), result: job.result ?? null }
        const grant = input.managerAuthorized === true ? await liveGrant(ctx, job) : null,
            now = Date.now(),
            state = await readRolesSettings(ctx, job.serverId)
        if (!grant) {
            await ctx.db.patch(job._id, {
                state: "failed",
                error: "Manage community permission or sign-in expired. Refresh the page and try again",
            })
            return { job: publicDashboardRoleJob((await ctx.db.get(job._id))!), result: null }
        }
        integer(input.observedAt, now - 60000, now + 1000)
        const jobOp = job.operation as DashboardRoleOperation
        if ((state?.dashboardRevision ?? 0) !== job.expectedRevision) {
            const merge = await evaluateRolesMerge(
                ctx,
                job.serverId,
                jobOp,
                job.expectedBase,
                job.expectedFieldRevs,
                job.expectedRevision,
            )
            if (!merge.mergeable) {
                const conflictKeys = merge.conflicts.map((item) => item.key)
                await ctx.db.patch(job._id, {
                    state: "conflict",
                    error: "Role configuration changed after this request was queued",
                    ...(conflictKeys.length ? { conflictKeys } : {}),
                })
                return { job: publicDashboardRoleJob((await ctx.db.get(job._id))!), result: null }
            }
        }
        const moderation = await ctx.db
            .query("moderationSettings")
            .withIndex("by_server", (q) => q.eq("serverId", job.serverId))
            .unique()
        if (moderation?.config.defcon === 1 && !rolesCritical(jobOp)) fail(403, "DEFCON restriction")
        if (isWithdrawalOperation(jobOp)) {
            if (input.adminAuthorized !== true) fail(403, "Owner or Administrator permission required")
            await ctx.db.patch(job._id, { state: "configured" })
            return { job: publicDashboardRoleJob((await ctx.db.get(job._id))!), result: null }
        }
        const result = await changeRoles(
            ctx,
            { serverId: job.serverId, jobId: job._id },
            { userId: job.actorId, name: grant.userName, source: job.mcpTokenId ? "mcp" : "dashboard" },
            { ...(job.operation as Record<string, unknown>), roles: input.roles },
            now,
        )
        await ctx.db.patch(job._id, { state: job.publication ? "configured" : "applied", result })
        return { job: publicDashboardRoleJob((await ctx.db.get(job._id))!), result }
    },
})
export const failJob = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }) => {
        const input = decode(DashboardJobFailRequest, request),
            id = ctx.db.normalizeId("dashboardRoleJobs", input.jobId),
            job = id ? await ctx.db.get(id) : null
        if (!job || job.serverId !== input.serverId) fail(403, "Dashboard grant mismatch")
        if (job.state === "queued" || job.state === "configured")
            await ctx.db.patch(job._id, {
                state: "failed",
                error: job.attemptId
                    ? "NeonFlux could not confirm whether the panel posted. Check the channel before trying again"
                    : job.state === "configured" && job.publication
                      ? `The panel was not published${input.reason ? `: ${input.reason}` : ""}. Publish it from the panel's own form`
                      : (input.reason ??
                        "NeonFlux could not check the role or channel permissions right now. Try again shortly"),
            })
        return null
    },
})

async function publicationJob(ctx: MutationCtx, serverId: string, jobId: string) {
    const id = ctx.db.normalizeId("dashboardRoleJobs", jobId),
        job = id ? await ctx.db.get(id) : null
    if (!job || job.serverId !== serverId || !job.publication || job.state !== "configured")
        fail(409, "Dashboard panel job changed")
    if (!(await liveGrant(ctx, job))) fail(403, "Dashboard permission grant expired")
    // The exact panel revision below fences publication, so unrelated role settings edits do not fail it
    const result = job.result as { type?: string; panel?: { name: string; revision: number } }
    if (result.type !== "panel" || !result.panel) fail(409, "Dashboard panel configuration missing")
    const panel = await ctx.db
        .query("rolePanels")
        .withIndex("by_server_name", (q) => q.eq("serverId", serverId).eq("name", result.panel!.name))
        .unique()
    if (!panel || panel.revision !== result.panel.revision || panel.withdrawing || !panel.mappings.length)
        fail(409, "Dashboard panel configuration changed")
    const moderation = await ctx.db
        .query("moderationSettings")
        .withIndex("by_server", (q) => q.eq("serverId", serverId))
        .unique()
    if (moderation?.config.defcon === 1) fail(403, "Sending messages is paused while DEFCON 1 is active")
    return { job, panel }
}
export async function dashboardPublishingFence(ctx: MutationCtx, attempt: Doc<"publishingAttempts">, value: unknown) {
    const input = decode(DashboardPublishingContext, value)
    if (
        attempt.source?.type !== "dashboard-role" ||
        input.jobId !== attempt.source.jobId ||
        input.actorId !== attempt.actorId ||
        input.botId !== attempt.botId ||
        input.channelId !== attempt.channelId ||
        input.managerAuthorized !== true
    )
        fail(403, "Dashboard publishing grant mismatch")
    integer(input.observedAt, Date.now() - 60000, Date.now() + 1000)
    const { job, panel } = await publicationJob(ctx, attempt.serverId, input.jobId)
    if (
        job.attemptId !== attempt._id ||
        job.publication?.channelId !== attempt.channelId ||
        job.actorId !== attempt.actorId ||
        panel.revision !== job.panelRevision
    )
        fail(409, "Dashboard publishing binding changed")
}
export const reserve = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<DashboardPublishingReserveResult> => {
        const input = decode(DashboardPublishingReserveRequest, request)
        const { job, panel } = await publicationJob(ctx, input.serverId, input.jobId)
        if (
            job.actorId !== input.actorId ||
            job.publication?.channelId !== input.channelId ||
            input.managerAuthorized !== true
        )
            fail(403, "Dashboard publishing grant mismatch")
        integer(input.observedAt, Date.now() - 60000, Date.now() + 1000)
        if (job.attemptId) {
            const attempt = await ctx.db.get(job.attemptId)
            if (!attempt) fail(503, "Dashboard publication missing")
            // A previously reserved publication is never replayed by this worker
            return { grant: null, attempt: publicAttempt(attempt) }
        }
        const existing = job.publication?.edit
            ? await ctx.db
                  .query("publishingPosts")
                  .withIndex("by_server_post", (q) =>
                      q.eq("serverId", job.serverId).eq("postNo", panel.published?.postNo ?? 0),
                  )
                  .unique()
            : undefined
        if (existing === null || (existing && existing.messageId !== panel.published?.messageId))
            fail(409, "Panel message changed")
        const reserved = await reservePublishing(ctx, {
            serverId: job.serverId,
            actorId: job.actorId,
            botId: input.botId,
            channelId: job.publication!.channelId,
            sourceId: `dashboard_${job._id}`,
            source: { type: "dashboard-role", jobId: job._id, createdAt: job.createdAt },
            provenance: {
                type: "dashboard-role",
                jobId: job._id,
                panelName: panel.name,
                panelRevision: panel.revision,
            },
            content: job.publication!.content,
            ...(existing ? { existing } : {}),
        })
        await ctx.db.patch(job._id, {
            attemptId: ctx.db.normalizeId("publishingAttempts", reserved.grant.attemptId)!,
            postNo: reserved.grant.postNo,
            panelRevision: panel.revision,
        })
        return { grant: reserved.grant, attempt: null }
    },
})
export const complete = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<DashboardRoleCompleteResult> => {
        const input = decode(DashboardJobRequest, request),
            id = ctx.db.normalizeId("dashboardRoleJobs", input.jobId),
            job = id ? await ctx.db.get(id) : null
        if (!job || job.serverId !== input.serverId) fail(409, "Dashboard panel job changed")
        const jobOp = job.operation as DashboardRoleOperation
        if (isWithdrawalOperation(jobOp)) {
            if (job.state === "applied") return { job: publicDashboardRoleJob(job) }
            if (job.state !== "configured") fail(409, "Dashboard role withdrawal job changed")
            await ctx.db.patch(job._id, { state: "applied" })
            return { job: publicDashboardRoleJob((await ctx.db.get(job._id))!) }
        }
        if (!job.attemptId) fail(409, "Dashboard panel job changed")
        const attempt = await ctx.db.get(job.attemptId)
        if (!attempt || attempt.source?.type !== "dashboard-role" || attempt.source.jobId !== job._id)
            fail(409, "Dashboard publication changed")
        if (attempt.outcome === "pending") return { job: publicDashboardRoleJob(job) }
        if (job.state === "applied") return { job: publicDashboardRoleJob(job), result: job.result }
        if (attempt.outcome !== "sent") {
            await ctx.db.patch(job._id, {
                state: "failed",
                error:
                    attempt.outcome === "uncertain"
                        ? "NeonFlux could not confirm whether the panel posted and will not send it again"
                        : "The panel message could not be sent",
            })
            return { job: publicDashboardRoleJob((await ctx.db.get(job._id))!) }
        }
        const result = job.result as { panel: { name: string; revision: number } }
        // An edited message stays bound, and its new text became the panel's posted text when the edit was confirmed
        if (job.publication?.edit) {
            const edited = await ctx.db
                .query("rolePanels")
                .withIndex("by_server_name", (q) => q.eq("serverId", job.serverId).eq("name", result.panel.name))
                .unique()
            const done: RolesManageResult | undefined = edited
                ? { duplicate: false, type: "panel", panel: publicRolePanel(edited) }
                : undefined
            await ctx.db.patch(job._id, { state: "applied", result: done ?? job.result })
            return { job: publicDashboardRoleJob((await ctx.db.get(job._id))!), ...(done ? { result: done } : {}) }
        }
        // A delivered panel always binds when its panel revision is unchanged, unrelated settings edits do not strand it
        const panel = await ctx.db
            .query("rolePanels")
            .withIndex("by_server_name", (q) => q.eq("serverId", job.serverId).eq("name", result.panel.name))
            .unique()
        if (!panel || panel.revision !== result.panel.revision || panel.withdrawing) {
            await ctx.db.patch(job._id, {
                state: "conflict",
                error: "The panel message posted, but the panel settings changed before it could be linked",
            })
            return { job: publicDashboardRoleJob((await ctx.db.get(job._id))!) }
        }
        const bound = await applyRoleManagement(
            ctx,
            { serverId: job.serverId, jobId: job._id, phase: "bind" },
            {
                type: "panel-bind",
                name: result.panel.name,
                expectedRevision: result.panel.revision,
                postNo: job.postNo,
                expectedPostGeneration: attempt.generation,
            },
            Date.now(),
        )
        await ctx.db.patch(job._id, { state: "applied", result: bound })
        return { job: publicDashboardRoleJob((await ctx.db.get(job._id))!), result: bound }
    },
})
