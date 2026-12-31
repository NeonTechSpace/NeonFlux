import {
    VerificationWaitsRequest,
    type VerificationWaitsResult,
    VERIFICATION_WAITS_PAGE,
} from "@neonflux/contracts/verification"
import { VERIFICATION_KICK_HOURS } from "@neonflux/contracts/roles"
import { v } from "convex/values"
import type { MutationCtx } from "./_generated/server.js"
import type { Doc } from "./_generated/dataModel.js"
import { recordAudit } from "./auditLog.ts"
import { participationProtection, rolePolicy } from "./roleClaims.ts"
import { memberContext, ROLES_BATCH } from "./rolesDomain.ts"
import { readRolesSettings } from "./rolesStore.ts"
import { acceptedRole, rulesStanding } from "./rulesStanding.ts"
import { serviceMutation } from "./serviceGuard.ts"
import { decode } from "./validation.ts"

const HOUR = 3600000
/** The next look at someone who could not be kicked, and at someone who is about to verify */
const LATER_MS = HOUR,
    VERIFYING_MS = 600000
/** A member nobody could ever decide about leaves the list this long after their time was up */
const KEPT_MS = 30 * 24 * HOUR
/** Members the bot gets at once */
const DUE_PAGE = 10

/** Since when the server kicks whoever does not verify, and how many hours newcomers have. Undefined while it kicks nobody */
async function kicks(ctx: MutationCtx, serverId: string) {
    const settings = await readRolesSettings(ctx, serverId)
    return settings?.config.verificationKickEnabled && settings.kickSince !== undefined
        ? { since: settings.kickSince, hours: settings.config.verificationKickHours ?? VERIFICATION_KICK_HOURS }
        : undefined
}
/** Whether newcomers can verify right now. DEFCON pauses that, and so do rules that are off, not posted or being taken back */
const verifiable = async (ctx: MutationCtx, serverId: string) =>
    (await rolePolicy(ctx, serverId)).defcon === 3 && (await acceptedRole(ctx, serverId)) !== undefined
const entry = (ctx: MutationCtx, serverId: string, userId: string) =>
    ctx.db
        .query("verificationWaits")
        .withIndex("by_server_member", (q) => q.eq("serverId", serverId).eq("userId", userId))
        .unique()
const until = (ctx: MutationCtx, row: Doc<"verificationWaits">, kickAt: number) =>
    ctx.db.patch(row._id, { kickAt, expiresAt: kickAt + KEPT_MS })
/** Someone who could not verify when their time was up gets all of it again */
const again = (ctx: MutationCtx, row: Doc<"verificationWaits">, now: number) => until(ctx, row, now + row.hours * HOUR)

/** Whether the member has a link they can still use, takes the check right now or waits for their role after passing it */
async function verifying(ctx: MutationCtx, row: Doc<"verificationWaits">, now: number) {
    const links = await ctx.db
        .query("verificationLinks")
        .withIndex("by_member", (q) => q.eq("serverId", row.serverId).eq("userId", row.userId))
        .order("desc")
        .take(10)
    return links.some(
        (link) =>
            link.joinedAt === row.joinedAt &&
            ((link.status === "issued" && link.linkExpiresAt > now) ||
                (link.status === "started" && (link.solveExpiresAt ?? 0) > now) ||
                (link.status === "solved" && link.expiresAt > now)),
    )
}

/** Decides about one member whose time is up. The hours they had, or null when they stay */
async function judge(ctx: MutationCtx, row: Doc<"verificationWaits">, member: ReturnType<typeof memberContext>) {
    const { serverId } = row,
        now = Date.now(),
        kicking = await kicks(ctx, serverId)
    const drop = async () => {
        await ctx.db.delete(row._id)
        return null
    }
    if (!kicking || member.isBot || Date.parse(row.joinedAt) < kicking.since) return drop()
    if (!(await verifiable(ctx, serverId))) {
        await again(ctx, row, now)
        return null
    }
    // Whoever has the role, whoever gave it, and whoever never has to verify stays. So does someone who accepted earlier rules
    if ((await rulesStanding(ctx, serverId, member)).standing !== "none") return drop()
    const timeout = member.timeoutUntil === null ? 0 : Date.parse(member.timeoutUntil)
    if (timeout > now) {
        // Nobody can react during a timeout
        await again(ctx, row, timeout)
        return null
    }
    try {
        await participationProtection(ctx, serverId, member.userId, null, 3)
    } catch {
        // Staff keep this member in a quarantine or a jail, which a kick would end
        await until(ctx, row, now + LATER_MS)
        return null
    }
    if (await verifying(ctx, row, now)) {
        await until(ctx, row, now + VERIFYING_MS)
        return null
    }
    return row.hours
}

/** The members who still have to verify, and what becomes of them when their time is up. The bot does the kicking */
export const manage = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<VerificationWaitsResult> => {
        const { serverId, operation: op } = decode(VerificationWaitsRequest, request),
            now = Date.now()
        if (op.type === "add") {
            const kicking = await kicks(ctx, serverId)
            if (!kicking) return { type: "added", added: 0, since: null, roleId: null }
            let added = 0
            for (const member of op.members) {
                if (Date.parse(member.joinedAt) < kicking.since) continue
                const old = await entry(ctx, serverId, member.userId)
                if (old && Date.parse(old.joinedAt) >= Date.parse(member.joinedAt)) continue
                if ((await rulesStanding(ctx, serverId, member)).standing !== "none") continue
                if (old) await ctx.db.delete(old._id)
                const kickAt = now + kicking.hours * HOUR
                await ctx.db.insert("verificationWaits", {
                    serverId,
                    userId: member.userId,
                    joinedAt: member.joinedAt,
                    hours: kicking.hours,
                    kickAt,
                    createdAt: now,
                    expiresAt: kickAt + KEPT_MS,
                })
                added++
            }
            return {
                type: "added",
                added,
                since: kicking.since,
                roleId: (await acceptedRole(ctx, serverId)) ?? null,
            }
        }
        if (op.type === "due") {
            const due = (count: number) =>
                ctx.db
                    .query("verificationWaits")
                    .withIndex("by_server_due", (q) => q.eq("serverId", serverId).lte("kickAt", now))
                    .take(count)
            if (!(await kicks(ctx, serverId))) {
                for (const row of await due(VERIFICATION_WAITS_PAGE)) await ctx.db.delete(row._id)
                return { type: "due", members: [] }
            }
            if (!(await verifiable(ctx, serverId))) {
                for (const row of await due(VERIFICATION_WAITS_PAGE)) await again(ctx, row, now)
                return { type: "due", members: [] }
            }
            return {
                type: "due",
                members: (await due(DUE_PAGE)).map(({ userId, joinedAt }) => ({ userId, joinedAt })),
            }
        }
        if (op.type === "judge") {
            const member = memberContext(op.context),
                row = await entry(ctx, serverId, member.userId)
            return {
                type: "judged",
                hours:
                    row && row.joinedAt === member.joinedAt && row.kickAt <= now ? await judge(ctx, row, member) : null,
            }
        }
        const row = await entry(ctx, serverId, op.userId)
        if (!row || row.joinedAt !== op.joinedAt) return { type: "settled" }
        if (op.outcome === "wait") {
            await ctx.db.patch(row._id, { kickAt: now + LATER_MS })
            return { type: "settled" }
        }
        await ctx.db.delete(row._id)
        if (op.outcome === "kicked")
            await recordAudit(
                ctx,
                serverId,
                { userId: "system", name: "Verification", source: "system" },
                {
                    kind: "setting",
                    feature: "roles",
                    setting: "verification",
                    summary: `Kicked member ${row.userId}, who did not verify within ${row.hours === 1 ? "an hour" : `${row.hours} hours`}`,
                },
            )
        return { type: "settled" }
    },
})

/** Entries that nobody could settle leave the list 30 days after their time was up */
export async function cleanupVerificationWaits(ctx: MutationCtx, now: number) {
    const rows = await ctx.db
        .query("verificationWaits")
        .withIndex("by_expiry", (q) => q.lte("expiresAt", now))
        .take(ROLES_BATCH)
    for (const row of rows) await ctx.db.delete(row._id)
    return { more: rows.length === ROLES_BATCH }
}
