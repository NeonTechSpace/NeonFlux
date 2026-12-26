import { v } from "convex/values"
import {
    AppealMemberRequest,
    AppealStaffRequest,
    type AppealMemberResult,
    type AppealStaffResult,
} from "@neonflux/contracts/appeal"
import type { ModerationSettings } from "@neonflux/contracts/moderation"
import type { MutationCtx } from "./_generated/server.js"
import { serviceMutation } from "./serviceGuard.ts"
import { actor, authorize, retentionUntil } from "./moderationDomain.ts"
import { caseByNo, config, publicAppeal, receipt, state } from "./moderationStore.ts"
import type { Doc } from "./_generated/dataModel.js"
import { metadataEvent } from "./metadataLogsDomain.ts"
import { admitMetadata, resolveModerationLogChannel } from "./metadataLogsStore.ts"
import { ringWork } from "./workSignal.ts"
import { decode, fail, source } from "./validation.ts"

// Ten appeals, newest first, and where the next page starts when there are more
const appealPage = (rows: Doc<"moderationAppeals">[]) => {
    const selected = rows.slice(0, 10)
    return {
        duplicate: false as const,
        type: "appeals" as const,
        appeals: selected.map(publicAppeal),
        ...(rows.length > 10 ? { nextBeforeAppealNo: selected.at(-1)!.appealNo } : {}),
    }
}
// Ten waiting appeals, oldest first, and where the next page starts when there are more
const queuePage = (rows: Doc<"moderationAppeals">[]) => {
    const selected = rows.slice(0, 10)
    return {
        duplicate: false as const,
        type: "appeals" as const,
        appeals: selected.map(publicAppeal),
        ...(rows.length > 10 ? { nextAfterAppealNo: selected.at(-1)!.appealNo } : {}),
    }
}
const eligible = (row: { action: string; outcome: string; erased: boolean; voided: boolean }) =>
    !row.erased &&
    !row.voided &&
    row.outcome !== "failed" &&
    ["warn", "kick", "ban", "timeout", "quarantine", "jail"].includes(row.action)
/** Why an appeal that is no longer open takes no further change */
const closed = (row: Doc<"moderationAppeals">) => `Appeal #${row.appealNo} was already ${row.status}`
export const member = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<AppealMemberResult> => {
        const input = decode(AppealMemberRequest, request)
        const now = Date.now()
        const identity = source(input, now)
        const userId = input.requesterId
        const op = input.operation
        if (!input.privateChannelVerified) fail(403, "Private channel required")
        const current = await state(ctx, identity.serverId)
        const settings = config(current)
        if (!settings.appealsEnabled) fail(403, "Appeals are off in this server. Ask a moderator", "REFUSED")
        if (settings.defcon === 1) fail(403, "Appeals are paused while DEFCON 1 is on. Try again later", "REFUSED")
        const claim = await receipt(ctx, identity.serverId, `appeal:${identity.messageId}`, now)
        if (claim.duplicate) return { duplicate: true }
        if (op.type === "cases") {
            const before = op.beforeCaseNo ?? Number.MAX_SAFE_INTEGER
            // Automod logs and deletes also name the member, so the page skips them while reading. A long run of them
            // ends the page early, and the next page starts after the last case read
            const rows: Doc<"moderationCases">[] = []
            let scanned = 0
            let lastScanned: number | undefined
            for await (const row of ctx.db
                .query("moderationCases")
                .withIndex("by_server_user", (q) =>
                    q.eq("serverId", identity.serverId).eq("targetId", userId).lt("caseNo", before),
                )
                .order("desc")) {
                lastScanned = row.caseNo
                if (eligible(row)) rows.push(row)
                if (rows.length > 10 || ++scanned >= 200) break
            }
            const selected = rows.slice(0, 10)
            const next = rows.length > 10 ? selected.at(-1)!.caseNo : scanned >= 200 ? lastScanned : undefined
            const cases = selected.map((row) => ({
                caseNo: row.caseNo,
                action: row.action as "warn" | "kick" | "ban" | "timeout" | "quarantine" | "jail",
                createdAt: row.createdAt,
                outcome: row.outcome as "pending" | "succeeded" | "failed" | "uncertain",
                reason: row.reason,
            }))
            return {
                duplicate: false,
                type: "cases",
                cases,
                ...(next !== undefined ? { nextBeforeCaseNo: next } : {}),
            }
        }
        if (op.type === "list") {
            const rows = await ctx.db
                .query("moderationAppeals")
                .withIndex("by_server_user", (q) =>
                    q
                        .eq("serverId", identity.serverId)
                        .eq("userId", userId)
                        .lt("appealNo", op.beforeAppealNo ?? Number.MAX_SAFE_INTEGER),
                )
                .order("desc")
                .take(11)
            return appealPage(rows)
        }
        if (op.type === "submit") {
            const caseNo = op.caseNo
            const row = await caseByNo(ctx, identity.serverId, caseNo)
            if (row.targetId !== userId) fail(404, "Case not found")
            if (!eligible(row))
                fail(
                    409,
                    "That case cannot be appealed. Only a warning, kick, ban, timeout, quarantine or jail that took effect and was not voided can",
                    "REFUSED",
                )
            const prior = await ctx.db
                .query("moderationAppeals")
                .withIndex("by_case_user", (q) =>
                    q.eq("serverId", identity.serverId).eq("caseNo", caseNo).eq("userId", userId),
                )
                .take(21)
            if (prior.some((a) => a.status === "open"))
                fail(
                    409,
                    "You already have an open appeal for that case. Wait for the answer or withdraw it first",
                    "REFUSED",
                )
            if (prior.length >= 20) fail(429, "You have appealed that case 20 times, the most allowed", "REFUSED")
            const next = await state(ctx, identity.serverId)
            const appealNo = next.nextAppealNo
            await ctx.db.patch(next._id, { nextAppealNo: appealNo + 1 })
            const id = await ctx.db.insert("moderationAppeals", {
                serverId: identity.serverId,
                appealNo,
                caseNo,
                userId,
                text: op.text,
                createdAt: now,
                status: "open",
                erased: false,
            })
            const admitted = await admitMetadata(
                ctx,
                identity.serverId,
                metadataEvent(
                    {
                        category: "moderation",
                        type: "mod-appeal",
                        source: { kind: "mod-appeal", appealNo, stage: "submitted" },
                        observedAt: now,
                        actor: { kind: "event", userId },
                        resourceIds: [userId],
                        changedFields: [],
                        count: 1,
                        outcome: "observed",
                        details: { appealNo, caseNo, action: "submitted" },
                    },
                    true,
                ),
            )
            if (admitted.admitted) await ringWork(ctx)
            // The metadata log tells staff when it takes appeals. Otherwise the bot posts in the staff log channel
            const destination =
                input.postsAppeals && !admitted.admitted
                    ? await resolveModerationLogChannel(ctx, identity.serverId)
                    : null
            return {
                duplicate: false,
                type: "appeal",
                appeal: publicAppeal((await ctx.db.get(id))!),
                ...(destination?.mode === "legacy" ? { logChannelId: destination.channelId } : {}),
            }
        }
        const row = await ctx.db
            .query("moderationAppeals")
            .withIndex("by_server_appeal", (q) => q.eq("serverId", identity.serverId).eq("appealNo", op.appealNo))
            .unique()
        if (!row || row.userId !== userId) fail(404, "Appeal not found")
        if (op.type === "withdraw") {
            if (row.status !== "open") fail(409, closed(row), "REFUSED")
            await ctx.db.patch(row._id, {
                status: "withdrawn",
                decidedAt: now,
                expiresAt: retentionUntil(settings, now),
            })
        }
        return { duplicate: false, type: "appeal", appeal: publicAppeal((await ctx.db.get(row._id))!) }
    },
})
export async function applyAppealDecision(
    ctx: MutationCtx,
    input: {
        serverId: string
        settings: ModerationSettings
        actorId: string
        actorIsOwner: boolean
        appealNo: number
        decision: "accepted" | "rejected"
        reason: string
        now: number
    },
) {
    const { serverId, settings, actorId, actorIsOwner, appealNo, decision, reason, now } = input
    const row = await ctx.db
        .query("moderationAppeals")
        .withIndex("by_server_appeal", (q) => q.eq("serverId", serverId).eq("appealNo", appealNo))
        .unique()
    if (!row) fail(404, "Appeal not found")
    if (row.userId === actorId && !actorIsOwner)
        fail(403, `Appeal #${appealNo} is yours, so another member of staff has to decide it`, "REFUSED")
    if (row.status !== "open") fail(409, closed(row), "REFUSED")
    await ctx.db.patch(row._id, {
        status: decision,
        decisionReason: row.erased ? "[Erased by owner]" : reason,
        decidedAt: now,
        decidedBy: actorId,
        expiresAt: retentionUntil(settings, now),
    })
    const admitted = await admitMetadata(
        ctx,
        serverId,
        metadataEvent(
            {
                category: "moderation",
                type: "mod-appeal",
                source: { kind: "mod-appeal", appealNo: row.appealNo, stage: "decided" },
                observedAt: now,
                actor: { kind: "configuration", userId: actorId },
                resourceIds: [row.userId],
                changedFields: [],
                count: 1,
                outcome: "accepted",
                details: { appealNo: row.appealNo, caseNo: row.caseNo, action: decision },
            },
            true,
        ),
    )
    if (admitted.admitted) await ringWork(ctx)
    return publicAppeal((await ctx.db.get(row._id))!)
}

export const staff = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<AppealStaffResult> => {
        const input = decode(AppealStaffRequest, request)
        const now = Date.now()
        const identity = source(input, now)
        const who = actor(input.actor)
        const op = input.operation
        if (!input.privateChannelVerified) fail(403, "Private channel required")
        const settings = config(await state(ctx, identity.serverId))
        authorize(who, settings, "appeals", op.type !== "decide")
        const claim = await receipt(ctx, identity.serverId, `manual:${identity.messageId}`, now)
        if (claim.duplicate) return { duplicate: true }
        // What the appealed case did, so the card can name the command that undoes it
        const caseOf = async ({ caseNo }: { caseNo: number }) => {
            const row = input.namesCase
                ? await ctx.db
                      .query("moderationCases")
                      .withIndex("by_server_case", (q) => q.eq("serverId", identity.serverId).eq("caseNo", caseNo))
                      .unique()
                : null
            return row && !row.voided ? { caseAction: row.action } : {}
        }
        if (op.type === "list") {
            return appealPage(
                await ctx.db
                    .query("moderationAppeals")
                    .withIndex("by_server_appeal", (q) =>
                        q
                            .eq("serverId", identity.serverId)
                            .lt("appealNo", op.beforeAppealNo ?? Number.MAX_SAFE_INTEGER),
                    )
                    .order("desc")
                    .take(11),
            )
        }
        if (op.type === "queue") {
            return queuePage(
                await ctx.db
                    .query("moderationAppeals")
                    .withIndex("by_server_status", (q) =>
                        q
                            .eq("serverId", identity.serverId)
                            .eq("status", "open")
                            .gt("appealNo", op.afterAppealNo ?? 0),
                    )
                    .order("asc")
                    .take(11),
            )
        }
        if (op.type === "show") {
            const row = await ctx.db
                .query("moderationAppeals")
                .withIndex("by_server_appeal", (q) => q.eq("serverId", identity.serverId).eq("appealNo", op.appealNo))
                .unique()
            if (!row) fail(404, "Appeal not found")
            return { duplicate: false, type: "appeal", appeal: publicAppeal(row), ...(await caseOf(row)) }
        }
        const appeal = await applyAppealDecision(ctx, {
            serverId: identity.serverId,
            settings,
            actorId: who.userId,
            actorIsOwner: who.isOwner,
            appealNo: op.appealNo,
            decision: op.decision,
            reason: op.reason,
            now,
        })
        return { duplicate: false, type: "appeal", appeal, ...(await caseOf(appeal)) }
    },
})
