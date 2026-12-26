import { changeConfiguration } from "./configurationChange.ts"
import { internalMutation, type MutationCtx } from "./_generated/server.js"
import type { Doc } from "./_generated/dataModel.js"
import { internal } from "./_generated/api.js"
import { v } from "convex/values"
import {
    CLEANUP_POLICY_LIMIT,
    CleanupManageRequest,
    CleanupManagementOperation,
    CleanupQueryRequest,
    type CleanupManageResult,
    type CleanupPageItem,
    type CleanupQueryResult,
} from "@neonflux/contracts/cleanup"
import { serviceMutation, serviceQuery } from "./serviceGuard.ts"
import { advanceCleanup, cleanupContext, cleanupExclusionsRefusal, cleanupMessages } from "./cleanupDomain.ts"
import {
    cancelCleanupSweep,
    cleanupAdmin,
    cleanupAuthority,
    cleanupCount,
    cleanupDisposition,
    cleanupPolicy,
    cleanupReceipt,
    cleanupSettings,
    cleanupState,
    invalidateCleanupPolicy,
    orderedCleanupSource,
    publicCleanupPage,
    publicCleanupPolicy,
    publicCleanupSettings,
    publicCleanupSweep,
    publicCleanupTarget,
    readCleanupPage,
    readCleanupPolicy,
    readCleanupSweep,
} from "./cleanupStore.ts"
import { decode, fail, integer, source, type ConfigurationIdentity } from "./validation.ts"

export const manage = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<CleanupManageResult> => {
        const input = decode(CleanupManageRequest, request),
            identity = source(input, Date.now()),
            context = cleanupContext(input.context),
            raw = input.operation
        const critical =
            raw.type === "policy-delete" || ((raw.type === "module" || raw.type === "enable") && raw.enabled === false)
        await cleanupAdmin(ctx, identity.serverId, context, critical)
        if (!(await cleanupReceipt(ctx, identity, context.actor.userId, raw))) return { duplicate: true }
        return changeConfiguration(
            ctx,
            identity.serverId,
            "cleanup",
            {
                kind: "chat",
                createdAt: identity.createdAt,
                actor: { userId: context.actor.userId, source: "command" },
                operation: raw,
            },
            () =>
                applyCleanupManagement(
                    ctx,
                    {
                        serverId: identity.serverId,
                        actorId: context.actor.userId,
                        createdAt: identity.createdAt,
                        source: { kind: "chat", messageId: identity.messageId },
                    },
                    context,
                    raw,
                ),
        )
    },
})

export const query = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<CleanupQueryResult> => {
        const input = decode(CleanupQueryRequest, request),
            serverId = input.serverId
        const context = cleanupContext(input.context),
            raw = input.operation
        await cleanupAdmin(ctx, serverId, context, true)
        if (raw.type === "settings") {
            return { type: "settings", settings: publicCleanupSettings(await cleanupSettings(ctx, serverId)) }
        }
        if (raw.type === "list") {
            return {
                type: "policies",
                policies: (
                    await ctx.db
                        .query("cleanupPolicies")
                        .withIndex("by_channel", (q) => q.eq("serverId", serverId))
                        .take(CLEANUP_POLICY_LIMIT)
                ).map(publicCleanupPolicy),
            }
        }
        const channelId = raw.channelId,
            policy = await cleanupPolicy(ctx, serverId, channelId)
        if (raw.type === "show") {
            return { type: "policy", policy: publicCleanupPolicy(policy) }
        }
        if (raw.type === "preview") {
            await cleanupAuthority(ctx, serverId, context, channelId)
            const cutoffAt = Date.now() - policy.ageMs,
                messages = cleanupMessages(raw.messages, channelId, serverId),
                items: CleanupPageItem[] = []
            for (const message of messages) {
                const reason = await cleanupDisposition(
                    ctx,
                    serverId,
                    message,
                    publicCleanupPolicy(policy),
                    cutoffAt,
                    true,
                )
                items.push({ message, disposition: reason ? "skipped" : "eligible", ...(reason ? { reason } : {}) })
            }
            const unknownReasons = ["identity-unknown", "pin-unknown", "timestamp-unknown"]
            return {
                type: "preview",
                cutoffAt,
                eligible: items.filter((x) => x.disposition === "eligible").length,
                skipped: items.filter((x) => x.disposition === "skipped").length,
                unknown: items.filter((x) => x.reason && unknownReasons.includes(x.reason)).length,
                items,
            }
        }
        if (raw.type !== "status") fail(400, "Unknown cleanup query")
        const before =
                raw.beforeTargetNo === undefined
                    ? Number.MAX_SAFE_INTEGER
                    : integer(raw.beforeTargetNo, 1, Number.MAX_SAFE_INTEGER),
            rows = await ctx.db
                .query("cleanupTargets")
                .withIndex("by_channel", (q) =>
                    q.eq("serverId", serverId).eq("channelId", channelId).lt("targetNo", before),
                )
                .order("desc")
                .take(11),
            targets = rows.slice(0, 10)
        const sweep = policy.sweepNo === undefined ? null : await readCleanupSweep(ctx, serverId, policy.sweepNo),
            page = sweep ? await readCleanupPage(ctx, serverId, sweep.sweepNo) : null
        return {
            type: "status",
            settings: publicCleanupSettings(await cleanupSettings(ctx, serverId)),
            policy: publicCleanupPolicy(policy),
            sweep: sweep ? publicCleanupSweep(sweep) : null,
            page: page ? publicCleanupPage(page) : null,
            targets: targets.map(publicCleanupTarget),
            ...(rows.length > 10 ? { nextBeforeTargetNo: targets.at(-1)!.targetNo } : {}),
        }
    },
})

export async function applyCleanupManagement(
    ctx: MutationCtx,
    identity: ConfigurationIdentity,
    context: ReturnType<typeof cleanupContext> | undefined,
    value: Record<string, unknown>,
): Promise<CleanupManageResult> {
    const raw = decode(CleanupManagementOperation, value)
    const sourceOrder = (old: { acceptedCreatedAt?: number; acceptedMessageId?: string }) =>
        identity.source.kind === "chat"
            ? orderedCleanupSource({ messageId: identity.source.messageId, createdAt: identity.createdAt }, old)
            : {}
    const state = await cleanupState(ctx, identity.serverId)
    if (raw.type === "module") {
        const op = raw,
            enabled = op.enabled
        if (state.revision !== integer(op.expectedRevision, 1, Number.MAX_SAFE_INTEGER))
            fail(409, "Cleanup module revision changed")
        const revision = advanceCleanup(state.revision)
        await ctx.db.patch(state._id, { enabled, revision, ...sourceOrder(state) })
        await resetCleanupPolicies(ctx, identity.serverId, revision)
        return {
            duplicate: false,
            type: "settings",
            settings: publicCleanupSettings(await cleanupSettings(ctx, identity.serverId)),
        }
    }
    const channelId = raw.channelId
    if (raw.type === "policy-delete") {
        const policy = await cleanupPolicy(ctx, identity.serverId, channelId, raw.expectedRevision)
        if (policy.enabled || policy.sweepNo !== undefined)
            fail(
                409,
                `Cleanup is still on in this channel. Turn it off first, in chat with !cleanup disable <#${channelId}>`,
                "REFUSED",
            )
        const active = await ctx.db
            .query("cleanupTargets")
            .withIndex("by_channel_active", (q) =>
                q.eq("serverId", identity.serverId).eq("channelId", channelId).eq("active", true),
            )
            .first()
        if (active)
            fail(
                409,
                "A deletion in this channel is not confirmed yet. Remove its cleanup again in a few minutes",
                "REFUSED",
            )
        await ctx.db.delete(policy._id)
        await cleanupCount(ctx, identity.serverId, "policies", -1)
        return { duplicate: false, type: "forgotten", removed: 1, complete: true }
    }
    let policy = await readCleanupPolicy(ctx, identity.serverId, channelId)
    if (raw.type === "configure") {
        const op = raw,
            ageMs = op.ageMs
        if (!context) fail(403, "Native cleanup owner required")
        await cleanupAuthority(ctx, identity.serverId, context, channelId)
        if (!policy) {
            if (op.expectedRevision !== 0) fail(409, "Cleanup policy revision changed")
            await cleanupCount(ctx, identity.serverId, "policies", 1)
            const id = await ctx.db.insert("cleanupPolicies", {
                serverId: identity.serverId,
                channelId,
                revision: 1,
                enabled: false,
                ageMs,
                ownerId: context.actor.userId,
                excludedAuthorIds: [],
                excludedMessageIds: [],
                nextCheckAt: Date.now(),
                ...sourceOrder({}),
            })
            policy = (await ctx.db.get(id))!
        } else {
            if (policy.revision !== integer(op.expectedRevision, 1, Number.MAX_SAFE_INTEGER))
                fail(409, "Cleanup policy revision changed")
            const ordered = sourceOrder(policy)
            await invalidateCleanupPolicy(ctx, policy)
            await ctx.db.patch(policy._id, {
                ageMs,
                ...(identity.source.kind === "job" ? { ownerId: context.actor.userId } : {}),
                ...ordered,
            })
            policy = (await ctx.db.get(policy._id))!
        }
        return { duplicate: false, type: "policy", policy: publicCleanupPolicy(policy) }
    }
    policy = await cleanupPolicy(ctx, identity.serverId, channelId, raw.expectedRevision)
    const ordered = sourceOrder(policy)
    if (raw.type === "enable") {
        const op = raw,
            enabled = op.enabled
        if (enabled) {
            if (!context) fail(403, "Native cleanup owner required")
            if (op.confirm !== true)
                fail(400, "Existing old messages may be deleted, explicit enable confirmation required")
            await cleanupAuthority(ctx, identity.serverId, context, channelId)
        }
        await invalidateCleanupPolicy(ctx, policy)
        await ctx.db.patch(policy._id, { enabled, ...(enabled ? { ownerId: context!.actor.userId } : {}), ...ordered })
    } else if (raw.type === "exclude" || raw.type === "exclusions") {
        let lists = { excludedAuthorIds: policy.excludedAuthorIds, excludedMessageIds: policy.excludedMessageIds }
        if (raw.type === "exclusions")
            lists = { excludedAuthorIds: raw.excludedAuthorIds, excludedMessageIds: raw.excludedMessageIds }
        else {
            const key = raw.kind === "author" ? "excludedAuthorIds" : "excludedMessageIds",
                old = policy[key]
            lists[key] = raw.add ? Array.from(new Set([...old, ...raw.ids])) : old.filter((x) => !raw.ids.includes(x))
        }
        const others = (
                await ctx.db
                    .query("cleanupPolicies")
                    .withIndex("by_channel", (q) => q.eq("serverId", identity.serverId))
                    .take(CLEANUP_POLICY_LIMIT)
            ).filter((x) => x.channelId !== channelId),
            refused = cleanupExclusionsRefusal(policy, lists, others)
        if (refused) fail(429, `${refused}. Remove some first`, "REFUSED")
        await invalidateCleanupPolicy(ctx, policy)
        await ctx.db.patch(policy._id, { ...lists, ...ordered })
    } else fail(400, "Unknown cleanup management operation")
    return { duplicate: false, type: "policy", policy: publicCleanupPolicy((await ctx.db.get(policy._id))!) }
}

/** Policies one transaction of a module switch goes through. Each can stop a sweep with a page of 50 waiting deletions */
const MODULE_BATCH = 10
/**
 * Stops the sweeps that started before a module switch and makes every policy due again, MODULE_BATCH policies a transaction in channel
 * order, the first ones in the switch itself. A later switch goes through them again, so this pass stops once the module revision moved on
 */
async function resetCleanupPolicies(ctx: MutationCtx, serverId: string, revision: number, after?: string) {
    if ((await cleanupSettings(ctx, serverId))?.revision !== revision) return
    const policies = await ctx.db
        .query("cleanupPolicies")
        .withIndex("by_channel", (q) =>
            after === undefined ? q.eq("serverId", serverId) : q.eq("serverId", serverId).gt("channelId", after),
        )
        .take(MODULE_BATCH)
    for (const policy of policies) {
        const sweep = policy.sweepNo === undefined ? null : await readCleanupSweep(ctx, serverId, policy.sweepNo)
        // A sweep started since the switch already runs under it
        if (sweep?.moduleRevision === revision) continue
        if (sweep) await cancelCleanupSweep(ctx, sweep)
        await ctx.db.patch(policy._id, {
            sweepNo: undefined,
            nextCheckAt: Date.now(),
            blockedReason: undefined,
            tries: undefined,
        })
    }
    if (policies.length === MODULE_BATCH)
        await ctx.scheduler.runAfter(0, internal.cleanup.resetPolicies, {
            serverId,
            revision,
            after: policies.at(-1)!.channelId,
        })
}
export const resetPolicies = internalMutation({
    args: { serverId: v.string(), revision: v.number(), after: v.string() },
    handler: (ctx, { serverId, revision, after }) => resetCleanupPolicies(ctx, serverId, revision, after),
})

/**
 * Saves a policy's age, owner, exclusions and switch, as a backup restore does. A new policy counts toward the server's limit, and one that
 * exists drops its sweep and plan and takes its next revision first, as every change to it does. The caller has checked who may turn a policy on
 */
export async function saveCleanupPolicy(
    ctx: MutationCtx,
    serverId: string,
    policy: Doc<"cleanupPolicies"> | null,
    value: Pick<
        Doc<"cleanupPolicies">,
        "channelId" | "enabled" | "ageMs" | "ownerId" | "excludedAuthorIds" | "excludedMessageIds"
    >,
) {
    if (!policy) {
        await cleanupCount(ctx, serverId, "policies", 1)
        await ctx.db.insert("cleanupPolicies", { serverId, revision: 1, nextCheckAt: Date.now(), ...value })
        return
    }
    await invalidateCleanupPolicy(ctx, policy)
    const { channelId: _channelId, ...fields } = value
    await ctx.db.patch(policy._id, fields)
}
