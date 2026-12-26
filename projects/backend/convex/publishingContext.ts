import { SchedulesContext } from "@neonflux/contracts/schedules"
import { ChannelMemberContext } from "@neonflux/contracts/shared"
import type { MutationCtx, QueryCtx } from "./_generated/server.js"
import { actor, administrator } from "./moderationDomain.ts"
import { participationProtection } from "./roleClaims.ts"
import { readRolesSettings, rolesAcknowledgment } from "./rolesStore.ts"
import { decode, fail, ids, integer, epoch } from "./validation.ts"
// Fresh actor, channel and member observations shared by publishing consumers
export function composerContext(value: unknown, now = Date.now()): SchedulesContext {
    const r = decode(SchedulesContext, value),
        observedAt = integer(r.observedAt, Math.max(0, now - 60000), now + 1000)
    return {
        observedAt,
        actor: actor(r.actor),
        channelId: r.channelId,
        botId: r.botId,
        botAuthorized: r.botAuthorized,
        actorAuthorized: r.actorAuthorized,
        ...(r.member !== undefined ? { member: composerMember(r.member, observedAt) } : {}),
    }
}
export function composerMember(value: unknown, observedAt: number): ChannelMemberContext {
    const r = decode(ChannelMemberContext, value)
    const joinedAt = epoch(r.joinedAt)
    if (Date.parse(joinedAt) > observedAt) fail(400, "Membership observation predates join")
    return {
        userId: r.userId,
        joinedAt,
        roleIds: ids(r.roleIds, 1000),
        isBot: r.isBot,
        timeoutUntil: r.timeoutUntil === null ? null : epoch(r.timeoutUntil),
        canView: r.canView,
        canReadHistory: r.canReadHistory,
    }
}
export async function composerAdmin(
    ctx: MutationCtx | QueryCtx,
    serverId: string,
    context: SchedulesContext,
    critical = false,
) {
    if (!administrator(context.actor) || !context.actor.nativePermissionAuthorized)
        fail(403, "Current Owner or Administrator required")
    const moderation = await ctx.db
        .query("moderationSettings")
        .withIndex("by_server", (q) => q.eq("serverId", serverId))
        .unique()
    if (moderation?.config.defcon === 1 && !critical) fail(403, "DEFCON restriction")
}
export async function eventEligible(
    ctx: MutationCtx | QueryCtx,
    serverId: string,
    context: SchedulesContext,
    channelId: string,
    userId?: string,
) {
    const member = context.member
    if (
        context.channelId !== channelId ||
        !context.botAuthorized ||
        !member ||
        member.isBot ||
        member.userId === context.botId ||
        !member.canView ||
        !member.canReadHistory ||
        (userId !== undefined && member.userId !== userId)
    )
        fail(403, "Current visible membership required")
    await participationProtection(ctx, serverId, member.userId, member.timeoutUntil)
    const refusal = await rulesRefusal(ctx, serverId, member)
    if (refusal) fail(403, refusal, "REFUSED")
    return member
}
/** Why the server's rules keep a member from taking part, in the words they read, or undefined when they accepted them or there are none */
export async function rulesRefusal(
    ctx: MutationCtx | QueryCtx,
    serverId: string,
    member: Pick<ChannelMemberContext, "userId" | "joinedAt"> & { roleIds: readonly string[] },
) {
    const panel = await ctx.db
        .query("rolePanels")
        .withIndex("by_server_kind", (q) => q.eq("serverId", serverId).eq("kind", "verification"))
        .unique()
    if (!panel || (!panel.published && !panel.mappings.length)) return undefined
    const settings = await readRolesSettings(ctx, serverId),
        ack = await rolesAcknowledgment(ctx, serverId, member.userId, member.joinedAt, [...member.roleIds])
    if (!settings?.config.verificationEnabled || !panel.enabled || panel.withdrawing || !panel.published)
        return "An administrator must enable verification and publish the current rules panel"
    return ack.accessConfirmed && ack.accessRolePresent
        ? undefined
        : "Accept the server rules and wait for your access role before trying again"
}
