import { DashboardPublishingContext } from "@neonflux/contracts/publishing"
import { v } from "convex/values"
import { action, query, internalMutation } from "./_generated/server.js"
import { serviceMutation, serviceQuery } from "./serviceGuard.ts"
import { internal } from "./_generated/api.js"
import type { Doc } from "./_generated/dataModel.js"
import type { MutationCtx, QueryCtx } from "./_generated/server.js"
import {
    DashboardConfigurationExecuteInput,
    DashboardConfigurationFailRequest,
    DashboardJobRequest,
    DashboardReadyRequest,
    type DashboardConfigurationClaim,
    type DashboardConfigurationExecuteResult,
    type DashboardConfigurationFamily,
    type DashboardConfigurationJob,
    type DashboardConfigurationOperationMap,
    type DashboardConfigurationReadyResult,
} from "@neonflux/contracts/dashboard"
import type { EventsDeliveryGrant, EventsContext } from "@neonflux/contracts/events"
import type { PublishingGrant } from "@neonflux/contracts/publishing-base"
import type { TemporaryRoleGrant } from "@neonflux/contracts/temporary-roles"
import type { TicketPanel } from "@neonflux/contracts/tickets"
import type {
    DashboardConfigurationQueueResult,
    DashboardConfigurationSnapshot,
    DashboardConfigurationCursors,
    DashboardListedJob,
} from "../dashboard-contracts.js"
import {
    dashboardSession,
    liveGrant,
    recordCreatorCheck,
    renewedDashboardSession,
    verifiedManager,
} from "./dashboard.ts"
import { renewalIdentity } from "./dashboardProvider.ts"
import {
    bumpConfigurationRevision,
    configurationFamily,
    configurationFamilyValidator,
    configurationRevision,
} from "./configurationRevision.ts"
import { changeConfiguration } from "./configurationChange.ts"
import { configurationOperation, configurationCritical } from "./configurationDomain.ts"
import { evaluateConfigurationMerge, isDirectCommitEligible, validExpectedBase } from "./configurationMerge.ts"
import { markRuntimeReload } from "./configurationReload.ts"
import {
    MAX_ACTIVE_DASHBOARD_JOBS,
    activeDashboardJobStatus,
    configurationScopes,
    numberRequest,
    requestTargets,
    retriedRequests,
} from "./configurationScope.ts"
import { requestSubject } from "./auditLog.ts"
import { readScopeFieldRevisions, validExpectedFieldRevs } from "./configurationScopeRevisions.ts"
import { configurationData } from "./configurationSnapshot.ts"
import { configurationNativeTarget, configurationNativeOperation } from "./configurationNative.ts"
import { applyResponseConfiguration } from "./configurationResponses.ts"
import { applyModerationConfiguration } from "./moderation.ts"
import { applyPublishingConfiguration } from "./publishing.ts"
import { applyGreetingConfiguration } from "./greetings.ts"
import { applyTicketConfiguration } from "./tickets.ts"
import { applyLevelingConfiguration } from "./leveling.ts"
import { applyMilestonesManagement } from "./milestones.ts"
import { applySuggestionsConfiguration } from "./suggestions.ts"
import { applyCleanupManagement } from "./cleanup.ts"
import { applyEventsManagement } from "./events.ts"
import { applySchedulesManagement } from "./schedules.ts"
import { writeNickname } from "./generalSettings.ts"
import { applyVoiceManagement } from "./voice.ts"
import { applyCommandRule } from "./commandRules.ts"
import { applyRolePickerConfiguration } from "./rolePicker.ts"
import { applyStickyManagement } from "./sticky.ts"
import { applyHelpDeskManagement } from "./helpDesk.ts"
import { applySidebarManagement, readSidebarLink } from "./sidebar.ts"
import { sidebarOperation } from "./sidebarDomain.ts"
import { SidebarOperation } from "@neonflux/contracts/sidebar"
import { applyTemporaryRoleConfiguration } from "./temporaryRoles.ts"
import { applyAlertsManagement } from "./alerts.ts"
import { applyOnboardingConfiguration } from "./onboarding.ts"
import { applyPreset } from "./presets.ts"
import { applyLfgSettings } from "./lfg.ts"
import { applyShowcaseConfiguration } from "./showcases.ts"
import { applyProfileConfiguration } from "./profiles.ts"
import { applyYoutubeManagement } from "./youtube.ts"
import { applyTwitchManagement } from "./twitch.ts"
import { applyLockdownManagement } from "./lockdown.ts"
import { applyAntiNukeManagement } from "./antiNuke.ts"
import { applyJailManagement } from "./jail.ts"
import { applyRightsManagement } from "./rights.ts"
import { applyFeedManagement } from "./feed.ts"
import { applyCounterManagement } from "./counters.ts"
import { applyLinkPreviewSettings } from "./linkPreviews.ts"
import { applyReminderSettings } from "./remindersStore.ts"
import { applyGiveawayManagement } from "./giveaways.ts"
import { applyBoardManagement } from "./boards.ts"
import type { ConfigurationChange } from "./configurationChange.ts"
import { canonicalJson, decode, fail, failedWith, object, integer } from "./validation.ts"
import { ringWork } from "./workSignal.ts"
import type { CleanupContext } from "@neonflux/contracts/cleanup"

const CLAIM_LEASE_MS = 45000
const NORMAL_JOB_EXPIRY_MS = 60000
const LONG_JOB_EXPIRY_MS = 120000
const LONG_TTL_FAMILIES = new Set<string>(["jail", "lockdown", "antinuke"])

function randomClaimToken(): string {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
}

// Website member requests and private case actions share the table and have their own workers, see rolePicker.ts, memberContent.ts and privateData.ts
const memberFamily = (
    family: string,
): family is "member" | "member-showcase" | "member-profile" | "member-voice" | "private-action" =>
    family === "member" ||
    family === "member-showcase" ||
    family === "member-profile" ||
    family === "member-voice" ||
    family === "private-action"
export function publicConfigurationJob(row: Doc<"dashboardConfigurationJobs">): DashboardConfigurationJob {
    return {
        id: row._id,
        family: row.family,
        actorId: row.actorId,
        expectedConfigRevision: row.expectedConfigRevision,
        operation: row.operation,
        state: row.state,
        createdAt: row.createdAt,
        expiresAt: row.expiresAt,
        ...(row.error ? { error: row.error } : {}),
        ...(row.conflictKeys?.length ? { conflictKeys: row.conflictKeys } : {}),
    } as DashboardConfigurationJob
}
// A page shows a new name or order from the request until the channel list has it, and an incident follows its own request
const FOLLOWED_FAMILIES = new Set(["voice", "sidebar", "memberlist", "antinuke"])
/** A request as pages and AI keys read it. Its content can hold half a megabyte, or a member that only staff may see */
export function listedConfigurationJob(
    row: Doc<"dashboardConfigurationJobs">,
    retried?: ReadonlySet<Doc<"dashboardConfigurationJobs">>,
): DashboardListedJob {
    const { operation, ...job } = publicConfigurationJob(row)
    return {
        ...job,
        subject: requestSubject(operation),
        ...(FOLLOWED_FAMILIES.has(row.family) ? { operation } : {}),
        ...(retried?.has(row) ? { retried: true as const } : {}),
    }
}
/** The newest requests of a section */
export async function recentConfigurationJobs(
    ctx: QueryCtx,
    serverId: string,
    family: DashboardConfigurationFamily,
): Promise<DashboardListedJob[]> {
    const rows = await ctx.db
            .query("dashboardConfigurationJobs")
            .withIndex("by_family", (q) => q.eq("serverId", serverId).eq("family", family))
            .order("desc")
            .take(10),
        retried = retriedRequests(rows, (row) => requestTargets(family, row.operation))
    return rows.map((row) => listedConfigurationJob(row, retried))
}
/** The number of a section's next request, see numberRequest */
export const numberConfigurationRequest = (ctx: MutationCtx, serverId: string, family: DashboardConfigurationFamily) =>
    numberRequest(ctx, () =>
        ctx.db
            .query("dashboardConfigurationJobs")
            .withIndex("by_family", (q) => q.eq("serverId", serverId).eq("family", family)),
    )
const args = {
    sessionToken: v.string(),
    serverId: v.string(),
    family: configurationFamilyValidator,
    requestId: v.string(),
    expectedConfigRevision: v.number(),
    operation: v.any(),
    expectedBase: v.optional(v.any()),
    expectedFieldRevs: v.optional(v.any()),
}
export const snapshot = query({
    args: {
        sessionToken: v.string(),
        serverId: v.string(),
        family: configurationFamilyValidator,
        cursors: v.optional(v.any()),
    },
    handler: async (ctx, input): Promise<DashboardConfigurationSnapshot> => {
        await dashboardSession(ctx, input.sessionToken, input.serverId)
        const family = configurationFamily(input.family),
            data = await configurationData(
                ctx,
                input.serverId,
                family,
                input.cursors as DashboardConfigurationCursors | undefined,
            ),
            fieldMeta = await readScopeFieldRevisions(ctx, input.serverId, family, "settings")
        return {
            family,
            serverId: input.serverId,
            configRevision: await configurationRevision(ctx, input.serverId, family),
            ...data,
            ...(fieldMeta ? { fieldMeta } : {}),
            jobs: await recentConfigurationJobs(ctx, input.serverId, family),
        } as DashboardConfigurationSnapshot
    },
})
export const queue = action({
    args,
    handler: async (ctx, input): Promise<DashboardConfigurationQueueResult> => {
        const { identity } = await verifiedManager(ctx, input.sessionToken, input.serverId)
        return ctx.runMutation(internal.dashboardConfiguration.enqueue, {
            ...input,
            identity: { user: identity.user, servers: identity.servers },
        })
    },
})
export const enqueue = internalMutation({
    args: { ...args, identity: renewalIdentity },
    handler: async (ctx, { identity, ...input }): Promise<DashboardConfigurationQueueResult> => {
        const session = await renewedDashboardSession(ctx, input.sessionToken, input.serverId, identity),
            family = configurationFamily(input.family),
            operation = configurationOperation(family, input.operation),
            revision = await configurationRevision(ctx, input.serverId, family)
        integer(input.expectedConfigRevision, 0, Number.MAX_SAFE_INTEGER)
        if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(input.requestId))
            fail(400, "Invalid configuration request")
        const existing = await ctx.db
            .query("dashboardConfigurationJobs")
            .withIndex("by_request", (q) =>
                q.eq("sessionId", session._id).eq("serverId", input.serverId).eq("requestId", input.requestId),
            )
            .unique()
        if (existing) {
            if (
                existing.family !== family ||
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
        let resolvedOperation: unknown = operation
        let mergedFromRevision: number | undefined
        if (revision !== input.expectedConfigRevision) {
            const merge = await evaluateConfigurationMerge(
                ctx,
                input.serverId,
                family,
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
        const createdAt = Date.now(),
            scopeKeys = configurationScopes(family, resolvedOperation)
        const jobStatus = await activeDashboardJobStatus(ctx, input.serverId, family, scopeKeys, createdAt)
        if (jobStatus.overlapping) fail(409, "A configuration change is still pending")
        if (jobStatus.activeCount >= MAX_ACTIVE_DASHBOARD_JOBS) fail(429, "Too many pending configuration changes")
        const requestNo = await numberConfigurationRequest(ctx, input.serverId, family)
        // Pure-DB operations from a live OAuth verifiedManager commit directly in Convex without bot mediation
        if (await isDirectCommitEligible(ctx, input.serverId, family, resolvedOperation)) {
            await refuseUnderDefcon(ctx, input.serverId, family, resolvedOperation)
            const id = await ctx.db.insert("dashboardConfigurationJobs", {
                serverId: input.serverId,
                family,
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
                requestNo,
            })
            const change = {
                kind: "dashboard" as const,
                createdAt,
                actor: { userId: session.userId, name: session.userName, source: "dashboard" as const },
            }
            const jobIdentity = {
                serverId: input.serverId,
                actorId: session.userId,
                createdAt,
                source: { kind: "job" as const, jobId: id },
            }
            await changeConfiguration(ctx, input.serverId, family, { ...change, operation: resolvedOperation }, () =>
                applyOperation(ctx, input.serverId, family, resolvedOperation, jobIdentity, change, undefined, []),
            )
            await ctx.scheduler.runAt(createdAt + 86400000, internal.dashboardConfiguration.cleanup, { id })
            await markRuntimeReload(ctx, input.serverId, family)
            const nextRevision = await configurationRevision(ctx, input.serverId, family)
            return {
                queued: false,
                applied: true,
                conflict: false,
                revision: nextRevision,
                jobId: id,
                ...(mergedFromRevision !== undefined ? { mergedFromRevision } : {}),
            }
        }
        const ttlMs = LONG_TTL_FAMILIES.has(family) ? LONG_JOB_EXPIRY_MS : NORMAL_JOB_EXPIRY_MS
        const expiresAt = Math.min(createdAt + ttlMs, session.expiresAt, session.lifetimeAt)
        const id = await ctx.db.insert("dashboardConfigurationJobs", {
            serverId: input.serverId,
            family,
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
            requestNo,
        })
        await ctx.scheduler.runAt(expiresAt, internal.dashboardConfiguration.expire, { id })
        await ctx.scheduler.runAt(createdAt + 86400000, internal.dashboardConfiguration.cleanup, { id })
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
    args: { id: v.id("dashboardConfigurationJobs") },
    handler: async (ctx, { id }) => {
        const row = await ctx.db.get(id),
            now = Date.now()
        if (row?.state !== "queued") return
        const deadline = Math.max(row.expiresAt, row.leaseExpiresAt ?? 0)
        if (deadline > now) {
            if (row.expiresAt <= now)
                await ctx.scheduler.runAt(deadline, internal.dashboardConfiguration.expire, { id })
            return
        }
        await ctx.db.patch(id, {
            state: "failed",
            error: "The bot did not finish this change in time. Check that it is online and try again",
            leaseExpiresAt: undefined,
            claimToken: undefined,
        })
    },
})
export const cleanup = internalMutation({
    args: { id: v.id("dashboardConfigurationJobs") },
    handler: async (ctx, { id }) => {
        const row = await ctx.db.get(id)
        if (row && row.cleanupAt <= Date.now()) await ctx.db.delete(id)
    },
})
export const ready = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<DashboardConfigurationReadyResult> => {
        const input = decode(DashboardReadyRequest, request),
            now = Date.now()
        // Member requests and private actions have their own bounded queues and worker routes, see rolePicker.ts and privateData.ts
        const rows = await ctx.db
            .query("dashboardConfigurationJobs")
            .withIndex("by_work", (q) => q.eq("serverId", input.serverId).eq("state", "queued"))
            .filter((q) =>
                q.and(
                    q.gt(q.field("expiresAt"), now),
                    q.or(q.eq(q.field("leaseExpiresAt"), undefined), q.lte(q.field("leaseExpiresAt"), now)),
                    q.neq(q.field("family"), "member"),
                    q.neq(q.field("family"), "member-showcase"),
                    q.neq(q.field("family"), "member-profile"),
                    q.neq(q.field("family"), "member-voice"),
                    q.neq(q.field("family"), "private-action"),
                ),
            )
            .take(4)
        return {
            jobs: await Promise.all(
                rows.map(async (row) => ({
                    ...publicConfigurationJob(row),
                    native: await configurationNativeTarget(
                        ctx,
                        row.serverId,
                        configurationFamily(row.family),
                        row.operation,
                    ),
                })),
            ),
        }
    },
})
async function applyOperation(
    ctx: MutationCtx,
    serverId: string,
    family: DashboardConfigurationFamily,
    operation: unknown,
    identity: {
        serverId: string
        actorId: string
        createdAt: number
        source: { kind: "job"; jobId: Doc<"dashboardConfigurationJobs">["_id"] }
    },
    change: Omit<ConfigurationChange, "operation">,
    context: unknown,
    actorRoleIds: readonly string[],
    expectedConfigRevision?: number,
) {
    const op = object(operation),
        now = Date.now()
    switch (family) {
        case "responses":
            return applyResponseConfiguration(
                ctx,
                serverId,
                operation as Parameters<typeof applyResponseConfiguration>[2],
                now,
            )
        case "moderation":
            return applyModerationConfiguration(ctx, serverId, op, now)
        case "publishing":
            return applyPublishingConfiguration(ctx, serverId, op, now, identity, context as EventsContext | undefined)
        case "greetings":
            return applyGreetingConfiguration(ctx, serverId, op, now)
        case "tickets":
            return applyTicketConfiguration(ctx, serverId, op)
        case "leveling":
            return applyLevelingConfiguration(ctx, serverId, op, now, {
                actorId: identity.actorId,
                createdAt: identity.createdAt,
            })
        case "milestones":
            return applyMilestonesManagement(ctx, identity, context as EventsContext | undefined, op, now)
        case "suggestions":
            return applySuggestionsConfiguration(ctx, identity, context as EventsContext | undefined, op)
        case "cleanup":
            return applyCleanupManagement(ctx, identity, context as CleanupContext | undefined, op)
        case "events":
            return applyEventsManagement(ctx, identity, context as EventsContext | undefined, op, now)
        case "schedules":
            return applySchedulesManagement(ctx, identity, context as EventsContext | undefined, op, now)
        // Execute bumps the family revision once after this, and the bot reports its native result for that revision
        case "nickname": {
            const nickname = op.type === "set" ? String(op.nickname) : null
            await writeNickname(
                ctx,
                serverId,
                identity.actorId,
                nickname,
                (expectedConfigRevision ?? (await configurationRevision(ctx, serverId, "nickname"))) + 1,
            )
            return { nickname }
        }
        case "voice":
            return applyVoiceManagement(ctx, identity, op)
        case "rolepicker":
            return applyRolePickerConfiguration(ctx, serverId, op)
        case "sticky":
            return applyStickyManagement(ctx, identity, operation as DashboardConfigurationOperationMap["sticky"])
        case "sidebar":
            return applySidebarManagement(
                ctx,
                identity,
                sidebarOperation(
                    decode(
                        SidebarOperation,
                        op.type === "add" ? { type: "add", channelId: op.channelId, name: op.name } : op,
                    ),
                ),
            )
        // The bot applied the order natively before this request, and execute records it
        case "memberlist":
            return {}
        case "temproles":
            return applyTemporaryRoleConfiguration(ctx, serverId, op, identity.actorId, now)
        // Invite jobs carry the list the bot read after it revoked or refreshed, see configurationNative.ts
        case "alerts":
            return applyAlertsManagement(
                ctx,
                serverId,
                identity.actorId,
                operation as Parameters<typeof applyAlertsManagement>[3],
            )
        case "helpdesk":
            return applyHelpDeskManagement(ctx, identity, operation as DashboardConfigurationOperationMap["helpdesk"])
        case "onboarding":
            return applyOnboardingConfiguration(ctx, serverId, op)
        case "presets":
            await applyPreset(ctx, identity, op.name, op.token, change)
            return {}
        case "lfg":
            return {
                settings: await applyLfgSettings(
                    ctx,
                    serverId,
                    (operation as DashboardConfigurationOperationMap["lfg"]).patch,
                ),
            }
        case "showcase":
            return applyShowcaseConfiguration(
                ctx,
                serverId,
                operation as DashboardConfigurationOperationMap["showcase"],
            )
        case "profile":
            return applyProfileConfiguration(ctx, serverId, operation as DashboardConfigurationOperationMap["profile"])
        case "youtube":
            return applyYoutubeManagement(ctx, identity, operation as DashboardConfigurationOperationMap["youtube"])
        case "twitch":
            return applyTwitchManagement(ctx, identity, operation as DashboardConfigurationOperationMap["twitch"])
        // A dashboard lockdown carries the plan the bot read and a restore what the bot did, see configurationNative.ts
        case "lockdown":
            return applyLockdownManagement(
                ctx,
                serverId,
                identity.actorId,
                operation as Parameters<typeof applyLockdownManagement>[3],
                "dashboard",
            )
        case "jail":
            return applyJailManagement(
                ctx,
                serverId,
                identity.actorId,
                operation as Parameters<typeof applyJailManagement>[3],
            )
        case "rights":
            return applyRightsManagement(
                ctx,
                serverId,
                identity.actorId,
                operation as Parameters<typeof applyRightsManagement>[3],
            )
        case "antinuke":
            return applyAntiNukeManagement(
                ctx,
                serverId,
                identity.actorId,
                operation as Parameters<typeof applyAntiNukeManagement>[3],
            )
        case "feeds":
            return applyFeedManagement(ctx, identity, operation as DashboardConfigurationOperationMap["feeds"])
        case "links":
            return {
                settings: await applyLinkPreviewSettings(
                    ctx,
                    serverId,
                    (operation as DashboardConfigurationOperationMap["links"]).patch,
                ),
            }
        case "reminders":
            return {
                settings: await applyReminderSettings(
                    ctx,
                    serverId,
                    (operation as DashboardConfigurationOperationMap["reminders"]).patch,
                ),
            }
        // A start, end, reroll or cancel only records what is wanted, and the giveaway worker does its native work
        case "giveaways":
            return applyGiveawayManagement(
                ctx,
                identity,
                operation as DashboardConfigurationOperationMap["giveaways"],
                actorRoleIds,
            )
        case "counters":
            return applyCounterManagement(ctx, identity, operation as DashboardConfigurationOperationMap["counters"])
        case "boards":
            return applyBoardManagement(ctx, identity, operation as DashboardConfigurationOperationMap["boards"])
        case "commandrules":
            return applyCommandRule(ctx, serverId, operation, now)
    }
}
async function apply(
    ctx: MutationCtx,
    job: Doc<"dashboardConfigurationJobs">,
    resolvedOperation: unknown,
    input: DashboardConfigurationExecuteInput,
    change: Omit<ConfigurationChange, "operation">,
) {
    if (memberFamily(job.family)) fail(403, "Configuration grant mismatch")
    const { operation, context } = await configurationNativeOperation(
            ctx,
            job.serverId,
            job.family,
            resolvedOperation,
            input,
        ),
        identity = {
            serverId: job.serverId,
            actorId: job.actorId,
            createdAt: job.createdAt,
            source: { kind: "job" as const, jobId: job._id },
        }
    try {
        return await applyOperation(
            ctx,
            job.serverId,
            job.family,
            operation,
            identity,
            change,
            context,
            input.actor.roleIds,
            job.expectedConfigRevision,
        )
    } catch (error) {
        // What collides with the saved settings, such as a name in use or a full list, says so itself. The website shows that
        // sentence when it saves directly, and the bot passes on only a REFUSED one
        for (const status of [400, 404, 409, 413, 429, 503, 507])
            if (failedWith(error, status)) {
                const { error: sentence, code } = error.data as { error?: unknown; code?: unknown }
                if (typeof sentence === "string" && sentence !== "Invalid request" && code === undefined)
                    fail(status, sentence, "REFUSED")
            }
        throw error
    }
}
/** A queued job's session while its permission grant holds. Otherwise the job fails and there is none */
async function holdGrant(ctx: MutationCtx, job: Doc<"dashboardConfigurationJobs">, managerAuthorized: boolean) {
    const session = managerAuthorized ? await liveGrant(ctx, job) : null
    if (!session)
        await ctx.db.patch(job._id, {
            state: "failed",
            error: "Manage community permission or sign-in expired. Refresh the page and try again",
            leaseExpiresAt: undefined,
            claimToken: undefined,
        })
    return session
}
/** Whether the family changed incompatibly after the job was queued, which turns the job into a conflict */
async function resolveJobOperation(
    ctx: MutationCtx,
    job: Doc<"dashboardConfigurationJobs">,
): Promise<{ conflict: true } | { conflict: false; operation: unknown }> {
    const family = configurationFamily(job.family),
        revision = await configurationRevision(ctx, job.serverId, family)
    if (revision === job.expectedConfigRevision) return { conflict: false, operation: job.operation }
    const merge = await evaluateConfigurationMerge(
        ctx,
        job.serverId,
        family,
        job.operation,
        job.expectedBase,
        job.expectedFieldRevs,
        job.expectedConfigRevision,
    )
    if (merge.mergeable) return { conflict: false, operation: merge.operation }
    const conflictKeys = merge.conflicts.map((item) => item.key)
    await ctx.db.patch(job._id, {
        state: "conflict",
        error: "Configuration changed after this request was queued",
        ...(conflictKeys.length ? { conflictKeys } : {}),
        leaseExpiresAt: undefined,
        claimToken: undefined,
    })
    return { conflict: true }
}
/** DEFCON 1 allows only the critical operations, and direct commit, claim and execution all refuse the rest */
async function refuseUnderDefcon(
    ctx: MutationCtx,
    serverId: string,
    family: DashboardConfigurationFamily,
    operation: unknown,
) {
    const moderation = await ctx.db
        .query("moderationSettings")
        .withIndex("by_server", (q) => q.eq("serverId", serverId))
        .unique()
    if (moderation?.config.defcon === 1 && !configurationCritical(family, operation))
        fail(403, "This setting cannot be changed while DEFCON 1 is active", "REFUSED")
}
/**
 * The bot claims a queued job before its native work, acquiring a lease and claim token so a retried pass cannot double-run
 * native side effects and a job that is outdated, revoked or forbidden by DEFCON changes nothing in Fluxer
 */
export const claim = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<DashboardConfigurationClaim> => {
        const input = decode(DashboardJobRequest, request),
            id = ctx.db.normalizeId("dashboardConfigurationJobs", input.jobId),
            job = id ? await ctx.db.get(id) : null
        if (!job || job.serverId !== input.serverId || memberFamily(job.family))
            fail(403, "Configuration grant mismatch")
        const now = Date.now()
        if (job.state !== "queued") return { job: publicConfigurationJob(job) }
        const session = await holdGrant(ctx, job, true)
        if (!session) return { job: publicConfigurationJob((await ctx.db.get(job._id))!) }
        const resolved = await resolveJobOperation(ctx, job)
        if (resolved.conflict) return { job: publicConfigurationJob((await ctx.db.get(job._id))!) }
        await refuseUnderDefcon(ctx, job.serverId, configurationFamily(job.family), resolved.operation)
        if (job.leaseExpiresAt !== undefined && job.leaseExpiresAt > now) return { job: publicConfigurationJob(job) }
        const op = object(resolved.operation)
        const category =
            job.family === "tickets" && op.type === "panel-post"
                ? await ctx.db
                      .query("ticketCategories")
                      .withIndex("by_name", (q) =>
                          q
                              .eq("serverId", job.serverId)
                              .eq("config.name", String(op.categoryName).trim().toLowerCase()),
                      )
                      .unique()
                : null
        if (job.family === "tickets" && op.type === "panel-post" && !category) {
            await ctx.db.patch(job._id, {
                state: "failed",
                error: "Ticket category no longer exists",
                leaseExpiresAt: undefined,
                claimToken: undefined,
            })
            return { job: publicConfigurationJob((await ctx.db.get(job._id))!) }
        }
        const claimToken = randomClaimToken()
        await ctx.db.patch(job._id, {
            claimedAt: now,
            leaseExpiresAt: now + CLAIM_LEASE_MS,
            claimToken,
        })
        const link = job.family === "sidebar" ? await readSidebarLink(ctx, job.serverId) : null
        return {
            job: publicConfigurationJob((await ctx.db.get(job._id))!),
            claimToken,
            ...(link ? { channelId: link.channelId } : {}),
            ...(category ? { categoryDescription: category.config.description } : {}),
        }
    },
})
export const execute = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<DashboardConfigurationExecuteResult> => {
        const input = decode(DashboardConfigurationExecuteInput, request)
        const id = ctx.db.normalizeId("dashboardConfigurationJobs", input.jobId),
            job = id ? await ctx.db.get(id) : null
        if (!job || job.serverId !== input.serverId || job.actorId !== input.actorId || memberFamily(job.family))
            fail(403, "Configuration grant mismatch")
        if (job.state !== "queued") return { job: publicConfigurationJob(job) }
        if (job.claimToken !== undefined && input.claimToken !== job.claimToken)
            fail(409, "Configuration job claim mismatch")
        const session = await holdGrant(ctx, job, input.managerAuthorized === true),
            now = Date.now()
        if (!session) return { job: publicConfigurationJob((await ctx.db.get(job._id))!) }
        integer(input.observedAt, Math.max(0, now - 60000), now + 60000)
        await recordCreatorCheck(ctx, job.mcpTokenId, true)
        const resolved = await resolveJobOperation(ctx, job)
        if (resolved.conflict) return { job: publicConfigurationJob((await ctx.db.get(job._id))!) }
        const family = configurationFamily(job.family)
        await refuseUnderDefcon(ctx, job.serverId, family, resolved.operation)
        const change = {
            kind: "dashboard" as const,
            createdAt: job.createdAt,
            actor: {
                userId: job.actorId,
                name: session.userName,
                source: (job.mcpTokenId ? "mcp" : "dashboard") as "mcp" | "dashboard",
            },
        }
        // A preset records each family it changes on its own, so only its own revision moves here
        const result =
            family === "presets"
                ? await apply(ctx, job, resolved.operation, input, change).then(async (value) => {
                      await bumpConfigurationRevision(ctx, job.serverId, "presets")
                      return value
                  })
                : await changeConfiguration(
                      ctx,
                      job.serverId,
                      family,
                      { ...change, operation: resolved.operation },
                      () => apply(ctx, job, resolved.operation, input, change),
                  )
        await ctx.db.patch(job._id, { state: "applied", leaseExpiresAt: undefined, claimToken: undefined })
        return {
            job: publicConfigurationJob((await ctx.db.get(job._id))!),
            ...(family === "events" && "grant" in result && result.grant
                ? { grant: result.grant as EventsDeliveryGrant }
                : {}),
            ...(family === "publishing" && "grant" in result && result.grant
                ? { publishingGrant: result.grant as PublishingGrant }
                : {}),
            ...(family === "tickets" && "panel" in result && result.panel
                ? { ticketPanel: result.panel as TicketPanel }
                : {}),
            ...(family === "tickets" && "replaced" in result && result.replaced
                ? { replacedTicketPanel: result.replaced as TicketPanel }
                : {}),
            ...(family === "temproles" && "grant" in result && result.grant
                ? { temporaryGrant: result.grant as TemporaryRoleGrant }
                : {}),
        }
    },
})
export const failJob = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }) => {
        const input = decode(DashboardConfigurationFailRequest, request),
            id = ctx.db.normalizeId("dashboardConfigurationJobs", input.jobId),
            job = id ? await ctx.db.get(id) : null
        if (!job || job.serverId !== input.serverId || memberFamily(job.family))
            fail(403, "Configuration grant mismatch")
        // The bot names the fix when it knows it, such as a forum without room for the suggestion status tags
        if (job.state === "queued")
            await ctx.db.patch(job._id, {
                state: "failed",
                error:
                    input.reason ??
                    "The bot could not apply this change. Check the bot is online, its permissions and the selected channels and roles, then save again",
                leaseExpiresAt: undefined,
                claimToken: undefined,
            })
        return null
    },
})
export async function dashboardConfigurationPublishingFence(
    ctx: MutationCtx,
    attempt: Doc<"publishingAttempts">,
    value: unknown,
) {
    const input = decode(DashboardPublishingContext, value)
    if (
        attempt.source?.type !== "dashboard-configuration" ||
        input.jobId !== attempt.source.jobId ||
        input.botId !== attempt.botId ||
        input.channelId !== attempt.channelId ||
        input.managerAuthorized !== true ||
        attempt.sourceId !== input.jobId
    )
        fail(403, "Configuration publishing grant mismatch")
    integer(input.observedAt, Math.max(0, Date.now() - 60000), Date.now() + 60000)
    const id = ctx.db.normalizeId("dashboardConfigurationJobs", input.jobId),
        job = id ? await ctx.db.get(id) : null
    if (
        !job ||
        (job.family !== "events" && job.family !== "publishing") ||
        job.serverId !== attempt.serverId ||
        job.actorId !== input.actorId ||
        job.createdAt !== attempt.source.createdAt ||
        job.state !== "applied" ||
        !(await liveGrant(ctx, job)) ||
        (await configurationRevision(ctx, job.serverId, job.family)) !== job.expectedConfigRevision + 1
    )
        fail(403, "Configuration publishing permission expired or changed")
}
