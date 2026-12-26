import { ConvexError, v } from "convex/values"
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server.js"
import { serverPrefix } from "./generalSettings.ts"
import { internal } from "./_generated/api.js"
import type { Doc } from "./_generated/dataModel.js"
import {
    PrivateAccessReadyRequest,
    PrivateAccessRecordRequest,
    PrivateDataActionOperation,
    PrivateDataExecuteRequest,
    type PrivateAccessReady,
    type PrivateAccessRecordResult,
    type PrivateDataActionJob,
    type PrivateDataExecuteResult,
} from "@neonflux/contracts/private-data"
import type { Appeal } from "@neonflux/contracts/appeal"
import type { ModerationActionGrant } from "@neonflux/contracts/moderation"
import type {
    DashboardPrivateAccess,
    DashboardPrivateActionQueueResult,
    DashboardPrivateData,
    DashboardPrivateResult,
    DashboardPrivateView,
    DashboardTimelineUnmaskedCase,
} from "../dashboard-contracts.js"
import { antiNukeIncidentPage } from "./antiNuke.ts"
import { applyAppealDecision } from "./appeals.ts"
import { recordAudit } from "./auditLog.ts"
import { livePrivateGrant, privateSession } from "./dashboard.ts"
import { serviceMutation, serviceQuery } from "./serviceGuard.ts"
import { privateDataRole } from "./memberAccess.ts"
import { applyCaseErase, applyCaseReasonOrVoid } from "./moderation.ts"
import { actor, authorize } from "./moderationDomain.ts"
import {
    caseByNo,
    config,
    correctionPage,
    publicAppeal,
    publicCase,
    state as moderationState,
} from "./moderationStore.ts"
import { canonicalJson, decode, fail, integer, requireId } from "./validation.ts"
import { ringWork } from "./workSignal.ts"

// Private cases, appeals and member history on the website. Only the server owner and members holding the server's private data role
// may view them, and Administrator alone is not enough. Every view needs a live check that the bot answers with its own fresh Fluxer
// read, never with the viewer's sign-in. A passed check serves views for a short window, and every view that returns data is recorded
// in the audit log with its kind and subject member, never its content

/** How long the bot has to answer an access check (leaves headroom past Convex's 60-second socket inactivity timeout plus 30-second fallback polling) */
export const PRIVATE_CHECK_MS = 120000
/** How long a passed check serves views, so paging needs no check per page. A removed role stops access at the next check */
export const PRIVATE_ACCESS_MS = 120000
/** A new check waits this long after the previous one, so a refused viewer cannot keep the bot reading Fluxer */
export const PRIVATE_CHECK_INTERVAL_MS = 10000
const PRIVATE_PAGE_SIZE = 25
const CHECKS_PER_PASS = 10
const ACTIONS_PER_PASS = 4
const PRIVATE_ACTION_MS = 120000
const PRIVATE_ACTION_RETENTION_MS = 86400000
/** A member's actions in a minute, and how many of them may wait for the bot at once, so several appeals can be answered in a row */
const PRIVATE_ACTION_RATE = 30
const PRIVATE_ACTION_PENDING = 10
const PRIVATE_ACTION_QUEUE = 200

const readCheck = (ctx: Pick<QueryCtx, "db">, serverId: string, userId: string) =>
    ctx.db
        .query("dashboardPrivateAccessJobs")
        .withIndex("by_member", (q) => q.eq("serverId", serverId).eq("userId", userId))
        .unique()

function publicPrivateActionJob(row: Doc<"dashboardConfigurationJobs">): PrivateDataActionJob {
    return {
        id: row._id,
        actorId: row.actorId,
        operation: row.operation as PrivateDataActionOperation,
        state: row.state === "queued" || row.state === "applied" ? row.state : "failed",
        createdAt: row.createdAt,
        expiresAt: row.expiresAt,
        ...(row.error ? { error: row.error } : {}),
    }
}

function privateActionSummary(op: PrivateDataActionOperation): string {
    switch (op.type) {
        case "case-reason":
            return `Updated reason on case #${op.caseNo}`
        case "case-void":
            return `Voided case #${op.caseNo}`
        case "case-erase":
            return `Erased text of case #${op.caseNo}`
        case "appeal-approve":
            return `Approved appeal #${op.appealNo}`
        case "appeal-reject":
            return `Rejected appeal #${op.appealNo}`
    }
}

const sessionArgs = { sessionToken: v.string(), serverId: v.string() }
export const access = query({
    args: sessionArgs,
    handler: async (ctx, { sessionToken, serverId }): Promise<DashboardPrivateAccess> => {
        const session = await privateSession(ctx, sessionToken, serverId),
            row = await readCheck(ctx, serverId, session.userId),
            configuredRoleId = await privateDataRole(ctx, serverId),
            validRow =
                row && (row.state !== "passed" || (row.privateDataRoleId ?? null) === configuredRoleId) ? row : null,
            actionRows = await ctx.db
                .query("dashboardConfigurationJobs")
                .withIndex("by_family_actor", (q) =>
                    q.eq("serverId", serverId).eq("family", "private-action").eq("actorId", session.userId),
                )
                .order("desc")
                .take(2 * PRIVATE_ACTION_PENDING)
        return {
            serverId,
            roleConfigured: configuredRoleId !== null,
            prefix: await serverPrefix(ctx, serverId),
            check: validRow
                ? {
                      state: validRow.state,
                      requestedAt: validRow.createdAt,
                      ...(validRow.checkedAt !== undefined ? { checkedAt: validRow.checkedAt } : {}),
                      ...(validRow.state === "passed"
                          ? {
                                validUntil: validRow.checkedAt! + PRIVATE_ACCESS_MS,
                                ...(validRow.owner === true ? { owner: true } : {}),
                            }
                          : {}),
                  }
                : null,
            ...(actionRows.length ? { actions: actionRows.map(publicPrivateActionJob) } : {}),
        }
    },
})

const before = (value: number | undefined) =>
    value === undefined ? Number.MAX_SAFE_INTEGER : integer(value, 1, Number.MAX_SAFE_INTEGER)
const after = (value: number | undefined) => (value === undefined ? 0 : integer(value, 1, Number.MAX_SAFE_INTEGER))
async function readPrivateData(
    ctx: MutationCtx,
    serverId: string,
    view: DashboardPrivateView,
): Promise<DashboardPrivateData> {
    const cases = (rows: Array<Parameters<typeof publicCase>[0]>) => ({
        cases: rows.slice(0, PRIVATE_PAGE_SIZE).map(publicCase),
        ...(rows.length > PRIVATE_PAGE_SIZE ? { nextBeforeCaseNo: rows[PRIVATE_PAGE_SIZE - 1]!.caseNo } : {}),
    })
    switch (view.type) {
        case "cases":
            return {
                type: "cases",
                ...cases(
                    await ctx.db
                        .query("moderationCases")
                        .withIndex("by_server_case", (q) =>
                            q.eq("serverId", serverId).lt("caseNo", before(view.beforeCaseNo)),
                        )
                        .order("desc")
                        .take(PRIVATE_PAGE_SIZE + 1),
                ),
            }
        case "case": {
            const row = await caseByNo(ctx, serverId, integer(view.caseNo, 1, Number.MAX_SAFE_INTEGER))
            // Only the case's member may appeal it, at most 20 times
            const appeals = await ctx.db
                .query("moderationAppeals")
                .withIndex("by_case_user", (q) => q.eq("serverId", serverId).eq("caseNo", row.caseNo))
                .take(21)
            const page = await correctionPage(ctx, row, view.correctionsAfter, PRIVATE_PAGE_SIZE)
            return {
                type: "case",
                case: publicCase(row),
                corrections: page.corrections,
                ...(page.nextAfter !== undefined ? { nextCorrectionsAfter: page.nextAfter } : {}),
                appeals: appeals.sort((a, b) => b.appealNo - a.appealNo).map(publicAppeal),
            }
        }
        case "appeals": {
            const rows = await ctx.db
                .query("moderationAppeals")
                .withIndex("by_server_appeal", (q) =>
                    q.eq("serverId", serverId).lt("appealNo", before(view.beforeAppealNo)),
                )
                .order("desc")
                .take(PRIVATE_PAGE_SIZE + 1)
            return {
                type: "appeals",
                appeals: rows.slice(0, PRIVATE_PAGE_SIZE).map(publicAppeal),
                ...(rows.length > PRIVATE_PAGE_SIZE
                    ? { nextBeforeAppealNo: rows[PRIVATE_PAGE_SIZE - 1]!.appealNo }
                    : {}),
            }
        }
        case "open-appeals": {
            const rows = await ctx.db
                .query("moderationAppeals")
                .withIndex("by_server_status", (q) =>
                    q.eq("serverId", serverId).eq("status", "open").gt("appealNo", after(view.afterAppealNo)),
                )
                .order("asc")
                .take(PRIVATE_PAGE_SIZE + 1)
            return {
                type: "open-appeals",
                appeals: rows.slice(0, PRIVATE_PAGE_SIZE).map(publicAppeal),
                ...(rows.length > PRIVATE_PAGE_SIZE
                    ? { nextAfterAppealNo: rows[PRIVATE_PAGE_SIZE - 1]!.appealNo }
                    : {}),
            }
        }
        case "incidents":
            return {
                type: "incidents",
                ...(await antiNukeIncidentPage(ctx, serverId, before(view.beforeIncidentNo), PRIVATE_PAGE_SIZE)),
            }
        case "history": {
            const userId = requireId(view.userId)
            const rows = await ctx.db
                .query("moderationCases")
                .withIndex("by_server_user", (q) =>
                    q.eq("serverId", serverId).eq("targetId", userId).lt("caseNo", before(view.beforeCaseNo)),
                )
                .order("desc")
                .take(PRIVATE_PAGE_SIZE + 1)
            const appeals = await ctx.db
                .query("moderationAppeals")
                .withIndex("by_server_user", (q) => q.eq("serverId", serverId).eq("userId", userId))
                .order("desc")
                .take(PRIVATE_PAGE_SIZE)
            return { type: "history", userId, ...cases(rows), appeals: appeals.map(publicAppeal) }
        }
        case "timeline-unmask": {
            const unique = validateTimelineCaseNos(view.caseNos)
            const unmasked: Record<string, DashboardTimelineUnmaskedCase> = {}
            for (const caseNo of unique) {
                const row = await ctx.db
                    .query("moderationCases")
                    .withIndex("by_server_case", (q) => q.eq("serverId", serverId).eq("caseNo", caseNo))
                    .unique()
                if (!row) continue
                const durationSeconds =
                    row.grant && "durationSeconds" in row.grant && typeof row.grant.durationSeconds === "number"
                        ? row.grant.durationSeconds
                        : undefined
                unmasked[String(row.caseNo)] = {
                    caseNo: row.caseNo,
                    ...(row.targetId ? { targetId: row.targetId } : {}),
                    reason: row.erased ? "[Erased by owner]" : row.reason,
                    ...(row.ruleName && !row.erased ? { ruleName: row.ruleName } : {}),
                    ...(durationSeconds !== undefined ? { durationSeconds } : {}),
                    correctionCount: row.correctionCount,
                    erased: row.erased,
                    voided: row.voided,
                }
            }
            return { type: "timeline-unmask", cases: unmasked }
        }
    }
}
// What the audit log keeps of a view: its kind, never the private content or member ID
function viewed(view: DashboardPrivateView, data: DashboardPrivateData) {
    switch (data.type) {
        case "cases":
            return {
                setting: "Cases list",
                summary:
                    view.type === "cases" && view.beforeCaseNo
                        ? `Cases before case ${view.beforeCaseNo}`
                        : "Newest cases",
            }
        case "case":
            return {
                setting: `Case ${data.case.caseNo}`,
                summary: "Viewed case details",
            }
        case "appeals":
            return {
                setting: "Appeals list",
                summary:
                    view.type === "appeals" && view.beforeAppealNo
                        ? `Appeals before appeal ${view.beforeAppealNo}`
                        : "Newest appeals",
            }
        case "open-appeals":
            return {
                setting: "Waiting appeals",
                summary:
                    view.type === "open-appeals" && view.afterAppealNo
                        ? `Waiting appeals after appeal ${view.afterAppealNo}`
                        : "Oldest waiting appeals",
            }
        case "incidents":
            return {
                setting: "Anti-nuke incidents",
                summary:
                    view.type === "incidents" && view.beforeIncidentNo
                        ? `Incidents before incident ${view.beforeIncidentNo}`
                        : "Newest incidents",
            }
        case "history":
            return { setting: "Member history", summary: "Viewed member history" }
        case "timeline-unmask": {
            const count = Object.keys(data.cases).length
            return {
                setting: "Timeline unmask",
                summary: `Unmasked ${count} case${count === 1 ? "" : "s"} in timeline`,
            }
        }
    }
}

function validateTimelineCaseNos(caseNos: readonly number[]): number[] {
    if (!Array.isArray(caseNos) || caseNos.length < 1 || caseNos.length > PRIVATE_PAGE_SIZE)
        fail(400, "Choose between 1 and 25 cases to unmask")
    const unique: number[] = []
    const seen = new Set<number>()
    for (const raw of caseNos) {
        const n = integer(raw, 1, Number.MAX_SAFE_INTEGER)
        if (seen.has(n)) fail(400, "Case numbers must be distinct")
        seen.add(n)
        unique.push(n)
    }
    return unique
}

const viewValidator = v.union(
    v.object({ type: v.literal("cases"), beforeCaseNo: v.optional(v.number()) }),
    v.object({ type: v.literal("case"), caseNo: v.number(), correctionsAfter: v.optional(v.number()) }),
    v.object({ type: v.literal("appeals"), beforeAppealNo: v.optional(v.number()) }),
    v.object({ type: v.literal("open-appeals"), afterAppealNo: v.optional(v.number()) }),
    v.object({ type: v.literal("incidents"), beforeIncidentNo: v.optional(v.number()) }),
    v.object({ type: v.literal("history"), userId: v.string(), beforeCaseNo: v.optional(v.number()) }),
    v.object({ type: v.literal("timeline-unmask"), caseNos: v.array(v.number()) }),
)
/** The viewer's passed check while it is fresh. Otherwise the answer that stands, or a new check the bot is asked for */
export async function privateCheck(
    ctx: MutationCtx,
    serverId: string,
    userId: string,
    options?: { freshUnmask?: boolean },
): Promise<Doc<"dashboardPrivateAccessJobs"> | { status: "checking" | "refused" | "failed" }> {
    const row = await readCheck(ctx, serverId, userId),
        now = Date.now(),
        configuredRoleId = await privateDataRole(ctx, serverId)
    if (
        row?.state === "passed" &&
        row.checkedAt! + PRIVATE_ACCESS_MS > now &&
        (row.privateDataRoleId ?? null) === configuredRoleId &&
        (!options?.freshUnmask || row.unmaskUsed !== true)
    )
        return row
    // A check is running, or one answered moments ago and its answer stands until the next may start
    if (row?.state === "queued" && row.expiresAt > now) return { status: "checking" }
    if (row && row.state !== "passed" && row.state !== "queued" && row.createdAt > now - PRIVATE_CHECK_INTERVAL_MS)
        return { status: row.state }
    const next = {
        serverId,
        userId,
        state: "queued" as const,
        createdAt: now,
        expiresAt: now + PRIVATE_CHECK_MS,
        cleanupAt: now + PRIVATE_CHECK_MS + PRIVATE_ACCESS_MS,
    }
    if (row) await ctx.db.replace(row._id, next)
    else await ctx.db.insert("dashboardPrivateAccessJobs", next)
    await ctx.scheduler.runAt(next.expiresAt, internal.privateData.expire, { serverId, userId })
    await ctx.scheduler.runAt(next.cleanupAt, internal.privateData.cleanup, { serverId, userId })
    await ringWork(ctx)
    return { status: "checking" }
}
/** Whether the user's passed check is fresh and found them to be the server owner. Queries read it without asking for a check */
export async function freshOwnerCheck(ctx: Pick<QueryCtx, "db">, serverId: string, userId: string) {
    const row = await readCheck(ctx, serverId, userId)
    return row?.state === "passed" && row.owner === true && row.checkedAt! + PRIVATE_ACCESS_MS > Date.now()
}

/** One view. It returns data while the viewer's passed check is fresh, and otherwise asks the bot for a new check */
export const view = mutation({
    args: { ...sessionArgs, view: viewValidator },
    handler: async (ctx, { sessionToken, serverId, view }): Promise<DashboardPrivateResult> => {
        const session = await privateSession(ctx, sessionToken, serverId)
        if (view.type === "timeline-unmask") validateTimelineCaseNos(view.caseNos)
        const check = await privateCheck(ctx, serverId, session.userId, {
            freshUnmask: view.type === "timeline-unmask",
        })
        if ("status" in check) return check
        const data = await readPrivateData(ctx, serverId, view)
        if (view.type === "timeline-unmask") await ctx.db.patch(check._id, { unmaskUsed: true })
        await recordAudit(
            ctx,
            serverId,
            { userId: session.userId, name: session.userName, source: "dashboard" },
            { kind: "private-data-viewed", feature: "private-data", ...viewed(view, data) },
        )
        return { status: "ok", data }
    },
})
/**
 * Queues one private case or appeal action. It asks for no passed access check, since a check that ran out while someone wrote says nothing
 * about them. The bot reads the member fresh for each action, and executeAction decides from that read, with the rule of the check and more
 */
export const queueAction = mutation({
    args: { ...sessionArgs, requestId: v.string(), operation: v.any() },
    handler: async (
        ctx,
        { sessionToken, serverId, requestId, operation },
    ): Promise<DashboardPrivateActionQueueResult> => {
        const session = await privateSession(ctx, sessionToken, serverId)
        const op = decode(PrivateDataActionOperation, operation, "Invalid private action")
        if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(requestId))
            fail(400, "Invalid request")
        const existing = await ctx.db
            .query("dashboardConfigurationJobs")
            .withIndex("by_request", (q) =>
                q.eq("sessionId", session._id).eq("serverId", serverId).eq("requestId", requestId),
            )
            .unique()
        if (existing) {
            if (existing.family !== "private-action" || canonicalJson(existing.operation) !== canonicalJson(op))
                fail(409, "Request already used")
            return { status: "queued", jobId: existing._id }
        }
        const now = Date.now()
        const recent = await ctx.db
            .query("dashboardConfigurationJobs")
            .withIndex("by_family_actor", (q) =>
                q
                    .eq("serverId", serverId)
                    .eq("family", "private-action")
                    .eq("actorId", session.userId)
                    .gt("createdAt", now - PRIVATE_ACTION_MS),
            )
            // An action waits for two minutes at most, and the rate allows twice its number in that time
            .take(2 * PRIVATE_ACTION_RATE + 1)
        if (recent.filter((row) => row.state === "queued" && row.expiresAt > now).length >= PRIVATE_ACTION_PENDING)
            fail(429, "Wait for your earlier actions to finish")
        if (recent.filter((row) => row.createdAt > now - 60000).length >= PRIVATE_ACTION_RATE)
            fail(429, "Too many requests. Wait a minute and try again")
        const queued = await ctx.db
            .query("dashboardConfigurationJobs")
            .withIndex("by_family_work", (q) =>
                q.eq("serverId", serverId).eq("family", "private-action").eq("state", "queued"),
            )
            .take(PRIVATE_ACTION_QUEUE)
        if (queued.length >= PRIVATE_ACTION_QUEUE) fail(429, "The bot is busy. Try again in a minute")
        const expiresAt = Math.min(now + PRIVATE_ACTION_MS, session.expiresAt, session.lifetimeAt),
            cleanupAt = now + PRIVATE_ACTION_RETENTION_MS
        const id = await ctx.db.insert("dashboardConfigurationJobs", {
            serverId,
            family: "private-action",
            actorId: session.userId,
            sessionId: session._id,
            requestId,
            expectedConfigRevision: 0,
            operation: op,
            state: "queued",
            createdAt: now,
            expiresAt,
            cleanupAt,
        })
        await ctx.scheduler.runAt(expiresAt, internal.dashboardConfiguration.expire, { id })
        await ctx.scheduler.runAt(cleanupAt, internal.dashboardConfiguration.cleanup, { id })
        await ringWork(ctx)
        return { status: "queued", jobId: id }
    },
})
const memberArgs = { serverId: v.string(), userId: v.string() }
export const expire = internalMutation({
    args: memberArgs,
    handler: async (ctx, { serverId, userId }) => {
        const row = await readCheck(ctx, serverId, userId)
        if (row?.state === "queued" && row.expiresAt <= Date.now()) await ctx.db.patch(row._id, { state: "failed" })
    },
})
// A check is useful until its answer's window ends, so its row is deleted then. A newer check moves cleanupAt and schedules its own cleanup
export const cleanup = internalMutation({
    args: memberArgs,
    handler: async (ctx, { serverId, userId }) => {
        const row = await readCheck(ctx, serverId, userId)
        if (row && row.cleanupAt <= Date.now()) await ctx.db.delete(row._id)
    },
})

// Bot routes. The bot reads each waiting viewer fresh with its own token, and the backend decides with the current private data role
export const ready = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<PrivateAccessReady> => {
        const { serverId } = decode(PrivateAccessReadyRequest, request),
            now = Date.now()
        const rows = await ctx.db
            .query("dashboardPrivateAccessJobs")
            .withIndex("by_work", (q) => q.eq("serverId", serverId).eq("state", "queued"))
            .filter((q) => q.gt(q.field("expiresAt"), now))
            .take(CHECKS_PER_PASS)
        const actionRows = await ctx.db
            .query("dashboardConfigurationJobs")
            .withIndex("by_family_work", (q) =>
                q.eq("serverId", serverId).eq("family", "private-action").eq("state", "queued"),
            )
            .filter((q) => q.gt(q.field("expiresAt"), now))
            .take(ACTIONS_PER_PASS)
        const actions = actionRows.map(publicPrivateActionJob)
        return {
            checks: rows.map((row) => ({ userId: row.userId })),
            ...(actions.length ? { actions } : {}),
        }
    },
})
/** The bot's answer to a waiting check. A late answer is dropped, since the website already reports that the bot did not answer */
export const record = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<PrivateAccessRecordResult> => {
        const input = decode(PrivateAccessRecordRequest, request, "Invalid access check"),
            { serverId, userId } = input,
            now = Date.now()
        // Facts about the viewer must come from a read of this server
        if (!("failed" in input) && input.originServerId !== serverId) fail(403, "Native evidence server mismatch")
        const answer = "failed" in input ? undefined : input
        const row = await readCheck(ctx, serverId, userId)
        if (row?.state !== "queued" || row.expiresAt <= now) return { recorded: false }
        const role = await privateDataRole(ctx, serverId)
        // The owner always passes. Anyone else needs the private data role, whatever their permissions
        const state = !answer
            ? "failed"
            : answer.isOwner || (answer.present && role !== null && answer.roleIds.includes(role))
              ? "passed"
              : "refused"
        // A server export needs the owner, so the check keeps whether the viewer was
        await ctx.db.patch(row._id, {
            state,
            checkedAt: now,
            owner: answer?.isOwner === true,
            ...(state === "passed" ? { privateDataRoleId: role, unmaskUsed: false } : {}),
        })
        return { recorded: true }
    },
})
/** Executes one queued private case or appeal action after the bot verifies fresh Fluxer membership and roles */
export const executeAction = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<PrivateDataExecuteResult> => {
        const input = decode(PrivateDataExecuteRequest, request, "Invalid private action execution"),
            now = Date.now(),
            id = ctx.db.normalizeId("dashboardConfigurationJobs", input.jobId),
            job = id ? await ctx.db.get(id) : null
        if (!job || job.serverId !== input.serverId || job.family !== "private-action" || job.actorId !== input.actorId)
            fail(403, "Private action grant mismatch")
        if (job.state !== "queued" || job.expiresAt <= now) return { recorded: false }
        if ("failed" in input) {
            await ctx.db.patch(job._id, {
                state: "failed",
                error: "The bot could not verify your permissions right now. Try again shortly",
            })
            return { recorded: true }
        }
        if (
            input.originServerId !== input.serverId ||
            input.actor.originServerId !== input.serverId ||
            input.actor.userId !== job.actorId
        )
            fail(403, "Native evidence server mismatch")
        integer(input.observedAt, Math.max(0, now - 60000), now + 60000)
        const session = await livePrivateGrant(ctx, job)
        if (!session) {
            await ctx.db.patch(job._id, {
                state: "failed",
                error: "Your sign-in ended before the bot finished this action",
            })
            return { recorded: true }
        }
        const who = actor(input.actor)
        const role = await privateDataRole(ctx, input.serverId)
        const hasPrivateAccess = who.isOwner || (input.present && role !== null && who.roleIds.includes(role))
        if (!hasPrivateAccess) {
            await ctx.db.patch(job._id, {
                state: "failed",
                error: "Only the server owner or members with the private data role can do this",
            })
            return { recorded: true }
        }
        if (!input.present) {
            await ctx.db.patch(job._id, { state: "failed", error: "You are no longer in this server" })
            return { recorded: true }
        }
        if (input.actorTimedOut) {
            await ctx.db.patch(job._id, {
                state: "failed",
                error: "Timed-out members cannot change cases or appeals",
            })
            return { recorded: true }
        }
        const op = decode(PrivateDataActionOperation, job.operation)
        const settings = config(await moderationState(ctx, input.serverId))
        let grant: ModerationActionGrant | undefined
        let appeal: Appeal | undefined
        try {
            if (op.type === "case-erase") {
                authorize(who, settings, "cases", false)
                if (!who.isOwner) fail(403, "Owner permission required")
                await applyCaseErase(ctx, {
                    serverId: input.serverId,
                    actorId: who.userId,
                    caseNo: op.caseNo,
                    source: "dashboard",
                    skipAudit: true,
                })
            } else if (op.type === "case-reason" || op.type === "case-void") {
                authorize(who, settings, "cases", false)
                const result = await applyCaseReasonOrVoid(ctx, {
                    serverId: input.serverId,
                    sourceId: `private:${op.caseNo}`,
                    settings,
                    who,
                    operation: op,
                    now,
                })
                if ("grant" in result && result.grant) grant = result.grant
            } else {
                authorize(who, settings, "appeals", false)
                appeal = await applyAppealDecision(ctx, {
                    serverId: input.serverId,
                    settings,
                    actorId: who.userId,
                    actorIsOwner: who.isOwner,
                    appealNo: op.appealNo,
                    decision: op.type === "appeal-approve" ? "accepted" : "rejected",
                    reason: op.reason,
                    now,
                })
            }
        } catch (error) {
            if (
                error instanceof ConvexError &&
                typeof error.data === "object" &&
                error.data !== null &&
                "error" in error.data &&
                typeof error.data.error === "string"
            ) {
                await ctx.db.patch(job._id, { state: "failed", error: error.data.error.slice(0, 512) })
                return { recorded: true }
            }
            throw error
        }
        await recordAudit(
            ctx,
            input.serverId,
            { userId: job.actorId, ...(session.userName ? { name: session.userName } : {}), source: "dashboard" },
            {
                kind: "setting",
                feature: "private-data",
                setting: op.type,
                summary: privateActionSummary(op),
            },
            { mirror: false },
        )
        await ctx.db.patch(job._id, { state: "applied" })
        return {
            recorded: true,
            ...(grant ? { grant } : {}),
            ...(appeal && input.tellsAppeals ? { appeal } : {}),
        }
    },
})
