import type {
    ModerationActionContext,
    ModerationActionGrant,
    ModerationActionInput,
    ModerationCase,
    ModerationSettings,
} from "@neonflux/contracts/moderation"
import type { ModerationActor } from "@neonflux/contracts/shared"
import type { MutationCtx } from "./_generated/server.js"
import type { Doc } from "./_generated/dataModel.js"
import { JAIL_RECORD_LIMIT } from "@neonflux/contracts/jail"
import { warningLimit } from "@neonflux/contracts/moderation"
import { DAY, LOCK_PERMISSIONS, lockMask, ownedPostingBits, retentionUntil, SEND_MESSAGES } from "./moderationDomain.ts"
import { publicCase, state } from "./moderationStore.ts"
import { jailedRows, publicJailSettings, readJailRecord, readJailSettings } from "./jailStore.ts"
import { lockdownHolds } from "./lockdownStore.ts"
import { resolveModerationLogChannel } from "./metadataLogsStore.ts"
import type { RightsVia } from "./rightsStore.ts"
import { fail } from "./validation.ts"

export function ownedOverwriteEqual(
    a: { exists: boolean; allow: string; deny: string },
    b: { exists: boolean; allow: string; deny: string },
    mask = SEND_MESSAGES,
) {
    return (
        a.exists === b.exists &&
        (BigInt(a.allow) & mask) === (BigInt(b.allow) & mask) &&
        (BigInt(a.deny) & mask) === (BigInt(b.deny) & mask)
    )
}
/**
 * The everyone overwrite of a channel without what a lock still denies there. A bit no longer denied was changed by somebody since and stays
 * their choice
 */
function withoutLock(
    current: { allow: string; deny: string },
    lock: Pick<Doc<"securityRecoveries">, "ownedPermissions" | "previousOverwrite">,
) {
    const previous = lock.previousOverwrite!,
        still = lockMask(lock) & BigInt(current.deny),
        allow = (BigInt(current.allow) & ~still) | (BigInt(previous.allow) & still),
        deny = (BigInt(current.deny) & ~still) | (BigInt(previous.deny) & still)
    return { exists: previous.exists || allow !== 0n || deny !== 0n, allow: String(allow), deny: String(deny) }
}
/**
 * Whether a member's warnings have reached the server's warning limit: Warnings whose delivery succeeded and that were not voided, created
 * within the window and after the member's last penalty case. That case is what makes the limit trigger once, since a warning numbered before
 * it never counts again. Reads the member's warnings newest first and stops at the limit or the window's start
 */
export async function warningPenaltyDue(
    ctx: MutationCtx,
    serverId: string,
    targetId: string,
    settings: ModerationSettings,
    now: number,
) {
    const limit = warningLimit(settings)
    if (!limit.warningPenaltyEnabled) return false
    const last = await ctx.db
        .query("moderationCases")
        .withIndex("by_server_user_origin", (q) =>
            q.eq("serverId", serverId).eq("targetId", targetId).eq("origin", "penalty"),
        )
        .order("desc")
        .first()
    const since = now - limit.warningPenaltyDays * DAY
    const warnings = ctx.db
        .query("moderationCases")
        .withIndex("by_server_user_action", (q) =>
            q
                .eq("serverId", serverId)
                .eq("targetId", targetId)
                .eq("action", "warn")
                .gt("caseNo", last?.caseNo ?? 0),
        )
        .order("desc")
    let count = 0
    for await (const warning of warnings) {
        if (warning.createdAt < since) return false
        if (warning.outcome === "succeeded" && !warning.voided && ++count >= limit.warningPenaltyCount) return true
    }
    return false
}
export async function reserveAction(
    ctx: MutationCtx,
    options: {
        serverId: string
        sourceId: string
        settings: ModerationSettings
        actor?: ModerationActor
        input: ModerationActionInput
        context: ModerationActionContext
        origin: ModerationCase["origin"]
        incident?: ModerationCase["incident"]
        ruleName?: string
        blocked?: boolean
        now: number
        /** The bot-only right the actor passed the native check through */
        via?: RightsVia
    },
) {
    const { serverId, settings, context, origin, now } = options,
        input = { ...options.input },
        reason = input.reason ?? ""
    let recovery: Doc<"securityRecoveries"> | null = null
    let writeOverwrite
    let expectedOverwrite
    let expectedTimeoutUntil: string | null | undefined
    let lockBits: bigint | undefined
    const userAction = [
        "warn",
        "kick",
        "ban",
        "unban",
        "timeout",
        "untimeout",
        "quarantine",
        "release",
        "jail",
        "unjail",
    ].includes(input.type)
    const channelAction = ["delete", "purge", "slowmode", "lock", "unlock"].includes(input.type)
    if ((userAction && !input.targetId) || (channelAction && !input.channelId)) fail(400, "Invalid action target")
    if (input.type !== "log") {
        if (!context.botActionAuthorized) fail(403, "Bot permission required", "BOT_PERMISSION")
        if (context.botAuthorizedActions && !context.botAuthorizedActions.includes(input.type))
            fail(403, "Bot permission required", "BOT_PERMISSION")
        if (userAction) {
            if (context.targetProtected || input.targetId === context.botId || input.targetId === options.actor?.userId)
                fail(403, "Protected target", "TARGET_PROTECTED")
            if (!context.botCanManageTarget) fail(403, "Protected target", "BOT_BELOW_TARGET")
            if (!context.actorCanManageTarget) fail(403, "Protected target", "ACTOR_BELOW_TARGET")
        }
        if (options.actor && !options.actor.nativePermissionAuthorized)
            fail(403, "Native permission required", "ACTOR_PERMISSION")
    }
    if (
        ["delete", "purge"].includes(input.type) &&
        (!input.messageIds?.length || (input.type === "delete" && input.messageIds.length !== 1))
    )
        fail(400, "Invalid message selection")
    if (
        ["timeout", "quarantine"].includes(input.type) &&
        (!input.durationSeconds || context.currentTimeoutUntil === undefined)
    )
        fail(400, "Timeout snapshot required")
    if (
        input.type === "quarantine" &&
        context.currentTimeoutUntil &&
        Date.parse(context.currentTimeoutUntil) >= now + input.durationSeconds! * 1000
    )
        fail(409, "That member already has a timeout that lasts at least as long, so it stays as it is", "REFUSED")
    if (input.type === "untimeout" && context.currentTimeoutUntil === undefined) fail(400, "Timeout snapshot required")
    if (
        input.type === "slowmode" &&
        (input.slowmodeSeconds === undefined || context.currentSlowmodeSeconds === undefined)
    )
        fail(400, "Slowmode snapshot required")
    if (["release", "unlock"].includes(input.type)) {
        if (!input.recoveryId || context.recoveryGeneration === undefined) fail(400, "Recovery snapshot required")
        const id = ctx.db.normalizeId("securityRecoveries", input.recoveryId)
        recovery = id ? await ctx.db.get(id) : null
        if (
            !recovery ||
            recovery.serverId !== serverId ||
            recovery.status === "pending" ||
            recovery.generation !== context.recoveryGeneration
        )
            fail(409, "Recovery changed")
        if (input.type === "release") {
            if (
                recovery.type !== "timeout" ||
                recovery.targetId !== input.targetId ||
                context.currentTimeoutUntil === undefined ||
                !Object.hasOwn(recovery, "expectedTimeoutUntil") ||
                context.currentTimeoutUntil !== recovery.expectedTimeoutUntil
            )
                fail(
                    409,
                    "Somebody changed that member's timeout since NeonFlux set it, so it stays. End it with !mod untimeout",
                    "REFUSED",
                )
            expectedTimeoutUntil = context.currentTimeoutUntil
            if (recovery.previousTimeoutUntil && Date.parse(recovery.previousTimeoutUntil) > now)
                fail(
                    409,
                    "That member was already timed out before the quarantine, and a release would end that timeout too. End both with !mod untimeout",
                    "REFUSED",
                )
            const newer = await ctx.db
                .query("securityRecoveries")
                .withIndex("by_server_target_type", (q) =>
                    q
                        .eq("serverId", serverId)
                        .eq("targetId", input.targetId!)
                        .eq("type", "timeout")
                        .gt("generation", recovery!.generation),
                )
                .first()
            if (newer) fail(409, "Recovery superseded")
        } else {
            if (
                recovery.type !== "lock" ||
                recovery.channelId !== input.channelId ||
                !context.currentOverwrite ||
                !recovery.expectedOverwrite
            )
                fail(409, "Channel lock changed")
            lockBits = lockMask(recovery)
            expectedOverwrite = context.currentOverwrite
            writeOverwrite = withoutLock(context.currentOverwrite, recovery)
        }
    }
    let previousOverwrite
    if (input.type === "lock") {
        if (!context.currentOverwrite) fail(400, "Channel snapshot required")
        const existing = await ctx.db
            .query("securityRecoveries")
            .withIndex("by_server_channel", (q) =>
                q.eq("serverId", serverId).eq("channelId", input.channelId!).eq("type", "lock"),
            )
            .first()
        if (existing) {
            if (
                existing.status === "pending" ||
                !existing.expectedOverwrite ||
                ownedOverwriteEqual(context.currentOverwrite, existing.expectedOverwrite, lockMask(existing))
            )
                fail(
                    409,
                    `NeonFlux already locked this channel, see case #${existing.caseNo}. Open it with !unlock first`,
                    "REFUSED",
                )
            // Somebody opened the channel in Fluxer since, so the old lock is over. What it still denies is not the channel's own
            previousOverwrite = withoutLock(context.currentOverwrite, existing)
            await ctx.db.delete(existing._id)
        }
        // A lock taken now would remember the lockdown's denial as the channel's own and keep it after both end
        if (await lockdownHolds(ctx, serverId, input.channelId!))
            fail(
                409,
                "The server-wide lockdown already locks this channel. Lift it with !lockdown off first",
                "REFUSED",
            )
        expectedOverwrite = context.currentOverwrite
        previousOverwrite ??= expectedOverwrite
        lockBits = ownedPostingBits(LOCK_PERMISSIONS, context.botPostingPermissions)
        writeOverwrite = {
            exists: true,
            allow: String(BigInt(expectedOverwrite.allow) & ~lockBits),
            deny: String(BigInt(expectedOverwrite.deny) | lockBits),
        }
    }
    if (["timeout", "quarantine", "untimeout"].includes(input.type)) expectedTimeoutUntil = context.currentTimeoutUntil
    if (recovery) {
        if (input.linkedCaseNo !== undefined && input.linkedCaseNo !== recovery.caseNo)
            fail(409, "Recovery case mismatch")
        input.linkedCaseNo = recovery.caseNo
    }
    // A first jail stores the member's roles before anything is sent. A later jail of the same member changes only its length and reason,
    // and an unconfirmed one must be checked first, since a repeat would store the jail role itself as the member's roles
    let jailRoleId: string | undefined
    const jailRecord =
        input.type === "jail" || input.type === "unjail" ? await readJailRecord(ctx, serverId, input.targetId!) : null
    if (input.type === "jail") {
        const jail = publicJailSettings(await readJailSettings(ctx, serverId))
        if (!jail.enabled || !jail.roleId || !jail.channelId)
            fail(409, "Jail isn't set up. Run !jail setup, or turn it on with !jail module on", "REFUSED")
        if (!context.targetRoleIds) fail(400, "Role snapshot required")
        if (jailRecord && jailRecord.state !== "active")
            fail(
                409,
                `Case #${jailRecord.releaseCaseNo ?? jailRecord.caseNo} of that member isn't confirmed yet. Check it with !mod recover first`,
                "REFUSED",
            )
        if (!jailRecord) {
            if ((await jailedRows(ctx, serverId, JAIL_RECORD_LIMIT)).length >= JAIL_RECORD_LIMIT)
                fail(429, `A server can hold ${JAIL_RECORD_LIMIT} jailed members at once`, "REFUSED")
            jailRoleId = jail.roleId
        }
    }
    if (input.type === "unjail") {
        if (!jailRecord) fail(404, "That member isn't jailed", "REFUSED")
        if (jailRecord.state !== "active")
            fail(
                409,
                `Case #${jailRecord.releaseCaseNo ?? jailRecord.caseNo} of that member isn't confirmed yet. Check it with !mod recover first`,
                "REFUSED",
            )
    }
    const current = await state(ctx, serverId)
    const caseNo = current.nextCaseNo
    await ctx.db.patch(current._id, { nextCaseNo: caseNo + 1 })
    const fields = {
        ...(input.targetId ? { targetId: input.targetId } : {}),
        ...(input.channelId ? { channelId: input.channelId } : {}),
    }
    const resolvedLog = await resolveModerationLogChannel(ctx, serverId)
    const id = await ctx.db.insert("moderationCases", {
        serverId,
        caseNo,
        sourceId: options.sourceId,
        action: input.type,
        origin,
        ...(options.incident ? { incident: options.incident } : {}),
        ...fields,
        ...(options.actor ? { actorId: options.actor.userId } : {}),
        reason,
        ...(options.ruleName ? { ruleName: options.ruleName } : {}),
        ...(input.linkedCaseNo ? { linkedCaseNo: input.linkedCaseNo } : {}),
        ...(input.message ? { message: input.message } : {}),
        ...(context.targetBot ? { targetBot: true } : {}),
        ...(options.via ? { viaRight: options.via.right } : {}),
        createdAt: now,
        expiresAt: retentionUntil(settings, now),
        outcome: "pending",
        logOutcome: "none",
        notificationOutcome: "none",
        erased: false,
        voided: false,
        blocksPublic: options.blocked ?? false,
        correctionCount: 0,
        ...(resolvedLog ? { logChannelId: resolvedLog.channelId } : {}),
    })
    if (["lock", "timeout", "quarantine", "ban"].includes(input.type)) {
        const type = input.type === "lock" ? "lock" : input.type === "ban" ? "ban" : "timeout"
        const recoveryId = await ctx.db.insert("securityRecoveries", {
            serverId,
            generation: caseNo,
            type,
            ...fields,
            caseNo,
            status: "pending",
            createdAt: now,
            ...(context.currentTimeoutUntil !== undefined ? { previousTimeoutUntil: context.currentTimeoutUntil } : {}),
            ...(input.type === "lock" && previousOverwrite && writeOverwrite
                ? {
                      previousOverwrite,
                      expectedOverwrite: writeOverwrite,
                      ownedPermissions: String(lockBits),
                  }
                : {}),
        })
        recovery = (await ctx.db.get(recoveryId))!
    }
    if (input.type === "jail") {
        const releaseAt = input.durationSeconds ? now + input.durationSeconds * 1000 : undefined
        if (jailRecord)
            // Without a length the jail has no end from now on, also when it had one
            await ctx.db.patch(jailRecord._id, {
                releaseAt,
                timed: releaseAt === undefined ? undefined : true,
                nextCheckAt: releaseAt,
            })
        else
            await ctx.db.insert("jailRecords", {
                serverId,
                userId: input.targetId!,
                state: "jailing",
                roleIds: context.targetRoleIds!.filter((id) => id !== jailRoleId),
                caseNo,
                ...(options.actor ? { actorId: options.actor.userId } : {}),
                createdAt: now,
                ...(releaseAt !== undefined ? { releaseAt } : {}),
            })
    }
    if (input.type === "unjail")
        await ctx.db.patch(jailRecord!._id, {
            state: "releasing",
            releaseCaseNo: caseNo,
            timed: undefined,
            nextCheckAt: undefined,
        })
    if (recovery) {
        const reversal = ["release", "unlock"].includes(input.type)
            ? { reversalState: { generation: recovery.generation, status: recovery.status as "active" | "uncertain" } }
            : {}
        await ctx.db.patch(recovery._id, { caseNo, generation: caseNo, status: "pending", ...reversal })
        await ctx.db.patch(id, { recoveryId: recovery._id })
    }
    const grant: ModerationActionGrant = {
        actionId: id,
        caseNo,
        sourceId: options.sourceId,
        action: input.type,
        ...fields,
        reason,
        ...(input.messageIds ? { messageIds: input.messageIds } : {}),
        ...(input.durationSeconds ? { durationSeconds: input.durationSeconds } : {}),
        ...(input.slowmodeSeconds !== undefined
            ? { slowmodeSeconds: input.slowmodeSeconds, expectedSlowmodeSeconds: context.currentSlowmodeSeconds! }
            : {}),
        ...(expectedTimeoutUntil !== undefined ? { expectedTimeoutUntil } : {}),
        ...(writeOverwrite ? { overwrite: writeOverwrite } : {}),
        ...(input.type === "release" && recovery ? { restoreTimeoutUntil: recovery.previousTimeoutUntil ?? null } : {}),
        ...(expectedOverwrite ? { expectedOverwrite } : {}),
        ...(lockBits !== undefined ? { ownedPermissions: String(lockBits) } : {}),
        ...(recovery ? { recoveryId: recovery._id } : {}),
        ...(options.via ? { viaRight: options.via.right, rightRoleIds: [...options.via.roleIds] } : {}),
        ...(jailRoleId ? { jailRoleId, expectedRoleIds: [...context.targetRoleIds!] } : {}),
        ...(input.type === "unjail" ? { restoreRoleIds: [...jailRecord!.roleIds] } : {}),
    }
    await ctx.db.patch(id, { grant })
    return { case: publicCase((await ctx.db.get(id))!), grant }
}
