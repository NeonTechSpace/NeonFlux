import { v } from "convex/values"
import { ROLES_WAIT_MS, ROLES_WAIT_RETRY_MS, RolesWaitsRequest, type RolesWaitsResult } from "@neonflux/contracts/roles"
import type { MutationCtx } from "./_generated/server.js"
import { serviceMutation } from "./serviceGuard.ts"
import { requireAdministrator } from "./moderationStore.ts"
import { participationProtection, rolePolicy, rulesAccepted } from "./roleClaims.ts"
import { autoroleIds, ROLES_BATCH } from "./rolesDomain.ts"
import { decode, fail } from "./validation.ts"

type WaitingMember = { readonly userId: string; readonly joinedAt: string; readonly until?: number }
/** Members the bot gets at once, and entries one request looks at to find them */
const DUE_PAGE = 10,
    DUE_SCAN = 25
/** Entries of a catch-up one request counts or removes */
const CATCHUP_BATCH = 500

/** Whether a quarantine or a jail keeps the member from every role. DEFCON and the settings are checked for the whole server before */
async function onHold(ctx: MutationCtx, serverId: string, userId: string) {
    try {
        await participationProtection(ctx, serverId, userId, null, 3)
        return false
    } catch {
        return true
    }
}
const entry = (ctx: MutationCtx, serverId: string, userId: string) =>
    ctx.db
        .query("autoroleWaits")
        .withIndex("by_server_member", (q) => q.eq("serverId", serverId).eq("userId", userId))
        .unique()
/** Puts a member on the list. The entry of the same or a later membership stays as it is */
async function add(ctx: MutationCtx, serverId: string, member: WaitingMember, catchup: boolean, now: number) {
    const old = await entry(ctx, serverId, member.userId)
    if (old && Date.parse(old.joinedAt) >= Date.parse(member.joinedAt)) return false
    if (old) await ctx.db.delete(old._id)
    await ctx.db.insert("autoroleWaits", {
        serverId,
        userId: member.userId,
        joinedAt: member.joinedAt,
        catchup,
        nextCheckAt: Math.max(now, member.until ?? now),
        createdAt: now,
        expiresAt: now + ROLES_WAIT_MS,
    })
    return true
}

/**
 * The members who still get their autoroles. The bot adds a member whom a hold or DEFCON kept from them on joining, and everyone a catch-up
 * found, and takes them from the list one page at a time, so a restart loses nobody
 */
export const manage = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<RolesWaitsResult> => {
        const { serverId, operation: op } = decode(RolesWaitsRequest, request),
            now = Date.now()
        if (op.type === "count" || op.type === "stop") {
            await requireAdministrator(ctx, serverId, op.actor, true)
            const rows = await ctx.db
                    .query("autoroleWaits")
                    .withIndex("by_server_due", (q) => q.eq("serverId", serverId).eq("catchup", true))
                    .take(CATCHUP_BATCH + 1),
                more = rows.length > CATCHUP_BATCH,
                page = rows.slice(0, CATCHUP_BATCH)
            if (op.type === "count") return { type: "count", waiting: page.length, more }
            for (const row of page) await ctx.db.delete(row._id)
            return { type: "stopped", removed: page.length, more }
        }
        if (op.type === "settle") {
            const row = await entry(ctx, serverId, op.userId)
            if (!row || row.joinedAt !== op.joinedAt) return { type: "settled" }
            // Someone no hold keeps from the roles gets them another way, such as once they accept the rules
            const waits =
                !op.done &&
                (op.until !== undefined ||
                    (await rolePolicy(ctx, serverId)).defcon !== 3 ||
                    (await onHold(ctx, serverId, op.userId)))
            if (!waits) await ctx.db.delete(row._id)
            else await ctx.db.patch(row._id, { nextCheckAt: Math.max(now + ROLES_WAIT_RETRY_MS, op.until ?? 0) })
            return { type: "settled" }
        }
        const policy = await rolePolicy(ctx, serverId)
        if (op.type === "due") {
            if (!policy.settings.autoroleEnabled || policy.defcon !== 3) return { type: "due", members: [] }
            const members: { userId: string; joinedAt: string }[] = []
            for (const catchup of [false, true]) {
                if (members.length) break
                const rows = await ctx.db
                    .query("autoroleWaits")
                    .withIndex("by_server_due", (q) =>
                        q.eq("serverId", serverId).eq("catchup", catchup).lte("nextCheckAt", now),
                    )
                    .take(DUE_SCAN)
                for (const row of rows) {
                    if (members.length === DUE_PAGE) break
                    if (await onHold(ctx, serverId, row.userId))
                        await ctx.db.patch(row._id, { nextCheckAt: now + ROLES_WAIT_RETRY_MS })
                    else members.push({ userId: row.userId, joinedAt: row.joinedAt })
                }
            }
            return { type: "due", members }
        }
        if (op.type === "add") {
            if (
                !policy.settings.autoroleEnabled ||
                !autoroleIds(policy.settings, op.userId).length ||
                !(await rulesAccepted(ctx, serverId, op))
            )
                return { type: "added", added: 0 }
            return { type: "added", added: (await add(ctx, serverId, op, false, now)) ? 1 : 0 }
        }
        await requireAdministrator(ctx, serverId, op.actor)
        if (!policy.settings.autoroleEnabled)
            fail(409, "Autorole is off. Turn it on with !autorole on first", "REFUSED")
        let added = 0
        for (const member of op.members)
            if (
                autoroleIds(policy.settings, member.userId).length &&
                (await rulesAccepted(ctx, serverId, member)) &&
                (await add(ctx, serverId, member, true, now))
            )
                added++
        return { type: "added", added }
    },
})

/** Entries whose member never became free for their roles leave the list after 30 days */
export async function cleanupAutoroleWaits(ctx: MutationCtx, now: number) {
    const rows = await ctx.db
        .query("autoroleWaits")
        .withIndex("by_expiry", (q) => q.lte("expiresAt", now))
        .take(ROLES_BATCH)
    for (const row of rows) await ctx.db.delete(row._id)
    return rows.length
}
