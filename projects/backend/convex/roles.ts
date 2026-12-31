import { requireTurnstileSetup, turnstileSetup } from "./turnstile.ts"
import { v } from "convex/values"
import {
    RolesManageOperation,
    RolesManageRequest,
    RolesMemberQueryRequest,
    RolesPolicyRequest,
    RolesQueryRequest,
    type RolesManageResult,
    type RolesMemberQueryResult,
    type RolesPolicyResult,
    type RolesQueryResult,
    type RolesSettings,
} from "@neonflux/contracts/roles"
import { serviceMutation, serviceQuery } from "./serviceGuard.ts"
import type { MutationCtx } from "./_generated/server.js"
import type { Doc } from "./_generated/dataModel.js"
import { actor, administrator } from "./moderationDomain.ts"
import {
    autoroleIds,
    consumerKey,
    defaultRolesSettings,
    mappings,
    memberContext,
    reservations,
    roleSnapshots,
    rolesCritical,
    ROLES_DAY,
    safeRole,
} from "./rolesDomain.ts"
import { rolePolicy } from "./roleClaims.ts"
import { queueStaffRole } from "./rulesStanding.ts"
import {
    keepRoleRemovalOpen,
    forgetRoleOwner,
    ownerReferences,
    publicRoleClaim,
    publicRolePanel,
    publicWithdrawal,
    readRolesSettings,
    rolePanel,
    rolesAcknowledgment,
    rolesReceipt,
    rolesState,
    roleWithdrawal,
} from "./rolesStore.ts"
import { requireAdministrator } from "./moderationStore.ts"
import { decode, fail, integer, name, requireReadMember, source, type AuditActor } from "./validation.ts"
import { auditedChange } from "./auditLog.ts"
import { configurationScopes, hasOverlappingActiveDashboardJob } from "./configurationScope.ts"
import {
    deleteScopeFieldRevisions,
    extractChangedFieldKeys,
    recordScopeFieldRevisions,
    sourceFromAuditActor,
} from "./configurationScopeRevisions.ts"

/** Revisions of one panel or of autorole whose role changes its history reads */
const HISTORY_REVISIONS = 100

/**
 * Refuses a list with a role NeonFlux must not give. A role the list already held that was deleted since is let through: Nothing can
 * give it, and refusing it would keep staff from changing the list at all
 */
function checkListedRoles(
    serverId: string,
    roleIds: readonly string[],
    listed: readonly string[],
    snapshots: unknown,
    staffRoleIds: string[],
) {
    const observed = roleSnapshots(snapshots)
    for (const roleId of roleIds)
        if (!listed.includes(roleId) || observed.some((role) => role.roleId === roleId))
            safeRole(serverId, roleId, observed, staffRoleIds, true)
}
async function configReferences(
    ctx: MutationCtx,
    serverId: string,
    key: string,
    roleIds: string[],
    now: number,
    postNo?: number,
) {
    const old = await ctx.db
        .query("roleReferences")
        .withIndex("by_consumer", (q) => q.eq("serverId", serverId).eq("consumerKey", key).eq("configuration", true))
        .take(1001)
    for (const roleId of roleIds) {
        const existing = old.find((x) => x.roleId === roleId)
        if (existing) {
            if (postNo !== undefined && existing.postNo !== postNo) await ctx.db.patch(existing._id, { postNo })
            continue
        }
        await ctx.db.insert("roleReferences", {
            serverId,
            consumerKey: key,
            roleId,
            configuration: true,
            desired: true,
            createdAt: now,
            ...(postNo !== undefined ? { postNo } : {}),
        })
    }
}
async function withdrawBatch(ctx: MutationCtx, job: Doc<"roleWithdrawals">, now: number) {
    await keepRoleRemovalOpen(ctx, job.serverId, job.consumerKey, now)
    await ctx.db.patch(job._id, { step: job.step + 1 })
    if (job.status === "complete") return publicWithdrawal(ctx, (await ctx.db.get(job._id))!)
    const panelName = job.consumerKey.startsWith("panel:") ? job.consumerKey.split(":")[1]! : undefined,
        revision = Number(job.consumerKey.split(":").at(-1))
    if (panelName) {
        const acknowledgments = await ctx.db
            .query("roleAcknowledgments")
            .withIndex("by_panel", (q) =>
                q.eq("serverId", job.serverId).eq("panelName", panelName).eq("rulesRevision", revision),
            )
            .take(10)
        for (const ack of acknowledgments) {
            await ctx.db.delete(ack._id)
        }
    }
    const refs = await ctx.db
        .query("roleReferences")
        .withIndex("by_consumer", (q) =>
            q.eq("serverId", job.serverId).eq("consumerKey", job.consumerKey).eq("configuration", false),
        )
        .take(10)
    let blocked = false
    for (const ref of refs) {
        const owner = ref.ownershipId ? await ctx.db.get(ref.ownershipId) : null
        if (!owner || (owner.status === "idle" && !owner.owned)) {
            await ctx.db.delete(ref._id)
            if (owner && !(await ownerReferences(ctx, owner._id)).length) {
                await ctx.db.delete(owner._id)
            }
        } else {
            await ctx.db.patch(ref._id, { desired: false })
            if (owner.status !== "idle") blocked = true
        }
    }
    const remaining = await ctx.db
        .query("roleReferences")
        .withIndex("by_consumer", (q) =>
            q.eq("serverId", job.serverId).eq("consumerKey", job.consumerKey).eq("configuration", false),
        )
        .first()
    const remainingAcknowledgment = panelName
        ? await ctx.db
              .query("roleAcknowledgments")
              .withIndex("by_panel", (q) =>
                  q.eq("serverId", job.serverId).eq("panelName", panelName).eq("rulesRevision", revision),
              )
              .first()
        : null
    if (!remaining && !remainingAcknowledgment) {
        const configRefs = await ctx.db
            .query("roleReferences")
            .withIndex("by_consumer", (q) =>
                q.eq("serverId", job.serverId).eq("consumerKey", job.consumerKey).eq("configuration", true),
            )
            .take(21)
        for (const ref of configRefs) {
            await ctx.db.delete(ref._id)
        }
        if (
            await ctx.db
                .query("roleReferences")
                .withIndex("by_consumer", (q) =>
                    q.eq("serverId", job.serverId).eq("consumerKey", job.consumerKey).eq("configuration", true),
                )
                .first()
        ) {
            await ctx.db.patch(job._id, { status: "pending" })
            return publicWithdrawal(ctx, (await ctx.db.get(job._id))!)
        }
        if (panelName) {
            const panel = await ctx.db
                .query("rolePanels")
                .withIndex("by_server_name", (q) => q.eq("serverId", job.serverId).eq("name", panelName))
                .unique()
            if (panel && (job.deletePanel || panel.published?.revision === revision)) {
                if (job.deletePanel) {
                    // A different retained revision needs its own explicit withdrawal first
                    const prefix = `panel:${panelName}:`
                    const retained = await ctx.db
                        .query("roleReferences")
                        .withIndex("by_configuration_key", (q) =>
                            q
                                .eq("serverId", job.serverId)
                                .eq("configuration", true)
                                .gte("consumerKey", prefix)
                                .lt("consumerKey", `${prefix}\uffff`),
                        )
                        .first()
                    if (retained) fail(409, "Other panel revisions retained")
                    await ctx.db.delete(panel._id)
                    await deleteScopeFieldRevisions(ctx, job.serverId, "roles", `panel:${panelName}`)
                } else await ctx.db.patch(panel._id, { published: undefined, withdrawing: false })
                // Bump dashboardRevision only on the terminal completion step that removes or unpublishes the panel
                const state = await rolesState(ctx, job.serverId)
                if (state.dashboardRevision >= Number.MAX_SAFE_INTEGER) fail(429, "Settings revision exhausted")
                await ctx.db.patch(state._id, { dashboardRevision: state.dashboardRevision + 1 })
            }
        }
        await ctx.db.patch(job._id, { status: "complete", expiresAt: now + ROLES_DAY })
    } else await ctx.db.patch(job._id, { status: blocked ? "blocked" : "pending" })
    return publicWithdrawal(ctx, (await ctx.db.get(job._id))!)
}
export const manage = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<RolesManageResult> => {
        const input = decode(RolesManageRequest, request),
            now = Date.now(),
            identity = source(input, now),
            op = input.operation
        const who = await requireAdministrator(ctx, identity.serverId, input.actor, rolesCritical(op))
        if (op.type === "settings") requireTurnstileSetup(op.patch)
        if (
            op.type !== "withdraw-next" &&
            op.type !== "withdraw-departed" &&
            (await hasOverlappingActiveDashboardJob(
                ctx,
                identity.serverId,
                "roles",
                configurationScopes("roles", op),
                now,
                {
                    allowConfiguredRoleWithdrawal: op.type === "withdraw" || op.type === "autorole-withdraw",
                },
            ))
        )
            fail(409, "A dashboard change to this setting is currently applying")
        return changeRoles(
            ctx,
            identity,
            { userId: who.userId, source: input.source === "dashboard" ? "dashboard" : "command" },
            op,
            now,
        )
    },
})

// Chat and the website change role settings and panels here, which records each change in the audit log. Withdrawal steps the
// bot runs on its own and the binding of a panel the website just published are part of an earlier recorded change
const AUDITED_ROLE_OPERATIONS = [
    "settings",
    "panel-create",
    "panel-update",
    "panel-bind",
    "withdraw",
    "autorole-withdraw",
]
export function changeRoles(
    ctx: MutationCtx,
    identity: Parameters<typeof applyRoleManagement>[1],
    actor: AuditActor,
    op: Record<string, unknown>,
    now: number,
) {
    const apply = async () => {
        const result = await applyRoleManagement(ctx, identity, op, now)
        if (!result.duplicate && AUDITED_ROLE_OPERATIONS.includes(String(op.type))) {
            const state = await readRolesSettings(ctx, identity.serverId)
            const nextRev = state?.dashboardRevision ?? 0
            const scopes = configurationScopes("roles", op)
            const keys = extractChangedFieldKeys("roles", op)
            const fieldActor = {
                actorId: actor.userId,
                ...(actor.name ? { actorName: actor.name } : {}),
                source: sourceFromAuditActor(actor),
                at: now,
            }
            for (const scopeKey of scopes) {
                const scopedKeys =
                    scopeKey === "settings:autorole"
                        ? keys.filter(
                              (k) =>
                                  k === "autoroleEnabled" ||
                                  k === "humansOnly" ||
                                  k === "autoroleIds" ||
                                  k === "reservations",
                          )
                        : scopeKey === "settings:verification"
                          ? keys.filter(
                                (k) =>
                                    k === "verificationEnabled" ||
                                    k === "turnstileEnabled" ||
                                    k === "verificationKickEnabled" ||
                                    k === "verificationKickHours",
                            )
                          : scopeKey === "settings:reaction"
                            ? keys.filter((k) => k === "panelsEnabled")
                            : keys
                await recordScopeFieldRevisions(
                    ctx,
                    identity.serverId,
                    "roles",
                    scopeKey,
                    nextRev,
                    scopedKeys,
                    fieldActor,
                )
            }
        }
        return result
    }
    if (!AUDITED_ROLE_OPERATIONS.includes(String(op.type))) return apply()
    return auditedChange(
        ctx,
        identity.serverId,
        actor,
        "roles",
        op,
        async () => ({
            settings: (await readRolesSettings(ctx, identity.serverId))?.config ?? defaultRolesSettings(),
            panels: await ctx.db
                .query("rolePanels")
                .withIndex("by_server_name", (q) => q.eq("serverId", identity.serverId))
                .take(52),
        }),
        apply,
    )
}

// A posted reaction panel changes under its posted message and revision, so the grants its reactions gave stay covered by
// its role references. An emoji whose role changed waits until the bot cleared its reactions, so a reaction left under the
// old meaning never counts for the new role. Switching to one choice needs a new message, because members may hold
// several of its roles
async function changePanelInPlace(
    ctx: MutationCtx,
    serverId: string,
    panel: Doc<"rolePanels">,
    maps: Doc<"rolePanels">["mappings"],
    patch: { enabled?: boolean; exclusive?: boolean },
    now: number,
): Promise<RolesManageResult> {
    const published = panel.published
    if (!published || published.revision !== panel.revision) fail(409, "Panel is not posted at its current revision")
    if (!maps.length)
        fail(
            409,
            `A posted panel needs at least one role. Retire it with !roles retire ${panel.name} instead`,
            "REFUSED",
        )
    if (patch.exclusive === true && !panel.exclusive)
        fail(409, "Switching to one choice needs a new panel message", "REFUSED")
    const before = new Map(published.mappings.map((x) => [x.emoji, x.roleId])),
        after = new Map(maps.map((x) => [x.emoji, x.roleId]))
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
        (emoji) => before.get(emoji) !== after.get(emoji),
    )
    // An accepted rules message stands for the role it gave, so another emoji or role asks everyone again
    if (
        panel.kind === "verification" &&
        (changed.length || (patch.exclusive !== undefined && patch.exclusive !== panel.exclusive))
    )
        fail(409, "Another emoji or role for the rules needs a new message", "REFUSED")
    const pendingClear = [...new Set([...(published.pendingClear ?? []), ...changed])]
    if (pendingClear.length > 40)
        fail(
            409,
            `Panel ${panel.name} still has reactions to update. Run !roles reactions ${panel.name} first`,
            "REFUSED",
        )
    const exclusive = patch.exclusive ?? panel.exclusive
    await ctx.db.patch(panel._id, {
        mappings: maps,
        enabled: patch.enabled ?? panel.enabled,
        exclusive,
        published: {
            ...published,
            mappings: maps,
            exclusive,
            ...(pendingClear.length ? { pendingClear } : {}),
            // A clear the bot started before this change may have run before it, so its report no longer counts
            ...(changed.length ? { clearGeneration: (published.clearGeneration ?? 0) + 1 } : {}),
        },
    })
    const key = consumerKey(panel.name, panel.revision),
        roleIds = maps.map((x) => x.roleId)
    await configReferences(ctx, serverId, key, roleIds, now, published.postNo)
    // A role the panel no longer gives stops being configured. Members who hold it through the panel lose it at their next
    // reaction check, when NeonFlux gave it and nothing else needs it
    for (const ref of await ctx.db
        .query("roleReferences")
        .withIndex("by_consumer", (q) => q.eq("serverId", serverId).eq("consumerKey", key).eq("configuration", true))
        .take(1001))
        if (!roleIds.includes(ref.roleId)) await ctx.db.delete(ref._id)
    return { duplicate: false, type: "panel", panel: publicRolePanel((await ctx.db.get(panel._id))!) }
}

// Dashboard jobs pass the operation they stored, so it is decoded here for chat and the website alike
export async function applyRoleManagement(
    ctx: MutationCtx,
    identity: { serverId: string; messageId: string } | { serverId: string; jobId: string; phase?: "bind" },
    value: Record<string, unknown>,
    now: number,
): Promise<RolesManageResult> {
    const op = decode(RolesManageOperation, value),
        sourceKey = "jobId" in identity ? `job:${identity.jobId}:${identity.phase ?? "configure"}` : identity.messageId
    const receiptKey =
        op.type === "withdraw-departed"
            ? `${sourceKey}:departed:${op.withdrawalId}:${op.userId}:${op.joinedAt}`
            : op.type === "withdraw-next"
              ? `${sourceKey}:next:${op.withdrawalId}:${op.expectedStep}`
              : op.type === "withdraw" || op.type === "autorole-withdraw"
                ? // Retiring a panel or autorole withdraws each of its revisions in one command
                  `${sourceKey}:${op.type}:${op.revision}`
                : op.type === "panel-bind" && !("jobId" in identity)
                  ? // One command creates a panel, posts it and binds the post
                    `${sourceKey}:bind`
                  : sourceKey
    if (!(await rolesReceipt(ctx, identity.serverId, receiptKey, now))) return { duplicate: true }
    const current = await rolesState(ctx, identity.serverId),
        policy = await rolePolicy(ctx, identity.serverId)
    if (["settings", "panel-create", "panel-update", "panel-bind", "withdraw", "autorole-withdraw"].includes(op.type)) {
        const revision = current.dashboardRevision
        if (revision >= Number.MAX_SAFE_INTEGER) fail(429, "Settings revision exhausted")
        await ctx.db.patch(current._id, { dashboardRevision: revision + 1 })
    }
    if (op.type === "settings") {
        // Chat edits of whole role lists name the revision they read, so a concurrent edit is never overwritten
        if (op.expectedRevision !== undefined && op.expectedRevision !== current.config.revision)
            fail(409, "Role settings changed")
        const { autoroleIds: autoroles, reservations: reserved, ...flags } = op.patch,
            changedRoles = autoroles !== undefined || reserved !== undefined
        if (changedRoles && current.config.revision >= Number.MAX_SAFE_INTEGER) fail(429, "Autorole revision exhausted")
        const next: RolesSettings = {
            ...structuredClone(current.config),
            ...flags,
            ...(autoroles ? { autoroleIds: [...new Set(autoroles)] } : {}),
            ...(reserved ? { reservations: reservations(reserved) } : {}),
            revision: current.config.revision + (changedRoles ? 1 : 0),
        }
        const configured = autoroleIds(next)
        if (configured.length > 1000) fail(400, "Autorole configuration supports at most 1000 distinct roles")
        if (changedRoles || flags.autoroleEnabled === true) {
            checkListedRoles(identity.serverId, configured, autoroleIds(current.config), op.roles, policy.staffRoleIds)
        }
        await ctx.db.patch(current._id, {
            config: next,
            ...(next.verificationKickEnabled && !current.config.verificationKickEnabled ? { kickSince: now } : {}),
        })
        if (changedRoles) await configReferences(ctx, identity.serverId, `autorole:${next.revision}`, configured, now)
        if (next.verificationEnabled && !current.config.verificationEnabled)
            await queueStaffRole(ctx, identity.serverId, now)
        return { duplicate: false, type: "settings", settings: next }
    }
    if (op.type === "panel-create") {
        const panelName = name(op.name),
            kind = op.kind
        if (
            await ctx.db
                .query("rolePanels")
                .withIndex("by_server_name", (q) => q.eq("serverId", identity.serverId).eq("name", panelName))
                .unique()
        )
            // The commands that set the rules up explain a taken name themselves
            if (kind === "verification") fail(409, "Panel already exists")
            else
                fail(
                    409,
                    `A role panel named ${panelName} already exists. Choose another name, or look at it with !roles show ${panelName}`,
                    "REFUSED",
                )
        if (
            (
                await ctx.db
                    .query("rolePanels")
                    .withIndex("by_server_kind", (q) => q.eq("serverId", identity.serverId).eq("kind", kind))
                    .take(kind === "reaction" ? 51 : 2)
            ).length >= (kind === "reaction" ? 50 : 1)
        )
            if (kind === "verification") fail(429, "Panel capacity reached")
            else
                fail(
                    429,
                    "This server has 50 role panels, the most it can have. Delete one you no longer need with !roles delete <name> first",
                    "REFUSED",
                )
        const maps = op.mappings === undefined ? [] : mappings(op.mappings)
        if (kind === "verification" && maps.length > 1) fail(400, "Verification requires one access role")
        if (maps.length) {
            const observed = roleSnapshots(op.roles)
            for (const map of maps) safeRole(identity.serverId, map.roleId, observed, policy.staffRoleIds, true)
        }
        if (current.nextPanelRevision >= Number.MAX_SAFE_INTEGER) fail(429, "Panel revision sequence exhausted")
        const revision = current.nextPanelRevision
        await ctx.db.patch(current._id, { nextPanelRevision: revision + 1 })
        const id = await ctx.db.insert("rolePanels", {
            serverId: identity.serverId,
            name: panelName,
            ...(op.title ? { title: op.title } : {}),
            kind,
            revision,
            enabled: true,
            exclusive: op.exclusive ?? false,
            mappings: maps,
            withdrawing: false,
        })
        await configReferences(
            ctx,
            identity.serverId,
            consumerKey(panelName, revision),
            maps.map((x) => x.roleId),
            now,
        )
        return { duplicate: false, type: "panel", panel: publicRolePanel((await ctx.db.get(id))!) }
    }
    if (op.type === "panel-update") {
        const panel = await rolePanel(ctx, identity.serverId, op.name, op.expectedRevision),
            patch = op.patch
        if (!Object.keys(patch).length || panel.withdrawing) fail(409, "Panel cannot be changed")
        const maps = patch.mappings === undefined ? panel.mappings : mappings(patch.mappings)
        if (panel.kind === "verification" && maps.length > 1) fail(400, "Verification requires one access role")
        if (patch.mappings !== undefined || patch.enabled === true) {
            checkListedRoles(
                identity.serverId,
                maps.map((map) => map.roleId),
                panel.mappings.map((map) => map.roleId),
                op.roles,
                policy.staffRoleIds,
            )
        }
        if (op.inPlace) return changePanelInPlace(ctx, identity.serverId, panel, maps, patch, now)
        const semanticChange = patch.mappings !== undefined || patch.exclusive !== undefined
        if (semanticChange && current.nextPanelRevision >= Number.MAX_SAFE_INTEGER)
            fail(429, "Panel revision sequence exhausted")
        const revision = semanticChange ? current.nextPanelRevision : panel.revision
        if (semanticChange) await ctx.db.patch(current._id, { nextPanelRevision: revision + 1 })
        await ctx.db.patch(panel._id, {
            mappings: maps,
            revision,
            enabled: patch.enabled ?? panel.enabled,
            exclusive: patch.exclusive ?? panel.exclusive,
        })
        await configReferences(
            ctx,
            identity.serverId,
            consumerKey(panel.name, revision),
            maps.map((x) => x.roleId),
            now,
        )
        return { duplicate: false, type: "panel", panel: publicRolePanel((await ctx.db.get(panel._id))!) }
    }
    if (op.type === "panel-bind") {
        const panel = await rolePanel(ctx, identity.serverId, op.name, op.expectedRevision),
            postNo = op.postNo
        if (!panel.mappings.length || panel.withdrawing) fail(409, "Panel is not publishable")
        const post = await ctx.db
            .query("publishingPosts")
            .withIndex("by_server_post", (q) => q.eq("serverId", identity.serverId).eq("postNo", postNo))
            .unique()
        if (
            !post ||
            post.generation !== op.expectedPostGeneration ||
            post.outcome !== "sent" ||
            !post.messageId ||
            !post.confirmedCanonicalContent ||
            !post.attemptId
        )
            fail(409, "Published panel post is not confirmed")
        const attempt = await ctx.db.get(post.attemptId)
        if (!attempt || attempt.unresolved || attempt.action !== "send" || post.generation !== 1)
            fail(409, "Panel requires a fresh published message")
        const key = consumerKey(panel.name, panel.revision)
        const bindings = await ctx.db
            .query("roleReferences")
            .withIndex("by_server_post", (q) => q.eq("serverId", identity.serverId).eq("postNo", postNo))
            .take(21)
        if (
            bindings.some((x) => x.consumerKey !== key) ||
            (panel.published &&
                panel.published.messageId === post.messageId &&
                panel.published.revision !== panel.revision)
        )
            fail(409, "Old panel message cannot be reinterpreted")
        // A fresh message of a posted panel takes a new revision, so the earlier message keeps the grants it gave under its
        // own revision and gives nothing more. Fresh rules are accepted again
        let revision = panel.revision
        if (panel.published?.revision === panel.revision && panel.published.messageId !== post.messageId) {
            if (current.nextPanelRevision >= Number.MAX_SAFE_INTEGER) fail(429, "Panel revision sequence exhausted")
            revision = current.nextPanelRevision
            await ctx.db.patch(current._id, { nextPanelRevision: revision + 1 })
        }
        const published = {
            revision,
            publishedAt: panel.published?.messageId === post.messageId ? panel.published.publishedAt : now,
            postNo,
            postGeneration: post.generation,
            channelId: post.channelId,
            messageId: post.messageId,
            botId: post.botId,
            content: post.confirmedCanonicalContent,
            mappings: panel.mappings,
            exclusive: panel.exclusive,
            ...(panel.published?.messageId === post.messageId && panel.published.pendingClear
                ? { pendingClear: panel.published.pendingClear }
                : {}),
            ...(panel.published?.messageId === post.messageId && panel.published.clearGeneration !== undefined
                ? { clearGeneration: panel.published.clearGeneration }
                : {}),
        }
        await ctx.db.patch(panel._id, { revision, published, ...(op.activate ? { enabled: true } : {}) })
        if (op.activate)
            await ctx.db.patch(current._id, {
                config: {
                    ...current.config,
                    ...(panel.kind === "reaction" ? { panelsEnabled: true } : { verificationEnabled: true }),
                },
            })
        await configReferences(
            ctx,
            identity.serverId,
            consumerKey(panel.name, revision),
            panel.mappings.map((x) => x.roleId),
            now,
            postNo,
        )
        if (panel.kind === "verification") await queueStaffRole(ctx, identity.serverId, now)
        return { duplicate: false, type: "panel", panel: publicRolePanel((await ctx.db.get(panel._id))!) }
    }
    if (op.type === "withdraw" || op.type === "autorole-withdraw") {
        const revision = op.revision,
            panel = op.type === "withdraw" ? await rolePanel(ctx, identity.serverId, op.name) : null
        if ((panel && revision > panel.revision) || (!panel && revision > current.config.revision))
            fail(400, "Invalid withdrawal revision")
        const key = panel ? consumerKey(panel.name, revision) : `autorole:${revision}`
        // Earlier revisions may grant roles the current list still gives, so none is withdrawn while it has any
        if (!panel && autoroleIds(current.config).length) fail(409, "Remove autorole configuration first")
        const existing = await ctx.db
            .query("roleWithdrawals")
            .withIndex("by_consumer", (q) => q.eq("serverId", identity.serverId).eq("consumerKey", key))
            .unique()
        const deletePanel = op.type === "withdraw" && op.deletePanel === true
        // A published panel stops taking choices when its first revision starts to withdraw, since an earlier
        // revision may stall before the published one is reached
        if (panel && (panel.published || deletePanel))
            await ctx.db.patch(panel._id, { withdrawing: true, enabled: false })
        let job = existing
        if (!job) {
            const id = await ctx.db.insert("roleWithdrawals", {
                serverId: identity.serverId,
                consumerKey: key,
                step: 0,
                status: "pending",
                deletePanel,
                createdAt: now,
            })
            job = (await ctx.db.get(id))!
        } else if (job.status === "complete" || (deletePanel && !job.deletePanel)) {
            // A finished removal runs again, so deleting a retired panel or retiring a republished revision is not left half done
            await ctx.db.patch(job._id, {
                ...(job.status === "complete" ? { status: "pending" as const, expiresAt: undefined } : {}),
                deletePanel: job.deletePanel || deletePanel,
            })
            job = (await ctx.db.get(job._id))!
        }
        return { duplicate: false, type: "withdrawal", withdrawal: await withdrawBatch(ctx, job, now) }
    }
    if (op.type === "withdraw-next") {
        const job = await roleWithdrawal(ctx, identity.serverId, op.withdrawalId)
        if (job.step !== op.expectedStep) fail(409, "Withdrawal step changed")
        return { duplicate: false, type: "withdrawal", withdrawal: await withdrawBatch(ctx, job, now) }
    }
    if (op.type === "withdraw-departed") {
        const job = await roleWithdrawal(ctx, identity.serverId, op.withdrawalId),
            { userId, joinedAt } = op
        requireReadMember(op, userId)
        integer(op.observedAt, now - 60000, now + 1000)
        if (op.currentJoinedAt === joinedAt) fail(409, "Membership epoch still current")
        await keepRoleRemovalOpen(ctx, identity.serverId, job.consumerKey, now)
        const refs = await ctx.db
            .query("roleReferences")
            .withIndex("by_consumer", (q) =>
                q.eq("serverId", identity.serverId).eq("consumerKey", job.consumerKey).eq("configuration", false),
            )
            .take(11)
        for (const ref of refs) {
            const owner = ref.ownershipId ? await ctx.db.get(ref.ownershipId) : null
            if (!owner || owner.userId !== userId || owner.joinedAt !== joinedAt) continue
            // The roles went with the membership, so a change that stayed unconfirmed is settled too, once nothing can carry it out any more
            if (!(await forgetRoleOwner(ctx, owner, now))) fail(409, "Unresolved role ownership preserved")
        }
        const acknowledgment = await ctx.db
            .query("roleAcknowledgments")
            .withIndex("by_server_member", (q) =>
                q.eq("serverId", identity.serverId).eq("userId", userId).eq("joinedAt", joinedAt),
            )
            .unique()
        if (acknowledgment && job.consumerKey === consumerKey(acknowledgment.panelName, acknowledgment.rulesRevision)) {
            await ctx.db.delete(acknowledgment._id)
        }
        return { duplicate: false, type: "withdrawal", withdrawal: await withdrawBatch(ctx, job, now) }
    }
    fail(400, "Invalid role operation")
}

export const query = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<RolesQueryResult> => {
        const input = decode(RolesQueryRequest, request),
            serverId = input.serverId,
            op = input.operation
        const who = actor(input.actor)
        if (op.type === "claim-list" && who.userId === op.userId && !administrator(who)) {
            if ((await rolePolicy(ctx, serverId)).defcon !== 3) fail(403, "DEFCON restriction")
        } else await requireAdministrator(ctx, serverId, input.actor, true)
        if (op.type === "settings")
            return {
                type: "settings",
                settings: (await readRolesSettings(ctx, serverId))?.config ?? defaultRolesSettings(),
                turnstile: turnstileSetup() !== "off",
            }
        if (op.type === "panel-show")
            return { type: "panel", panel: publicRolePanel(await rolePanel(ctx, serverId, op.name)) }
        if (op.type === "panel-list") {
            const page = op.page ?? 1
            const rows = await ctx.db
                .query("rolePanels")
                .withIndex("by_server_name", (q) => q.eq("serverId", serverId))
                .take(52)
            return {
                type: "panels",
                panels: rows.slice((page - 1) * 10, page * 10).map(publicRolePanel),
                page,
                totalPages: Math.max(1, Math.ceil(rows.length / 10)),
            }
        }
        if (op.type === "claim-list") {
            const { userId, joinedAt } = op
            const page = await ctx.db
                .query("roleOwnership")
                .withIndex("by_server_member_role", (q) =>
                    joinedAt === undefined
                        ? q.eq("serverId", serverId).eq("userId", userId)
                        : q.eq("serverId", serverId).eq("userId", userId).eq("joinedAt", joinedAt),
                )
                .paginate({ numItems: 10, cursor: op.cursor ?? null })
            return {
                type: "claims",
                claims: await Promise.all(page.page.map((row) => publicRoleClaim(ctx, row))),
                ...(page.isDone ? {} : { nextCursor: page.continueCursor }),
            }
        }
        if (op.type === "configuration-list") {
            const prefix = op.name === undefined ? "autorole:" : `panel:${name(op.name)}:`
            const rows = ctx.db
                .query("roleReferences")
                .withIndex("by_configuration_key", (q) =>
                    q
                        .eq("serverId", serverId)
                        .eq("configuration", true)
                        .gte("consumerKey", prefix)
                        .lt("consumerKey", `${prefix}\uffff`),
                )
            const page = await rows.paginate({ numItems: 10, cursor: op.cursor ?? null })
            return {
                type: "configurations",
                references: page.page.map((row) => ({
                    consumerKey: row.consumerKey,
                    roleId: row.roleId,
                    ...(row.postNo !== undefined ? { postNo: row.postNo } : {}),
                })),
                ...(page.isDone ? {} : { nextCursor: page.continueCursor }),
            }
        }
        if (op.type === "history") {
            // A panel keeps one consumer key for each revision that gave roles, so the newest changes of every key are read and merged
            const prefix = op.name === undefined ? "autorole:" : `panel:${name(op.name)}:`,
                before = op.cursor === undefined ? Infinity : Number(op.cursor),
                changes: Doc<"roleAttempts">[] = []
            if (Number.isNaN(before)) fail(400, "Invalid cursor")
            let after = prefix
            for (let revision = 0; revision < HISTORY_REVISIONS; revision++) {
                const from = after,
                    next = await ctx.db
                        .query("roleAttempts")
                        .withIndex("by_consumer", (q) =>
                            q.eq("serverId", serverId).gt("consumerKey", from).lt("consumerKey", `${prefix}\uffff`),
                        )
                        .first()
                if (!next) break
                after = next.consumerKey
                changes.push(
                    ...(await ctx.db
                        .query("roleAttempts")
                        .withIndex("by_consumer", (q) => {
                            const rows = q.eq("serverId", serverId).eq("consumerKey", next.consumerKey)
                            return Number.isFinite(before) ? rows.lt("_creationTime", before) : rows
                        })
                        .order("desc")
                        .take(11)),
                )
            }
            changes.sort((a, b) => b._creationTime - a._creationTime)
            return {
                type: "history",
                changes: changes.slice(0, 10).map((row) => ({
                    userId: row.userId,
                    roleId: row.roleId,
                    action: row.action,
                    outcome: row.outcome,
                    at: row.finishedAt ?? row.createdAt,
                })),
                ...(changes.length > 10 ? { nextCursor: String(changes[9]!._creationTime) } : {}),
            }
        }
        if (op.type === "withdrawal-open") {
            // Commands name the panel, so its removals are read by their consumer prefix: One per revision that gave roles,
            // and a finished one is kept a day
            const prefix = op.name === undefined ? "autorole:" : `panel:${name(op.name)}:`
            const rows = await ctx.db
                .query("roleWithdrawals")
                .withIndex("by_consumer", (q) =>
                    q.eq("serverId", serverId).gte("consumerKey", prefix).lt("consumerKey", `${prefix}\uffff`),
                )
                .filter((q) => q.neq(q.field("status"), "complete"))
                .take(256)
            const row = rows.sort((a, b) => b.createdAt - a.createdAt)[0]
            if (!row) fail(404, "Role withdrawal not found")
            return { type: "withdrawal", withdrawal: await publicWithdrawal(ctx, row) }
        }
        // A shown removal always pages its targets, from the first page without a cursor
        if (op.type === "withdrawal-show")
            return {
                type: "withdrawal",
                withdrawal: await publicWithdrawal(
                    ctx,
                    await roleWithdrawal(ctx, serverId, op.withdrawalId),
                    op.cursor ?? null,
                ),
            }
        fail(400, "Invalid role query")
    },
})
export const memberQuery = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<RolesMemberQueryResult> => {
        const input = decode(RolesMemberQueryRequest, request),
            serverId = input.serverId
        const member = memberContext(input.context),
            panels = await ctx.db
                .query("rolePanels")
                .withIndex("by_server_name", (q) => q.eq("serverId", serverId))
                .take(52)
        return {
            settings: (await readRolesSettings(ctx, serverId))?.config ?? defaultRolesSettings(),
            panels: panels.map(publicRolePanel),
            acknowledgment: await rolesAcknowledgment(ctx, serverId, member.userId, member.joinedAt, member.roleIds),
        }
    },
})
export const policy = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<RolesPolicyResult> => {
        const { serverId } = decode(RolesPolicyRequest, request)
        return { settings: (await readRolesSettings(ctx, serverId))?.config ?? defaultRolesSettings() }
    },
})
