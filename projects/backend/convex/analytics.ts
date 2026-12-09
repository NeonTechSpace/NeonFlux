import { v } from "convex/values"
import { action, internalMutation, query } from "./_generated/server.js"
import { serviceMutation, serviceQuery } from "./serviceGuard.ts"
import type { MutationCtx, QueryCtx } from "./_generated/server.js"
import { internal } from "./_generated/api.js"
import {
    AnalyticsManageRequest,
    AnalyticsRecordRequest,
    AnalyticsSettingsRequest,
    AnalyticsSummaryRequest,
    type AnalyticsManageResult,
    type AnalyticsRecordResult,
    type AnalyticsSettings,
    type AnalyticsSummary,
} from "@neonflux/contracts/analytics"
import type { DashboardAnalyticsSnapshot, DashboardSaveResult } from "../dashboard-contracts.js"
import { dashboardSession, renewedDashboardSession, verifiedManager } from "./dashboard.ts"
import { auditChanges, describeChange, recordAudit, type RecordAuditOptions } from "./auditLog.ts"
import { validExpectedBase } from "./configurationMerge.ts"
import { markRuntimeReload } from "./configurationReload.ts"
import {
    readScopeFieldRevisions,
    recordScopeFieldRevisions,
    sourceFromAuditActor,
    validExpectedFieldRevs,
    type FieldChangeSource,
} from "./configurationScopeRevisions.ts"
import { renewalIdentity } from "./dashboardProvider.ts"
import { decode, fail, isId, type AuditActor } from "./validation.ts"
import {
    addHours,
    analyticsRecord,
    busiestHours,
    CHANNEL_RETENTION_MS,
    DAY_MS,
    DAY_RETENTION_MS,
    dayStart,
    FLUSH_RETENTION_MS,
    groupHours,
    mergeChannels,
    storedHours,
    topChannels,
} from "./analyticsDomain.ts"

// Counts only. No row names a member, and every row is one aggregated bucket
export const readAnalyticsSettings = (ctx: QueryCtx | MutationCtx, serverId: string) =>
    ctx.db
        .query("analyticsSettings")
        .withIndex("by_server", (q) => q.eq("serverId", serverId))
        .unique()
const enabledFor = async (ctx: QueryCtx | MutationCtx, serverId: string) =>
    (await readAnalyticsSettings(ctx, serverId))?.enabled ?? false
// Range reads hold one row per UTC day from `from` to `to`, so they read at most one row per day. Newest first, so the bound can never drop recent days
const days = (from: number, to: number) => (to - from) / DAY_MS + 1
const serverDays = (ctx: QueryCtx, serverId: string, from: number, to: number) =>
    ctx.db
        .query("analyticsDays")
        .withIndex("by_bucket", (q) => q.eq("serverId", serverId).gte("day", from).lte("day", to))
        .order("desc")
        .take(days(from, to))
const messageDays = (ctx: QueryCtx, serverId: string, from: number, to: number) =>
    ctx.db
        .query("analyticsMessageDays")
        .withIndex("by_server", (q) => q.eq("serverId", serverId).gte("day", from).lte("day", to))
        .order("desc")
        .take(days(from, to))
const channelDays = (ctx: QueryCtx, serverId: string, channelId: string, from: number, to: number) =>
    ctx.db
        .query("analyticsChannelDays")
        .withIndex("by_channel", (q) =>
            q.eq("serverId", serverId).eq("channelId", channelId).gte("day", from).lte("day", to),
        )
        .order("desc")
        .take(days(from, to))

// A member who finishes the newcomer checklist adds one to today's count while analytics counts. No row names the member
export async function countOnboarded(ctx: MutationCtx, serverId: string, now: number) {
    if (!(await enabledFor(ctx, serverId))) return
    const day = dayStart(now),
        row = await ctx.db
            .query("analyticsDays")
            .withIndex("by_bucket", (q) => q.eq("serverId", serverId).eq("day", day))
            .unique()
    if (row) await ctx.db.patch(row._id, { onboarded: (row.onboarded ?? 0) + 1 })
    else await ctx.db.insert("analyticsDays", { serverId, day, joins: 0, leaves: 0, onboarded: 1 })
}
/** Checklist completions in the last seven UTC days, including today */
export async function recentOnboarded(ctx: QueryCtx, serverId: string) {
    const today = dayStart(Date.now())
    return (await serverDays(ctx, serverId, today - 6 * DAY_MS, today)).reduce(
        (sum, row) => sum + (row.onboarded ?? 0),
        0,
    )
}

// Chat, the website and a backup restore all set the switch here, which records a change in the audit log
export async function writeAnalyticsEnabled(
    ctx: MutationCtx,
    serverId: string,
    actor: AuditActor,
    enabled: boolean,
    expectedRevision?: number,
    rawExpectedBase?: unknown,
    rawExpectedFieldRevs?: unknown,
    fieldSource?: FieldChangeSource,
    auditOptions?: RecordAuditOptions,
): Promise<DashboardSaveResult> {
    const old = await readAnalyticsSettings(ctx, serverId),
        revision = old?.revision ?? 0,
        currentEnabled = old?.enabled ?? false
    const expectedFieldRevs = validExpectedFieldRevs(rawExpectedFieldRevs)
    let mergedFromRevision: number | undefined
    if (expectedRevision !== undefined && expectedRevision !== revision) {
        const expectedBase = validExpectedBase(rawExpectedBase)
        const fieldMeta = await readScopeFieldRevisions(ctx, serverId, "analytics", "settings")
        const meta = fieldMeta?.enabled
        const baseRev = expectedFieldRevs?.enabled ?? expectedRevision
        const abaChanged = meta !== undefined && meta.rev > baseRev
        if (!expectedBase || expectedBase.enabled !== currentEnabled)
            return {
                saved: false,
                conflict: true,
                revision,
                conflicts: [{ key: "enabled", currentValue: currentEnabled, ...(meta ? { meta } : {}) }],
            }
        if (abaChanged)
            return {
                saved: false,
                conflict: true,
                revision,
                conflicts: [{ key: "enabled", currentValue: currentEnabled, aba: true, meta }],
            }
        mergedFromRevision = expectedRevision
    }
    if (currentEnabled === enabled)
        return { saved: true, revision, ...(mergedFromRevision !== undefined ? { mergedFromRevision } : {}) }
    // The bot learns a change from chat or a restore as it makes it. A website, MCP or preset change wakes the bot's reload pass
    const website =
        actor.source === "dashboard" ||
        actor.source === "mcp" ||
        actor.source === "website" ||
        actor.source === "preset"
    const next = {
        enabled,
        revision: revision + 1,
        updatedAt: Date.now(),
        updatedBy: actor.userId,
    }
    if (old) await ctx.db.patch(old._id, next)
    else await ctx.db.insert("analyticsSettings", { serverId, ...next })
    await recordScopeFieldRevisions(ctx, serverId, "analytics", "settings", next.revision, ["enabled"], {
        actorId: actor.userId,
        ...(actor.name ? { actorName: actor.name } : {}),
        source: sourceFromAuditActor(actor, fieldSource),
        at: next.updatedAt,
    })
    if (website) await markRuntimeReload(ctx, serverId, "analytics")
    await recordAudit(
        ctx,
        serverId,
        actor,
        {
            kind: "setting",
            feature: "analytics",
            setting: "switch",
            summary: describeChange({ enabled: !enabled }, { enabled }),
            changes: auditChanges({ enabled: !enabled }, { enabled }),
        },
        auditOptions,
    )
    return {
        saved: true,
        revision: next.revision,
        ...(mergedFromRevision !== undefined ? { mergedFromRevision } : {}),
    }
}

export const settings = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<AnalyticsSettings> => {
        const row = await readAnalyticsSettings(ctx, decode(AnalyticsSettingsRequest, request).serverId)
        return { enabled: row?.enabled ?? false, revision: row?.revision ?? 0 }
    },
})

// managerAuthorized is the bot's fresh Manage community read, and the contract allows only true
export const manage = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<AnalyticsManageResult> => {
        const input = decode(AnalyticsManageRequest, request)
        const result = await writeAnalyticsEnabled(
            ctx,
            input.serverId,
            { userId: input.actorId, source: "chat" },
            input.enabled,
            input.expectedRevision,
        )
        if (!result.saved)
            return {
                saved: false,
                conflict: true,
                enabled: await enabledFor(ctx, input.serverId),
                revision: result.revision,
            }
        return { saved: true, enabled: input.enabled, revision: result.revision }
    },
})

// One flush adds each hourly bucket to its channel day row and its server day row, so later reads take one row per day
export const record = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<AnalyticsRecordResult> => {
        const input = decode(AnalyticsRecordRequest, request),
            serverId = input.serverId,
            now = Date.now(),
            batch = analyticsRecord(input, now)
        if (!(await enabledFor(ctx, serverId))) return { enabled: false, recorded: false }
        // A batch at or below the session's applied sequence was saved before, and only its reply was lost
        const flush = await ctx.db
            .query("analyticsFlushes")
            .withIndex("by_session", (q) => q.eq("serverId", serverId).eq("session", batch.session))
            .unique()
        if (flush && batch.sequence <= flush.sequence) return { enabled: true, recorded: true }
        if (flush) await ctx.db.patch(flush._id, { sequence: batch.sequence, updatedAt: now })
        else
            await ctx.db.insert("analyticsFlushes", {
                serverId,
                session: batch.session,
                sequence: batch.sequence,
                updatedAt: now,
            })
        const grouped = groupHours(batch.hours)
        for (const bucket of grouped.channels) {
            const row = await ctx.db
                .query("analyticsChannelDays")
                .withIndex("by_channel", (q) =>
                    q.eq("serverId", serverId).eq("channelId", bucket.channelId).eq("day", bucket.day),
                )
                .unique()
            if (row)
                await ctx.db.patch(row._id, {
                    count: row.count + bucket.count,
                    hours: addHours(row.hours, bucket.hours),
                })
            else await ctx.db.insert("analyticsChannelDays", { serverId, ...bucket })
        }
        for (const bucket of grouped.days) {
            const row = await ctx.db
                .query("analyticsMessageDays")
                .withIndex("by_server", (q) => q.eq("serverId", serverId).eq("day", bucket.day))
                .unique()
            if (row)
                await ctx.db.patch(row._id, {
                    count: row.count + bucket.count,
                    hours: addHours(row.hours, bucket.hours),
                    channels: mergeChannels(row.channels, bucket.channels),
                })
            else
                await ctx.db.insert("analyticsMessageDays", {
                    serverId,
                    day: bucket.day,
                    count: bucket.count,
                    hours: bucket.hours,
                    channels: mergeChannels([], bucket.channels),
                })
        }
        for (const bucket of batch.days) {
            const row = await ctx.db
                .query("analyticsDays")
                .withIndex("by_bucket", (q) => q.eq("serverId", serverId).eq("day", bucket.day))
                .unique()
            if (row)
                await ctx.db.patch(row._id, { joins: row.joins + bucket.joins, leaves: row.leaves + bucket.leaves })
            else await ctx.db.insert("analyticsDays", { serverId, ...bucket })
        }
        return { enabled: true, recorded: true }
    },
})

// At most seven server day rows and seven message day rows
export const summary = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<AnalyticsSummary> => {
        const { serverId } = decode(AnalyticsSummaryRequest, request),
            today = dayStart(Date.now()),
            since = today - 6 * DAY_MS
        const members = await serverDays(ctx, serverId, since, today),
            messages = await messageDays(ctx, serverId, since, today)
        return {
            enabled: await enabledFor(ctx, serverId),
            since,
            joins: members.reduce((sum, row) => sum + row.joins, 0),
            leaves: members.reduce((sum, row) => sum + row.leaves, 0),
            onboarded: members.reduce((sum, row) => sum + (row.onboarded ?? 0), 0),
            messages: messages.reduce((sum, row) => sum + row.count, 0),
            topChannels: topChannels(
                messages.flatMap((row) => row.channels),
                3,
            ),
            busiestHours: busiestHours(messages, 3),
        }
    },
})

// At most 30 server day rows, 30 message day rows and, for one channel's hours, 30 channel day rows
export async function readAnalyticsDashboardForServer(
    ctx: QueryCtx,
    serverId: string,
    range: number = 7,
    channelId?: string,
): Promise<DashboardAnalyticsSnapshot> {
    if (range !== 7 && range !== 30) fail(400, "Range must be 7 or 30")
    const validRange: 7 | 30 = range
    if (channelId !== undefined && !isId(channelId)) fail(400, "Invalid channel")
    const today = dayStart(Date.now()),
        rangeStart = today - (validRange - 1) * DAY_MS,
        settings = await readAnalyticsSettings(ctx, serverId)
    const members = new Map((await serverDays(ctx, serverId, today - 29 * DAY_MS, today)).map((row) => [row.day, row]))
    const messageRows = await messageDays(ctx, serverId, today - (Math.max(validRange, 14) - 1) * DAY_MS, today)
    const messages = new Map(messageRows.map((row) => [row.day, row.count])),
        inRange = messageRows.filter((row) => row.day >= rangeStart)
    const hourRows = channelId === undefined ? inRange : await channelDays(ctx, serverId, channelId, rangeStart, today)
    const hours = new Map(hourRows.map((row) => [row.day, row.hours]))
    const fieldMeta = await readScopeFieldRevisions(ctx, serverId, "analytics", "settings")
    // Oldest first and zero-filled, ending today
    const series = (length: number) => Array.from({ length }, (_, index) => today - (length - 1 - index) * DAY_MS)
    return {
        serverId,
        enabled: settings?.enabled ?? false,
        revision: settings?.revision ?? 0,
        ...(fieldMeta ? { fieldMeta } : {}),
        members: series(30).map((day) => {
            const row = members.get(day)
            return { day, joins: row?.joins ?? 0, leaves: row?.leaves ?? 0, onboarded: row?.onboarded ?? 0 }
        }),
        messages: series(14).map((day) => ({ day, count: messages.get(day) ?? 0 })),
        range: validRange,
        topChannels: topChannels(
            inRange.flatMap((row) => row.channels),
            10,
        ),
        channelId: channelId ?? null,
        hours: series(validRange).map((day) => ({ day, counts: storedHours(hours.get(day)) })),
    }
}

export const dashboard = query({
    args: {
        sessionToken: v.string(),
        serverId: v.string(),
        range: v.union(v.literal(7), v.literal(30)),
        channelId: v.optional(v.string()),
    },
    handler: async (ctx, input): Promise<DashboardAnalyticsSnapshot> => {
        await dashboardSession(ctx, input.sessionToken, input.serverId)
        return readAnalyticsDashboardForServer(ctx, input.serverId, input.range, input.channelId)
    },
})

const saveArgs = {
    sessionToken: v.string(),
    serverId: v.string(),
    expectedRevision: v.number(),
    enabled: v.boolean(),
    expectedBase: v.optional(v.any()),
    expectedFieldRevs: v.optional(v.any()),
}
export const applyDashboard = internalMutation({
    args: { ...saveArgs, identity: renewalIdentity },
    handler: async (ctx, { identity, ...input }): Promise<DashboardSaveResult> => {
        const stored = await renewedDashboardSession(ctx, input.sessionToken, input.serverId, identity)
        if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0)
            fail(400, "Settings state is out of date. Refresh the page and try again")
        return writeAnalyticsEnabled(
            ctx,
            input.serverId,
            { userId: stored.userId, name: stored.userName, source: "dashboard" },
            input.enabled,
            input.expectedRevision,
            input.expectedBase,
            input.expectedFieldRevs,
            "dashboard",
        )
    },
})
// The website toggle rechecks current Manage community access with the provider before it saves
export const save = action({
    args: saveArgs,
    handler: async (ctx, input): Promise<DashboardSaveResult> => {
        const { identity } = await verifiedManager(ctx, input.sessionToken, input.serverId)
        return ctx.runMutation(internal.analytics.applyDashboard, {
            ...input,
            identity: { user: identity.user, servers: identity.servers },
        })
    },
})

// Bounded retention. A full batch schedules one immediate follow-up so a large backlog drains without a larger transaction
const PRUNE_BATCH = 512
// Message day rows can list many channels, so fewer of them fit one transaction
const PRUNE_MESSAGE_BATCH = 128
export const cleanup = internalMutation({
    args: {},
    handler: async (ctx) => {
        // A row goes once its whole bucket is older than its retention
        const now = Date.now()
        const channels = await ctx.db
            .query("analyticsChannelDays")
            .withIndex("by_day", (q) => q.lt("day", now - CHANNEL_RETENTION_MS - DAY_MS))
            .take(PRUNE_BATCH)
        const messages = await ctx.db
            .query("analyticsMessageDays")
            .withIndex("by_day", (q) => q.lt("day", now - CHANNEL_RETENTION_MS - DAY_MS))
            .take(PRUNE_MESSAGE_BATCH)
        const days = await ctx.db
            .query("analyticsDays")
            .withIndex("by_day", (q) => q.lt("day", now - DAY_RETENTION_MS - DAY_MS))
            .take(PRUNE_BATCH)
        const flushes = await ctx.db
            .query("analyticsFlushes")
            .withIndex("by_updated", (q) => q.lt("updatedAt", now - FLUSH_RETENTION_MS))
            .take(PRUNE_BATCH)
        for (const row of [...channels, ...messages, ...days, ...flushes]) await ctx.db.delete(row._id)
        const more =
            [channels, days, flushes].some((rows) => rows.length === PRUNE_BATCH) ||
            messages.length === PRUNE_MESSAGE_BATCH
        if (more) await ctx.scheduler.runAfter(0, internal.analytics.cleanup, {})
        return {
            channels: channels.length,
            messages: messages.length,
            days: days.length,
            flushes: flushes.length,
            more,
        }
    },
})
