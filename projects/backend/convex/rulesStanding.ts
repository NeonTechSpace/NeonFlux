import { RolesStaffRequest, type RolesStaffResult } from "@neonflux/contracts/roles"
import { v } from "convex/values"
import type { Doc } from "./_generated/dataModel.js"
import type { MutationCtx, QueryCtx } from "./_generated/server.js"
import { readRolesSettings } from "./rolesStore.ts"
import { serviceMutation } from "./serviceGuard.ts"
import { decode } from "./validation.ts"
import { ringWork } from "./workSignal.ts"

type Read = Pick<MutationCtx | QueryCtx, "db">
/**
 * How a member stands with the rules of the server
 * - open: There are none to accept
 * - staff: The owner and administrators never have to
 * - accepted: They passed the check, or staff marked them as verified
 * - given: Someone else than NeonFlux gave them the role of the rules
 * - earlier: They accepted other rules than the ones that count now
 */
export type RulesStanding = "open" | "staff" | "accepted" | "given" | "earlier" | "none"

export const rulesPanel = (ctx: Read, serverId: string) =>
    ctx.db
        .query("rolePanels")
        .withIndex("by_server_kind", (q) => q.eq("serverId", serverId).eq("kind", "verification"))
        .unique()
const staffRow = (ctx: Read, serverId: string) =>
    ctx.db
        .query("serverStaff")
        .withIndex("by_server", (q) => q.eq("serverId", serverId))
        .unique()
/** Without joinedAt, the membership of the newest record counts */
export async function rulesStanding(
    ctx: Read,
    serverId: string,
    member: { readonly userId: string; readonly joinedAt?: string; readonly roleIds: readonly string[] },
): Promise<{
    standing: RulesStanding
    panel: Doc<"rolePanels"> | null
    roleId?: string
    acknowledgment: Doc<"roleAcknowledgments"> | null
    owner: Doc<"roleOwnership"> | null
}> {
    const { userId, joinedAt } = member,
        panel = await rulesPanel(ctx, serverId),
        published = panel?.published,
        roleId = (published ?? panel)?.mappings[0]?.roleId
    const acknowledgment = await ctx.db
        .query("roleAcknowledgments")
        .withIndex("by_server_member", (q) => {
            const own = q.eq("serverId", serverId).eq("userId", userId)
            return joinedAt === undefined ? own : own.eq("joinedAt", joinedAt)
        })
        .order("desc")
        .first()
    const owner = roleId
        ? ((await ctx.db
              .query("roleOwnership")
              .withIndex("by_server_member_role", (q) => {
                  const own = q.eq("serverId", serverId).eq("userId", userId)
                  return joinedAt === undefined ? own : own.eq("joinedAt", joinedAt).eq("roleId", roleId)
              })
              .order("desc")
              .filter((q) => q.eq(q.field("roleId"), roleId))
              .first()) ?? null)
        : null
    const known = { panel, ...(roleId ? { roleId } : {}), acknowledgment, owner }
    if (!panel || (!published && !panel.mappings.length)) return { standing: "open", ...known }
    const staff = await staffRow(ctx, serverId)
    // The everyone role has the ID of the server, and nobody lists it as theirs
    if (
        staff &&
        (staff.ownerId === userId || [serverId, ...member.roleIds].some((id) => staff.adminRoleIds.includes(id)))
    )
        return { standing: "staff", ...known }
    if (
        acknowledgment &&
        published &&
        acknowledgment.panelName === panel.name &&
        acknowledgment.rulesRevision === published.revision &&
        acknowledgment.advancedVerified
    )
        return { standing: "accepted", ...known }
    if (!roleId || !member.roleIds.includes(roleId)) return { standing: "none", ...known }
    return { standing: !owner || (owner.status === "idle" && !owner.owned) ? "given" : "earlier", ...known }
}
/** Whether features that wait for the rules are open to someone who stands like this */
export const rulesMet = (standing: RulesStanding) =>
    standing === "open" || standing === "staff" || standing === "accepted" || standing === "given"

/** The role people get for accepting the rules, while there are posted rules and verification is on */
export async function acceptedRole(ctx: Read, serverId: string) {
    const panel = await rulesPanel(ctx, serverId)
    if (!panel?.enabled || panel.withdrawing) return undefined
    return (await readRolesSettings(ctx as QueryCtx, serverId))?.config.verificationEnabled
        ? panel.published?.mappings[0]?.roleId
        : undefined
}
/**
 * Asks the bot to give that role to the owner and the administrators once verification counts. They never have to accept the rules, and
 * Fluxer shows by the role who is verified
 */
export async function queueStaffRole(ctx: MutationCtx, serverId: string, now: number) {
    const roleId = await acceptedRole(ctx, serverId)
    if (!roleId) return
    await ctx.db.insert("dashboardVerifyJobs", {
        serverId,
        actorId: "",
        actorName: "",
        kind: "staff",
        state: "queued",
        roleId,
        createdAt: now,
        expiresAt: now + 600000,
        cleanupAt: now + 600000,
    })
    await ringWork(ctx)
}
/** The bot says who the owner is and which roles make an administrator, when it starts and when that changes */
export const staff = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<RolesStaffResult> => {
        const { serverId, ownerId, adminRoleIds } = decode(RolesStaffRequest, request),
            row = await staffRow(ctx, serverId),
            value = { ownerId, adminRoleIds: [...new Set(adminRoleIds)].sort() }
        if (!row) await ctx.db.insert("serverStaff", { serverId, ...value })
        else if (row.ownerId !== ownerId || row.adminRoleIds.join() !== value.adminRoleIds.join())
            await ctx.db.patch(row._id, value)
        return { roleId: (await acceptedRole(ctx, serverId)) ?? null }
    },
})
