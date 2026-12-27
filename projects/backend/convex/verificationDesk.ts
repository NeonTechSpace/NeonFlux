import { isId } from "@neonflux/contracts/common"
import {
    VerificationDeskAnswerRequest,
    VerificationDeskBeginRequest,
    VerificationDeskFinishRequest,
    VerificationDeskReadyRequest,
    VerificationListFilter,
    type VerificationDeskBeginResult,
    type VerificationDeskReadyResult,
} from "@neonflux/contracts/verification"
import { ConvexError, v } from "convex/values"
import type { DashboardVerificationDesk } from "../dashboard-contracts.js"
import type { Doc } from "./_generated/dataModel.js"
import { internal } from "./_generated/api.js"
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server.js"
import { recordAudit } from "./auditLog.ts"
import { verificationHash } from "./captchaDomain.ts"
import { dashboardSession } from "./dashboard.ts"
import { requireAdministrator } from "./moderationStore.ts"
import { participationAvailability } from "./roleClaims.ts"
import { memberContext } from "./rolesDomain.ts"
import { ownerReferences, readRolesSettings } from "./rolesStore.ts"
import { rulesMet, rulesPanel, rulesStanding } from "./rulesStanding.ts"
import { serviceMutation, serviceQuery } from "./serviceGuard.ts"
import { decode, fail } from "./validation.ts"
import { ringWork } from "./workSignal.ts"

// The members on the verification page of the dashboard. The bot reads them from Fluxer, and only the last list of each person is kept, for a few
// minutes, so there is no copy of who is in a server. Marking someone as verified ends in the same place as a passed check: A solved proof, which
// the bot turns into the role. Taking it back removes the role whoever gave it

/** How long the bot has for a list, and for a change, which Fluxer's role limit can hold back */
const LIST_MS = 20000,
    CHANGE_MS = 120000,
    KEEP_MS = 600000,
    WINDOW_MS = 60000
/** Lists and changes one person may ask for in a minute */
export const DESK_LISTS = 40
export const DESK_CHANGES = 60
const CLEANUP_BATCH = 128
/** How many changes one view answers with */
const SHOWN_CHANGES = 50

const jobsOf = (
    ctx: Pick<QueryCtx, "db">,
    serverId: string,
    actorId: string,
    kind: Doc<"dashboardVerifyJobs">["kind"],
) =>
    ctx.db
        .query("dashboardVerifyJobs")
        .withIndex("by_viewer", (q) => q.eq("serverId", serverId).eq("actorId", actorId).eq("kind", kind))
        .order("desc")
async function jobById(ctx: Pick<QueryCtx, "db">, serverId: string, value: string) {
    const id = ctx.db.normalizeId("dashboardVerifyJobs", value),
        row = id ? await ctx.db.get(id) : null
    if (!row || row.serverId !== serverId) fail(404, "Verification request not found")
    return row
}
/** The posted rules people can accept right now, and why there are none */
async function openRules(ctx: Pick<QueryCtx, "db">, serverId: string) {
    const panel = await rulesPanel(ctx, serverId),
        published = panel?.published,
        roleId = published?.mappings[0]?.roleId
    if (!panel?.enabled || panel.withdrawing || !published || !roleId) fail(409, "Post the rules first")
    if (!(await readRolesSettings(ctx as QueryCtx, serverId))?.config.verificationEnabled)
        fail(409, "Turn verification on first")
    return { panel, published, roleId }
}

export const view = query({
    args: { sessionToken: v.string(), serverId: v.string() },
    handler: async (ctx, { sessionToken, serverId }): Promise<DashboardVerificationDesk> => {
        const session = await dashboardSession(ctx, sessionToken, serverId),
            list = await jobsOf(ctx, serverId, session.userId, "list").first(),
            changes = [
                ...(await jobsOf(ctx, serverId, session.userId, "grant").take(SHOWN_CHANGES)),
                ...(await jobsOf(ctx, serverId, session.userId, "revoke").take(SHOWN_CHANGES)),
            ].sort((a, b) => b.createdAt - a.createdAt)
        const members = await Promise.all(
            (list?.members ?? []).map(async ({ id, name, username, role, staff }) => {
                const { standing, roleId } = await rulesStanding(ctx, serverId, {
                    userId: id,
                    roleIds: role && list?.roleId ? [list.roleId] : [],
                })
                return {
                    id,
                    name,
                    username,
                    standing: staff
                        ? ("staff" as const)
                        : roleId !== list?.roleId || !role
                          ? ("none" as const)
                          : standing === "earlier"
                            ? ("earlier" as const)
                            : rulesMet(standing)
                              ? ("verified" as const)
                              : ("none" as const),
                }
            }),
        )
        return {
            list: list
                ? {
                      requestedAt: list.createdAt,
                      state: list.state,
                      filter: list.filter!,
                      text: list.text!,
                      offset: list.offset!,
                      members,
                      ...(list.next !== undefined ? { next: list.next } : {}),
                      ...(list.failure ? { failure: list.failure } : {}),
                  }
                : null,
            // The newest change of each member says how it stands
            changes: [...new Map(changes.reverse().map((row) => [row.memberId!, row])).values()].map((row) => ({
                memberId: row.memberId!,
                kind: row.kind as "grant" | "revoke",
                state: row.state,
                createdAt: row.createdAt,
                ...(row.error ? { error: row.error } : {}),
            })),
        }
    },
})

async function allowance(
    ctx: MutationCtx,
    serverId: string,
    actorId: string,
    kinds: readonly Doc<"dashboardVerifyJobs">["kind"][],
    limit: number,
    now: number,
) {
    let recent = 0
    for (const kind of kinds)
        recent += (
            await ctx.db
                .query("dashboardVerifyJobs")
                .withIndex("by_viewer", (q) =>
                    q
                        .eq("serverId", serverId)
                        .eq("actorId", actorId)
                        .eq("kind", kind)
                        .gt("createdAt", now - WINDOW_MS),
                )
                .take(limit)
        ).length
    if (recent >= limit) fail(429, "That was a lot at once. Wait a minute")
}
export const list = mutation({
    args: { sessionToken: v.string(), serverId: v.string(), filter: v.string(), text: v.string(), offset: v.number() },
    handler: async (ctx, { sessionToken, serverId, ...input }) => {
        const session = await dashboardSession(ctx, sessionToken, serverId),
            now = Date.now(),
            filter = decode(VerificationListFilter, input.filter),
            text = input.text.trim().slice(0, 100)
        if (!Number.isSafeInteger(input.offset) || input.offset < 0) fail(400, "Invalid member list")
        const { roleId } = await openRules(ctx, serverId)
        await allowance(ctx, serverId, session.userId, ["list"], DESK_LISTS, now)
        // Older lists stay only to count how many were asked for, without the members in them
        for (const old of await jobsOf(ctx, serverId, session.userId, "list").take(DESK_LISTS))
            if (old.state === "queued" || old.members?.length)
                await ctx.db.patch(old._id, {
                    state: old.state === "queued" ? "failed" : old.state,
                    members: [],
                    cleanupAt: now + WINDOW_MS,
                })
        await ctx.db.insert("dashboardVerifyJobs", {
            serverId,
            actorId: session.userId,
            actorName: session.userName,
            kind: "list",
            state: "queued",
            filter,
            text,
            offset: input.offset,
            roleId,
            members: [],
            createdAt: now,
            expiresAt: now + LIST_MS,
            cleanupAt: now + KEEP_MS,
        })
        await ringWork(ctx)
        return { requestedAt: now }
    },
})
export const change = mutation({
    args: {
        sessionToken: v.string(),
        serverId: v.string(),
        memberId: v.string(),
        kind: v.union(v.literal("grant"), v.literal("revoke")),
    },
    handler: async (ctx, { sessionToken, serverId, memberId, kind }) => {
        const session = await dashboardSession(ctx, sessionToken, serverId),
            now = Date.now()
        if (!isId(memberId)) fail(400, "Invalid member")
        await openRules(ctx, serverId)
        await allowance(ctx, serverId, session.userId, ["grant", "revoke"], DESK_CHANGES, now)
        const running = await ctx.db
            .query("dashboardVerifyJobs")
            .withIndex("by_live_work", (q) => q.eq("serverId", serverId).eq("state", "queued").gt("expiresAt", now))
            .filter((q) => q.eq(q.field("memberId"), memberId))
            .first()
        if (running) fail(409, "Someone is changing this member right now")
        await ctx.db.insert("dashboardVerifyJobs", {
            serverId,
            actorId: session.userId,
            actorName: session.userName,
            kind,
            state: "queued",
            memberId,
            createdAt: now,
            expiresAt: now + CHANGE_MS,
            cleanupAt: now + KEEP_MS,
        })
        await ringWork(ctx)
        return null
    },
})

export const ready = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<VerificationDeskReadyResult> => {
        const { serverId } = decode(VerificationDeskReadyRequest, request)
        const rows = await ctx.db
            .query("dashboardVerifyJobs")
            .withIndex("by_live_work", (q) =>
                q.eq("serverId", serverId).eq("state", "queued").gt("expiresAt", Date.now()),
            )
            .take(10)
        return {
            jobs: rows.map((row) =>
                row.kind === "staff"
                    ? { id: row._id, kind: row.kind, roleId: row.roleId! }
                    : row.kind === "list"
                      ? {
                            id: row._id,
                            actorId: row.actorId,
                            kind: row.kind,
                            filter: row.filter!,
                            text: row.text!,
                            offset: row.offset!,
                            roleId: row.roleId!,
                        }
                      : { id: row._id, actorId: row.actorId, kind: row.kind, memberId: row.memberId! },
            ),
        }
    },
})
export const answer = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }) => {
        const input = decode(VerificationDeskAnswerRequest, request, "Invalid member list"),
            row = await jobById(ctx, input.serverId, input.id)
        if (row.kind !== "list" || row.state !== "queued") return null
        await ctx.db.patch(
            row._id,
            input.answer.ok
                ? {
                      state: "done",
                      members: [...input.answer.members],
                      ...(input.answer.next !== undefined ? { next: input.answer.next } : {}),
                  }
                : { state: "failed", failure: input.answer.failure },
        )
        return null
    },
})

const NO_ACCESS = "Manage community permission or sign-in expired. Refresh the page and try again"
/** Whether a revoke someone asked for on the website is why this member's role is taken back */
async function revokeAsked(ctx: Pick<QueryCtx, "db">, serverId: string, jobId: string, memberId: string) {
    const id = ctx.db.normalizeId("dashboardVerifyJobs", jobId),
        row = id ? await ctx.db.get(id) : null
    return (
        row?.serverId === serverId &&
        row.kind === "revoke" &&
        row.memberId === memberId &&
        row.state === "queued" &&
        row.roleId !== undefined &&
        row.expiresAt > Date.now()
    )
}
/** Roles are taken back by an administrator, or by a revoke on the website, which the bot checked against the person who asked for it */
export async function requireWithdrawal(
    ctx: QueryCtx | MutationCtx,
    serverId: string,
    operation: { readonly type: string; readonly jobId?: string | undefined },
    memberId: string,
    actor: unknown,
) {
    if (operation.jobId !== undefined && (await revokeAsked(ctx, serverId, operation.jobId, memberId))) return
    await requireAdministrator(ctx, serverId, actor, true)
}
export const begin = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<VerificationDeskBeginResult> => {
        const input = decode(VerificationDeskBeginRequest, request),
            { serverId } = input,
            row = await jobById(ctx, serverId, input.id),
            member = memberContext(input.context),
            now = Date.now()
        const end = async (error: string) => {
            await ctx.db.patch(row._id, { state: "failed", error })
            return { type: "ended" as const }
        }
        if (row.state !== "queued" || (row.kind !== "grant" && row.kind !== "revoke") || row.expiresAt <= now)
            return { type: "ended" }
        if (!input.allowed) return end(NO_ACCESS)
        if (member.userId !== row.memberId) return end("NeonFlux read another member. Try again")
        if (member.isBot) return end("Bots do not verify")
        try {
            const { panel, published, roleId } = await openRules(ctx, serverId)
            const { standing, acknowledgment, owner } = await rulesStanding(ctx, serverId, member)
            if (row.kind === "revoke") {
                // From here on the job lets the bot take the role back, see revokeAsked
                await ctx.db.patch(row._id, { roleId })
                const own = `panel:${panel.name}:`,
                    keys = new Set(
                        (owner ? await ownerReferences(ctx, owner._id) : [])
                            .map((ref) => ref.consumerKey)
                            .filter((key) => key.startsWith(own)),
                    )
                if (acknowledgment) await ctx.db.delete(acknowledgment._id)
                return {
                    type: "revoke",
                    roleId,
                    consumerKeys: [...keys].slice(0, 100),
                    message: {
                        channelId: published.channelId,
                        messageId: published.messageId,
                        emoji: published.mappings[0]!.emoji,
                    },
                }
            }
            if (rulesMet(standing) && member.roleIds.includes(roleId)) {
                await finished(ctx, row, true)
                return { type: "ended" }
            }
            await participationAvailability(ctx, serverId, member)
            // Links the member still has are of no use any more
            for (const link of await ctx.db
                .query("verificationLinks")
                .withIndex("by_member", (q) => q.eq("serverId", serverId).eq("userId", member.userId))
                .take(50))
                if (link.status === "issued" || link.status === "started")
                    await ctx.db.patch(link._id, { status: "expired", motionSeed: undefined, motionDraw: undefined })
            const id = await ctx.db.insert("verificationLinks", {
                serverId,
                userId: member.userId,
                joinedAt: member.joinedAt,
                panelName: panel.name,
                rulesRevision: published.revision,
                publishedMessageId: published.messageId,
                // No link leads here. The proof is the decision of the person who manages the server
                linkHash: await verificationHash(crypto.randomUUID().replaceAll("-", "")),
                sourceId: "",
                createdAt: now,
                linkExpiresAt: now,
                expiresAt: now + 86400000,
                status: "solved",
                solvedAt: now,
                solveExpiresAt: now,
                attempts: 0,
                reviewedBy: row.actorId,
                reviewedAt: now,
            })
            await ctx.db.patch(id, { sourceId: `verify_${id}` })
            await ctx.scheduler.runAt(now + 86400000, internal.verification.expire, { challengeId: id })
            return {
                type: "grant",
                request: {
                    challengeId: id,
                    userId: member.userId,
                    joinedAt: member.joinedAt,
                    panelName: panel.name,
                    revision: published.revision,
                    messageId: published.messageId,
                },
            }
        } catch (error) {
            const data = error instanceof ConvexError ? (error.data as { status?: number; error?: unknown }) : null
            if (data?.status === 403)
                return end(
                    "A timeout, quarantine, jail or the DEFCON level keeps this member from every role right now",
                )
            if (data?.status === 409 && typeof data.error === "string") return end(data.error)
            throw error
        }
    },
})
async function finished(ctx: MutationCtx, row: Doc<"dashboardVerifyJobs">, role: boolean) {
    await ctx.db.patch(row._id, { state: "done" })
    // Every open list shows it, whoever made the change
    for (const open of await ctx.db
        .query("dashboardVerifyJobs")
        .withIndex("by_kind", (q) => q.eq("serverId", row.serverId).eq("kind", "list"))
        .order("desc")
        .take(20))
        if (open.members?.some((member) => member.id === row.memberId && member.role !== role))
            await ctx.db.patch(open._id, {
                members: open.members.map((member) => (member.id === row.memberId ? { ...member, role } : member)),
            })
    await recordAudit(
        ctx,
        row.serverId,
        { userId: row.actorId, name: row.actorName, source: "dashboard" },
        {
            kind: "setting",
            feature: "roles",
            setting: "verification",
            summary:
                row.kind === "grant"
                    ? `Marked member ${row.memberId} as verified`
                    : `Took verification back from member ${row.memberId}`,
        },
    )
}
export const finish = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }) => {
        const input = decode(VerificationDeskFinishRequest, request),
            row = await jobById(ctx, input.serverId, input.id)
        if (row.state !== "queued" || row.kind === "list") return null
        if (input.error) await ctx.db.patch(row._id, { state: "failed", error: input.error })
        else if (row.kind === "staff") await ctx.db.patch(row._id, { state: "done" })
        else await finished(ctx, row, row.kind === "grant")
        return null
    },
})

export async function cleanupVerificationDesk(ctx: MutationCtx, now: number) {
    const old = await ctx.db
        .query("dashboardVerifyJobs")
        .withIndex("by_cleanup", (q) => q.lte("cleanupAt", now))
        .take(CLEANUP_BATCH)
    for (const row of old) await ctx.db.delete(row._id)
    return { more: old.length === CLEANUP_BATCH }
}
