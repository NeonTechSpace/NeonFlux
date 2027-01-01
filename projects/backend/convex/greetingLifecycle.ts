import { v } from "convex/values"
import {
    GreetingsDeferRequest,
    GreetingsDispatchRequest,
    GreetingsOutcomeRequest,
    GreetingsReserveRequest,
    type GreetingsBinding,
    type GreetingsContext,
    type GreetingsDeferResult,
    type GreetingsDelivery,
    type GreetingsDispatchResult,
    type GreetingsMember,
    type GreetingsOutcomeResult,
    type GreetingsReserveResult,
} from "@neonflux/contracts/greetings"
import type { MutationCtx, QueryCtx } from "./_generated/server.js"
import type { Doc } from "./_generated/dataModel.js"
import { serviceMutation } from "./serviceGuard.ts"
import { canonicalPublishingContent } from "./publishingDomain.ts"
import { rolesAcknowledgment, readRolesSettings } from "./rolesStore.ts"
import { participationAvailability } from "./roleClaims.ts"
import { decode, fail, requireServer } from "./validation.ts"
import {
    defaultGreetings,
    greetingContext,
    GREETING_DAY,
    GREETING_WINDOW,
    GREETING_NATIVE,
    GREETING_MARGIN,
    GREETING_BATCH,
    nextGreetingAt,
} from "./greetingsDomain.ts"
/** Greetings of a channel NeonFlux cannot post in that are put off together */
const CHANNEL_BATCH = 100
/** From the first refusal of its channel on a greeting has a day left, so a channel repaired weeks later greets nobody who has long settled in */
const lastDay = (row: Doc<"greetingDeliveries">, now: number) => ({
    pendingExpiresAt: Math.min(row.pendingExpiresAt, now + GREETING_DAY),
})
type GreetingRead = MutationCtx | QueryCtx
export const readGreetingSettings = (ctx: GreetingRead, serverId: string) =>
    ctx.db
        .query("greetingSettings")
        .withIndex("by_server", (q) => q.eq("serverId", serverId))
        .unique()
export async function greetingState(ctx: MutationCtx, serverId: string) {
    const old = await readGreetingSettings(ctx, serverId)
    if (old) return old
    const id = await ctx.db.insert("greetingSettings", {
        serverId,
        config: defaultGreetings(),
        activatedAt: { welcome: 0, dm: 0, goodbye: 0 },
        nextGeneration: 1,
        nextDeliveryNo: 1,
        nextClaimAt: 0,
    })
    return (await ctx.db.get(id))!
}
export const greetingMemberRow = (ctx: GreetingRead, serverId: string, userId: string) =>
    ctx.db
        .query("greetingMembers")
        .withIndex("by_server_user", (q) => q.eq("serverId", serverId).eq("userId", userId))
        .unique()
export function publicGreetingMember(row: Doc<"greetingMembers">): GreetingsMember {
    return {
        userId: row.userId,
        joinedAt: row.joinedAt,
        generation: row.generation,
        present: row.present,
        observedAt: row.observedAt,
        expiresAt: row.expiresAt,
    }
}
export function publicGreetingDelivery(row: Doc<"greetingDeliveries">): GreetingsDelivery {
    return {
        deliveryId: row._id,
        deliveryNo: row.deliveryNo,
        route: row.route,
        routeRevision: row.routeRevision,
        userId: row.userId,
        joinedAt: row.joinedAt,
        memberGeneration: row.memberGeneration,
        state: row.state,
        createdAt: row.createdAt,
        pendingExpiresAt: row.pendingExpiresAt,
        nextCheckAt: row.nextCheckAt,
        ...(row.reason ? { reason: row.reason } : {}),
        ...(row.grant ? { grant: row.grant } : {}),
        ...(row.claimedAt !== undefined ? { claimedAt: row.claimedAt } : {}),
        ...(row.finishedAt !== undefined ? { finishedAt: row.finishedAt } : {}),
        ...(row.noDispatch ? { noDispatch: true } : {}),
        ...(row.messageId ? { messageId: row.messageId } : {}),
        ...(row.channelId ? { channelId: row.channelId } : {}),
    }
}
async function greetingDelivery(ctx: GreetingRead, serverId: string, deliveryId: string) {
    const id = ctx.db.normalizeId("greetingDeliveries", deliveryId),
        row = id ? await ctx.db.get(id) : null
    if (!row || row.serverId !== serverId)
        fail(404, "That delivery was not found. Check the delivery number", "REFUSED")
    return row
}
async function boundGreeting(ctx: GreetingRead, input: GreetingsBinding) {
    requireServer(input.serverId)
    const row = await greetingDelivery(ctx, input.serverId, input.deliveryId)
    if (
        input.route !== row.route ||
        input.routeRevision !== row.routeRevision ||
        input.userId !== row.userId ||
        input.joinedAt !== row.joinedAt ||
        input.memberGeneration !== row.memberGeneration
    )
        fail(409, "Greeting binding changed")
    return row
}
export async function finishGreeting(
    ctx: MutationCtx,
    row: Doc<"greetingDeliveries">,
    state: "sent" | "failed" | "uncertain" | "cancelled" | "expired",
    reason?: Doc<"greetingDeliveries">["reason"],
    noDispatch = false,
) {
    const settings = await greetingState(ctx, row.serverId),
        now = Date.now()
    await ctx.db.patch(row._id, {
        state,
        active: false,
        finishedAt: now,
        expiresAt: now + settings.config.retentionDays * GREETING_DAY,
        ...(reason ? { reason } : {}),
        ...(noDispatch ? { noDispatch: true } : {}),
    })
}
export async function currentGreeting(ctx: MutationCtx, row: Doc<"greetingDeliveries">) {
    const state = await greetingState(ctx, row.serverId),
        member = await greetingMemberRow(ctx, row.serverId, row.userId),
        config = state.config.routes[row.route],
        now = Date.now()
    if (row.claimedAt !== undefined) return { member, config, valid: true }
    if (now >= row.pendingExpiresAt) {
        await finishGreeting(ctx, row, "expired", "lifetime", true)
        return { member, config, valid: false }
    }
    if (!config.enabled || config.revision !== row.routeRevision) {
        await finishGreeting(ctx, row, "cancelled", "configuration", true)
        return { member, config, valid: false }
    }
    if (
        !member ||
        member.expiresAt <= now ||
        member.generation !== row.memberGeneration ||
        member.joinedAt !== row.joinedAt ||
        member.present !== (row.route !== "goodbye")
    ) {
        await finishGreeting(ctx, row, "cancelled", "membership", true)
        return { member, config, valid: false }
    }
    return { member, config, valid: true }
}
async function greetingEligible(ctx: GreetingRead, row: Doc<"greetingDeliveries">, context: GreetingsContext) {
    const member = context.member
    if (
        !context.botAuthorized ||
        row.userId === context.botId ||
        (row.route === "goodbye"
            ? !context.memberAbsent
            : !member || member.userId !== row.userId || member.joinedAt !== row.joinedAt || member.isBot)
    )
        return false
    if (row.route !== "dm" && context.channelId !== row.channelId) return false
    try {
        await participationAvailability(ctx, row.serverId, {
            userId: row.userId,
            joinedAt: row.joinedAt,
            isBot: false,
            roleIds: member?.roleIds ?? [],
            timeoutUntil: member?.timeoutUntil ?? null,
            botId: context.botId,
            botAuthorized: true,
            roles: [],
        })
    } catch {
        return false
    }
    if (row.timing === "verified" && row.route !== "goodbye") {
        const settings = await readRolesSettings(ctx, row.serverId),
            panel = await ctx.db
                .query("rolePanels")
                .withIndex("by_server_kind", (q) => q.eq("serverId", row.serverId).eq("kind", "verification"))
                .unique()
        if (!settings?.config.verificationEnabled || !panel?.enabled || panel.withdrawing || !panel.published)
            return false
        const ack = await rolesAcknowledgment(ctx, row.serverId, row.userId, row.joinedAt, member!.roleIds)
        if (!ack.acknowledged || !ack.accessConfirmed || !ack.accessRolePresent) return false
    }
    return true
}
/** Has the member's waiting greetings looked at now, and answers whether there was one */
export async function wakeGreetings(ctx: MutationCtx, serverId: string, userId: string, joinedAt: string) {
    const rows = await ctx.db
        .query("greetingDeliveries")
        .withIndex("by_member_epoch_state", (q) =>
            q.eq("serverId", serverId).eq("userId", userId).eq("joinedAt", joinedAt).eq("state", "waiting"),
        )
        .take(4)
    const active = rows.filter((row) => row.active)
    for (const row of active) await ctx.db.patch(row._id, { state: "ready", nextCheckAt: Date.now() })
    return active.length > 0
}
export const reserve = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<GreetingsReserveResult> => {
        const input = decode(GreetingsReserveRequest, request),
            row = await boundGreeting(ctx, input),
            now = Date.now(),
            context = greetingContext(input.context, now, row.userId)
        if (!row.active) return { status: "terminal" }
        if (row.claimedAt !== undefined) return { status: "terminal" }
        const current = await currentGreeting(ctx, row)
        if (!current.valid) return { status: now >= row.pendingExpiresAt ? "expired" : "cancelled" }
        if (context.observedAt < current.member!.observedAt) fail(409, "Greeting observation is stale")
        if (row.state === "reserved" && row.grant) return { status: "reserved", grant: row.grant }
        if (now < row.nextCheckAt) return { status: "waiting" }
        if (!(await greetingEligible(ctx, row, context))) {
            await ctx.db.patch(row._id, {
                state: row.timing === "verified" ? "waiting" : "ready",
                reason: row.timing === "verified" ? "verification" : "eligibility",
                nextCheckAt: now + 60000,
            })
            return { status: "waiting" }
        }
        const { mentions } = (await greetingState(ctx, row.serverId)).config.routes[row.route]
        const grant = {
            deliveryId: row._id,
            deliveryNo: row.deliveryNo,
            route: row.route,
            routeRevision: row.routeRevision,
            templateName: row.templateName,
            templateRevision: row.templateRevision,
            userId: row.userId,
            joinedAt: row.joinedAt,
            memberGeneration: row.memberGeneration,
            botId: context.botId,
            content: row.content,
            canonicalContent: canonicalPublishingContent(row.content),
            dispatchExpiresAt: now + GREETING_WINDOW,
            nativeDeadlineMs: GREETING_NATIVE as 5000,
            ...(row.channelId ? { channelId: row.channelId } : {}),
            ...(mentions ? { mentions } : {}),
        }
        await ctx.db.patch(row._id, { state: "reserved", grant })
        return { status: "reserved", grant }
    },
})
export const dispatch = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<GreetingsDispatchResult> => {
        const input = decode(GreetingsDispatchRequest, request),
            row = await boundGreeting(ctx, input),
            now = Date.now(),
            context = greetingContext(input.context, now, row.userId),
            capability = input.claimToken,
            settings = await greetingState(ctx, row.serverId)
        if (!row.grant) fail(409, "Greeting was not reserved")
        const denied = {
            claimed: false,
            dispatchExpiresAt: row.grant.dispatchExpiresAt,
            nativeDeadlineMs: 5000 as const,
            nextClaimAt: settings.nextClaimAt,
        }
        if (!row.active || row.state !== "reserved" || row.claimedAt !== undefined) return denied
        if (now >= row.grant.dispatchExpiresAt) {
            await finishGreeting(ctx, row, "failed", "lifetime", true)
            return denied
        }
        const current = await currentGreeting(ctx, row)
        if (
            !current.valid ||
            context.observedAt < current.member!.observedAt ||
            context.botId !== row.grant.botId ||
            !(await greetingEligible(ctx, row, context))
        )
            return denied
        if (now < settings.nextClaimAt) return denied
        const nextClaimAt = nextGreetingAt(now, settings.nextClaimAt, settings.config.claimsPerMinute)
        await ctx.db.patch(row._id, { claimedAt: now, claimToken: capability })
        await ctx.db.patch(settings._id, { nextClaimAt })
        return { claimed: true, dispatchExpiresAt: row.grant.dispatchExpiresAt, nativeDeadlineMs: 5000, nextClaimAt }
    },
})
export const outcome = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<GreetingsOutcomeResult> => {
        const input = decode(GreetingsOutcomeRequest, request),
            row = await boundGreeting(ctx, input),
            capability = input.claimToken,
            { messageId, channelId } = input
        if (
            row.claimedAt === undefined
                ? capability !== undefined || input.outcome !== "failed" || input.noDispatch !== true
                : capability !== row.claimToken
        )
            fail(409, "Greeting claim mismatch")
        if (messageId && row.route !== "dm" && channelId !== row.channelId) fail(409, "Greeting destination changed")
        if (row.messageId && messageId && (row.messageId !== messageId || row.channelId !== channelId))
            fail(409, "Greeting identity changed")
        if (!row.active) {
            if (row.state === "uncertain" && messageId && !row.messageId) {
                await ctx.db.patch(row._id, { messageId, channelId })
                return { recorded: true }
            }
            if (row.state !== input.outcome) fail(409, "Greeting outcome is immutable")
            return { recorded: false }
        }
        if (row.state !== "reserved") fail(409, "Greeting was not reserved")
        await finishGreeting(ctx, row, input.outcome, undefined, input.noDispatch === true)
        if (messageId) await ctx.db.patch(row._id, { messageId, channelId })
        return { recorded: true }
    },
})
export const defer = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<GreetingsDeferResult> => {
        const input = decode(GreetingsDeferRequest, request),
            row = await boundGreeting(ctx, input)
        if (!row.active || row.claimedAt !== undefined || row.state === "reserved") return { deferred: false }
        if (!(await currentGreeting(ctx, row)).valid) return { deferred: false }
        const now = Date.now()
        if (input.channelWaitMs !== undefined && row.channelId) {
            // The rows a pass would read next, a bounded page of them. Later ones are put off by their own look at the channel
            const due = await ctx.db
                .query("greetingDeliveries")
                .withIndex("by_ready", (q) =>
                    q.eq("serverId", row.serverId).eq("state", "ready").lte("nextCheckAt", now),
                )
                .take(CHANNEL_BATCH)
            for (const other of due)
                if (other.channelId === row.channelId && other.active && other.claimedAt === undefined)
                    await ctx.db.patch(other._id, {
                        reason: "eligibility",
                        nextCheckAt: now + input.channelWaitMs,
                        ...lastDay(other, now),
                    })
        }
        await ctx.db.patch(row._id, {
            state: input.reason === "verification" ? "waiting" : "ready",
            reason: input.reason,
            nextCheckAt: now + (input.channelWaitMs ?? 60000),
            ...(input.channelWaitMs === undefined ? {} : lastDay(row, now)),
        })
        return { deferred: true }
    },
})
export async function cleanupGreetings(ctx: MutationCtx, now: number) {
    let continuation = false
    const reserved = await ctx.db
        .query("greetingDeliveries")
        .withIndex("by_reserved", (q) =>
            q.eq("state", "reserved").lte("grant.dispatchExpiresAt", now - GREETING_NATIVE - GREETING_MARGIN),
        )
        .take(GREETING_BATCH)
    for (const row of reserved)
        if (row.active)
            await finishGreeting(
                ctx,
                row,
                row.claimedAt === undefined ? "failed" : "uncertain",
                "lifetime",
                row.claimedAt === undefined,
            )
    continuation ||= reserved.length === GREETING_BATCH
    const active = await ctx.db
        .query("greetingDeliveries")
        .withIndex("by_active_expiry", (q) =>
            q.eq("active", true).eq("claimedAt", undefined).lte("pendingExpiresAt", now),
        )
        .take(GREETING_BATCH)
    for (const row of active)
        if (row.claimedAt === undefined) await finishGreeting(ctx, row, "expired", "lifetime", true)
    continuation ||= active.length === GREETING_BATCH
    const receipts = await ctx.db
        .query("greetingReceipts")
        .withIndex("by_expiry", (q) => q.lte("expiresAt", now))
        .take(GREETING_BATCH)
    for (const r of receipts) await ctx.db.delete(r._id)
    continuation ||= receipts.length === GREETING_BATCH
    const deliveries = await ctx.db
        .query("greetingDeliveries")
        .withIndex("by_expiry", (q) => q.gt("expiresAt", 0).lte("expiresAt", now))
        .take(GREETING_BATCH)
    for (const r of deliveries) await ctx.db.delete(r._id)
    continuation ||= deliveries.length === GREETING_BATCH
    const members = await ctx.db
        .query("greetingMembers")
        .withIndex("by_expiry", (q) => q.lte("expiresAt", now))
        .take(GREETING_BATCH)
    for (const r of members) await ctx.db.delete(r._id)
    continuation ||= members.length === GREETING_BATCH
    return { more: continuation }
}
