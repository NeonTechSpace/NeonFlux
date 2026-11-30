import { v } from "convex/values"
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server.js"
import { internal } from "./_generated/api.js"
import type { Doc } from "./_generated/dataModel.js"
import {
    PrivateAccessReadyRequest,
    PrivateAccessRecordRequest,
    type PrivateAccessReady,
    type PrivateAccessRecordResult,
} from "@neonflux/contracts/private-data"
import type {
    DashboardPrivateAccess,
    DashboardPrivateData,
    DashboardPrivateResult,
    DashboardPrivateView,
    DashboardTimelineUnmaskedCase,
} from "../dashboard-contracts.js"
import { antiNukeIncidentPage } from "./antiNuke.ts"
import { recordAudit } from "./auditLog.ts"
import { privateSession } from "./dashboard.ts"
import { serviceMutation, serviceQuery } from "./serviceGuard.ts"
import { privateDataRole } from "./memberAccess.ts"
import { caseByNo, correctionPage, publicAppeal, publicCase } from "./moderationStore.ts"
import { decode, fail, integer, requireId } from "./validation.ts"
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

const readCheck = (ctx: Pick<QueryCtx, "db">, serverId: string, userId: string) =>
    ctx.db
        .query("dashboardPrivateAccessJobs")
        .withIndex("by_member", (q) => q.eq("serverId", serverId).eq("userId", userId))
        .unique()

const sessionArgs = { sessionToken: v.string(), serverId: v.string() }
export const access = query({
    args: sessionArgs,
    handler: async (ctx, { sessionToken, serverId }): Promise<DashboardPrivateAccess> => {
        const session = await privateSession(ctx, sessionToken, serverId),
            row = await readCheck(ctx, serverId, session.userId)
        return {
            serverId,
            roleConfigured: (await privateDataRole(ctx, serverId)) !== null,
            check: row
                ? {
                      state: row.state,
                      requestedAt: row.createdAt,
                      ...(row.checkedAt !== undefined ? { checkedAt: row.checkedAt } : {}),
                      ...(row.state === "passed" ? { validUntil: row.checkedAt! + PRIVATE_ACCESS_MS } : {}),
                  }
                : null,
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
// What the audit log keeps of a view: its kind and subject member, never the private content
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
                summary: data.case.targetId ? `Member ${data.case.targetId}` : "No member",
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
            return { setting: "Member history", summary: `Member ${data.userId}` }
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
): Promise<Doc<"dashboardPrivateAccessJobs"> | { status: "checking" | "refused" | "failed" }> {
    const row = await readCheck(ctx, serverId, userId),
        now = Date.now()
    if (row?.state === "passed" && row.checkedAt! + PRIVATE_ACCESS_MS > now) return row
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
        const check = await privateCheck(ctx, serverId, session.userId)
        if ("status" in check) return check
        const data = await readPrivateData(ctx, serverId, view)
        await recordAudit(
            ctx,
            serverId,
            { userId: session.userId, name: session.userName, source: "dashboard" },
            { kind: "private-data-viewed", feature: "private-data", ...viewed(view, data) },
        )
        return { status: "ok", data }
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
            .take(2 * CHECKS_PER_PASS)
        return {
            checks: rows
                .filter((row) => row.expiresAt > now)
                .slice(0, CHECKS_PER_PASS)
                .map((row) => ({ userId: row.userId })),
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
        await ctx.db.patch(row._id, { state, checkedAt: now, owner: answer?.isOwner === true })
        return { recorded: true }
    },
})
