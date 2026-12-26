import { v } from "convex/values"
import { reportSettings } from "@neonflux/contracts/moderation"
import {
    REPORT_BLOCKS,
    REPORT_BLOCKS_PAGE,
    REPORT_CASES_COUNTED,
    REPORT_KEPT_DAYS,
    REPORT_REPORTERS_SHOWN,
    REPORT_WAITING_PAGE,
    ReportManageRequest,
    ReportQueryRequest,
    ReportSubmitRequest,
    type Report,
    type ReportManageResult,
    type ReportQueryResult,
    type ReportSubmitResult,
} from "@neonflux/contracts/reports"
import type { Doc } from "./_generated/dataModel.js"
import type { MutationCtx, QueryCtx } from "./_generated/server.js"
import { recordAudit } from "./auditLog.ts"
import { jailHolds } from "./jailStore.ts"
import { actor, authorize } from "./moderationDomain.ts"
import { caseByNo, config, readSettings, state } from "./moderationStore.ts"
import { serviceMutation, serviceQuery } from "./serviceGuard.ts"
import { decode, fail, source } from "./validation.ts"

type Read = QueryCtx | MutationCtx
const HOUR = 3600000,
    KEPT_MS = REPORT_KEPT_DAYS * 24 * HOUR
const reportRow = (ctx: Read, serverId: string, reportNo: number) =>
    ctx.db
        .query("messageReports")
        .withIndex("by_number", (q) => q.eq("serverId", serverId).eq("reportNo", reportNo))
        .unique()
/** Reports without a card, oldest first: Their card could not be posted, or everyone could read the staff channel */
export const waitingReports = (ctx: Read, serverId: string, limit: number) =>
    ctx.db
        .query("messageReports")
        .withIndex("by_card", (q) => q.eq("serverId", serverId).eq("cardId", undefined))
        .take(limit)
const blockRow = (ctx: Read, serverId: string, userId: string) =>
    ctx.db
        .query("reportBlocks")
        .withIndex("by_user", (q) => q.eq("serverId", serverId).eq("userId", userId))
        .unique()
async function publicReport(ctx: Read, row: Doc<"messageReports">): Promise<Report> {
    const entries = await ctx.db
        .query("reportEntries")
        .withIndex("by_report", (q) => q.eq("serverId", row.serverId).eq("reportNo", row.reportNo))
        .order("desc")
        .take(REPORT_REPORTERS_SHOWN)
    // The same cases !mod cases lists for the author
    const cases = await ctx.db
        .query("moderationCases")
        .withIndex("by_server_user", (q) => q.eq("serverId", row.serverId).eq("targetId", row.authorId))
        .order("desc")
        .take(REPORT_CASES_COUNTED)
    return {
        reportNo: row.reportNo,
        messageId: row.messageId,
        channelId: row.channelId,
        authorId: row.authorId,
        author: row.author,
        content: row.content,
        attachments: row.attachments,
        count: row.count,
        reporters: entries.map(({ reporterId, reason, createdAt }) => ({ reporterId, reason, createdAt })),
        cases: cases.length,
        cardChannelId: row.cardChannelId,
        cardId: row.cardId ?? null,
        ...(row.handledBy !== undefined ? { handledBy: row.handledBy } : {}),
        ...(row.deleteCaseNo !== undefined ? { deleteCaseNo: row.deleteCaseNo } : {}),
        ...(row.timeoutCaseNo !== undefined ? { timeoutCaseNo: row.timeoutCaseNo } : {}),
        createdAt: row.createdAt,
    }
}

/**
 * Records a member's report, once per member and message. More reports of a message join its first one, so staff keep one card. A report
 * about staff is refused, since the staff it names could read who sent it
 */
export const submit = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<ReportSubmitResult> => {
        const input = decode(ReportSubmitRequest, request),
            now = Date.now(),
            { serverId } = source(input, now),
            { reporter, message } = input,
            settings = config(await readSettings(ctx, serverId)),
            { reportChannelId, reportHourlyLimit } = reportSettings(settings)
        if (!reportChannelId) return { type: "refused", reason: "off" }
        // Reports go on at DEFCON 2, when staff need them most. DEFCON 1 leaves only Administrators' safety commands
        if (
            settings.defcon === 1 ||
            (reporter.timeoutUntil !== null && Date.parse(reporter.timeoutUntil) > now) ||
            (await jailHolds(ctx, serverId, reporter.userId))
        )
            return { type: "refused", reason: "unavailable" }
        if (await blockRow(ctx, serverId, reporter.userId)) return { type: "refused", reason: "blocked" }
        if (message.authorId === reporter.userId) return { type: "refused", reason: "self" }
        if (
            message.authorProtected ||
            Object.values(settings.staffRoleIds).some((ids) => ids.some((id) => message.authorRoleIds.includes(id)))
        )
            return { type: "refused", reason: "staff" }
        const old = await ctx.db
            .query("messageReports")
            .withIndex("by_message", (q) => q.eq("serverId", serverId).eq("messageId", message.messageId))
            .unique()
        const row = old && old.expiresAt > now ? old : null
        if (
            row &&
            (await ctx.db
                .query("reportEntries")
                .withIndex("by_member", (q) =>
                    q.eq("serverId", serverId).eq("reportNo", row.reportNo).eq("reporterId", reporter.userId),
                )
                .first())
        )
            return { type: "refused", reason: "repeated" }
        const recent = await ctx.db
            .query("reportEntries")
            .withIndex("by_reporter", (q) =>
                q
                    .eq("serverId", serverId)
                    .eq("reporterId", reporter.userId)
                    .gt("createdAt", now - HOUR),
            )
            .take(reportHourlyLimit)
        if (recent.length >= reportHourlyLimit)
            return {
                type: "refused",
                reason: "limit",
                limit: reportHourlyLimit,
                nextAt: recent[0]!.createdAt + HOUR,
            }
        const expiresAt = now + KEPT_MS
        let reportNo: number
        if (row) {
            reportNo = row.reportNo
            // A report staff had closed opens again, and without its old card the bot posts a new one
            await ctx.db.patch(row._id, {
                count: row.count + 1,
                expiresAt,
                ...(row.open
                    ? {}
                    : {
                          open: true,
                          cardId: undefined,
                          handledBy: undefined,
                          deleteCaseNo: undefined,
                          timeoutCaseNo: undefined,
                      }),
            })
        } else {
            // A report that expired and still waits for its deletion makes room for the new one
            if (old) await ctx.db.delete(old._id)
            const counter = await state(ctx, serverId)
            reportNo = counter.nextReportNo ?? 1
            await ctx.db.patch(counter._id, { nextReportNo: reportNo + 1 })
            await ctx.db.insert("messageReports", {
                serverId,
                reportNo,
                messageId: message.messageId,
                channelId: message.channelId,
                authorId: message.authorId,
                author: message.author,
                content: message.content,
                attachments: message.attachments,
                count: 1,
                cardChannelId: reportChannelId,
                open: true,
                createdAt: now,
                expiresAt,
            })
        }
        await ctx.db.insert("reportEntries", {
            serverId,
            reportNo,
            reporterId: reporter.userId,
            reason: input.reason,
            createdAt: now,
            expiresAt,
        })
        return { type: "recorded", report: await publicReport(ctx, (await reportRow(ctx, serverId, reportNo))!) }
    },
})

export const query = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<ReportQueryResult> => {
        const { serverId, operation: op } = decode(ReportQueryRequest, request)
        if (op.type === "card") {
            const row = await ctx.db
                .query("messageReports")
                .withIndex("by_card", (q) => q.eq("serverId", serverId).eq("cardId", op.cardId))
                .unique()
            return { type: "card", report: row && row.expiresAt > Date.now() ? await publicReport(ctx, row) : null }
        }
        const settings = config(await readSettings(ctx, serverId)),
            { reportChannelId, reportHourlyLimit } = reportSettings(settings)
        if (op.type === "channel")
            return {
                type: "channel",
                channelId: reportChannelId,
                waiting: (await waitingReports(ctx, serverId, 1)).length > 0,
            }
        if (op.type === "waiting") {
            const rows = await waitingReports(ctx, serverId, REPORT_WAITING_PAGE)
            return { type: "waiting", reports: await Promise.all(rows.map((row) => publicReport(ctx, row))) }
        }
        authorize(actor(op.actor), settings, "moderation", true)
        if (op.type === "status") {
            const open = await ctx.db
                .query("messageReports")
                .withIndex("by_open", (q) => q.eq("serverId", serverId).eq("open", true))
                .take(100)
            const blocked = await ctx.db
                .query("reportBlocks")
                .withIndex("by_user", (q) => q.eq("serverId", serverId))
                .take(REPORT_BLOCKS)
            return {
                type: "status",
                channelId: reportChannelId,
                hourlyLimit: reportHourlyLimit,
                open: open.length,
                waiting: (await waitingReports(ctx, serverId, 100)).length,
                blocked: blocked.length,
            }
        }
        const rows = await ctx.db
            .query("reportBlocks")
            .withIndex("by_user", (q) =>
                op.afterUserId === undefined
                    ? q.eq("serverId", serverId)
                    : q.eq("serverId", serverId).gt("userId", op.afterUserId),
            )
            .take(REPORT_BLOCKS_PAGE + 1)
        const userIds = rows.slice(0, REPORT_BLOCKS_PAGE).map((row) => row.userId)
        return {
            type: "blocks",
            userIds,
            ...(rows.length > REPORT_BLOCKS_PAGE ? { nextAfterUserId: userIds.at(-1)! } : {}),
        }
    },
})

export const manage = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<ReportManageResult> => {
        const { serverId, operation: op } = decode(ReportManageRequest, request),
            settings = config(await readSettings(ctx, serverId))
        if (op.type === "block" || op.type === "unblock") {
            const who = actor(op.actor),
                row = await blockRow(ctx, serverId, op.userId),
                blocked = op.type === "block"
            authorize(who, settings, "moderation", true)
            if (blocked === Boolean(row)) return { type: "block", userId: op.userId, blocked, changed: false }
            if (row) await ctx.db.delete(row._id)
            else {
                const held = await ctx.db
                    .query("reportBlocks")
                    .withIndex("by_user", (q) => q.eq("serverId", serverId))
                    .take(REPORT_BLOCKS)
                if (held.length >= REPORT_BLOCKS)
                    fail(429, `A server can block ${REPORT_BLOCKS} members from reporting`, "REFUSED")
                await ctx.db.insert("reportBlocks", { serverId, userId: op.userId, createdAt: Date.now() })
            }
            await recordAudit(
                ctx,
                serverId,
                { userId: who.userId, source: "chat" },
                {
                    kind: "setting",
                    feature: "moderation",
                    setting: "reports",
                    summary: `${blocked ? "Blocked" : "Unblocked"} member ${op.userId} ${blocked ? "from" : "for"} reporting messages`,
                },
            )
            return { type: "block", userId: op.userId, blocked, changed: true }
        }
        const row = await reportRow(ctx, serverId, op.reportNo)
        if (!row) return { type: "report", report: null }
        if (op.type === "card")
            await ctx.db.patch(row._id, {
                cardId: op.card?.messageId,
                ...(op.card ? { cardChannelId: op.card.channelId } : {}),
            })
        else if (op.type === "handled") {
            const who = actor(op.actor)
            authorize(who, settings, "moderation", true)
            await ctx.db.patch(row._id, { handledBy: row.handledBy ?? who.userId, open: false })
        } else {
            // The action already passed the moderation checks, so the case it opened proves who acted on what
            const who = actor(op.actor),
                found = await caseByNo(ctx, serverId, op.caseNo),
                deletes = found.action === "delete" && found.channelId === row.channelId,
                times = found.action === "timeout" && found.targetId === row.authorId
            if (found.actorId !== who.userId || (!deletes && !times)) fail(409, "Case does not match the report")
            await ctx.db.patch(row._id, {
                ...(deletes ? { deleteCaseNo: found.caseNo } : { timeoutCaseNo: found.caseNo }),
                handledBy: row.handledBy ?? who.userId,
                open: false,
            })
        }
        return { type: "report", report: await publicReport(ctx, (await ctx.db.get(row._id))!) }
    },
})

const RETENTION_BATCH = 128
/** Retention: A report's text goes 30 days after its last report, and each reporter's entry 30 days after it was sent */
export async function cleanupReports(ctx: MutationCtx, now: number) {
    const entries = await ctx.db
        .query("reportEntries")
        .withIndex("by_expiry", (q) => q.lte("expiresAt", now))
        .take(RETENTION_BATCH)
    for (const row of entries) await ctx.db.delete(row._id)
    const reports = await ctx.db
        .query("messageReports")
        .withIndex("by_expiry", (q) => q.lte("expiresAt", now))
        .take(RETENTION_BATCH)
    for (const row of reports) await ctx.db.delete(row._id)
    return { more: entries.length === RETENTION_BATCH || reports.length === RETENTION_BATCH }
}
