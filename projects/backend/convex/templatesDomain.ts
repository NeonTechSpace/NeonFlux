import { ChannelType } from "@neontechspace/fluxerly/core"
import { ConvexError } from "convex/values"
import type { BackupConfigFamily, BackupConfigObject } from "@neonflux/contracts/backup"
import type { RolesRoleSnapshot } from "@neonflux/contracts/shared"
import {
    SettingsTemplateFile,
    TEMPLATE_MAX_BYTES,
    TemplateMapping,
    extractTemplateReferences,
    orderTemplateItems,
    rewriteTemplateConfig,
    type TemplateChannelUsageKind,
    type TemplatePreviewFieldChange,
    type TemplatePreviewItem,
    type TemplatePreviewResult,
} from "@neonflux/contracts/templates"
import type { MutationCtx, QueryCtx } from "./_generated/server.js"
import {
    backupConfig,
    backupDiff,
    backupHash,
    backupNormalized,
    backupTarget,
    canonicalBackupJson,
} from "./backupDomain.ts"
import { backupImports, backupTakesPlace } from "./backupImports.ts"
import { backupConfigRows, backupFamilyRows, backupPagedFamily } from "./backupProjections.ts"
import { rolePolicy } from "./roleClaims.ts"
import { safeRole } from "./rolesDomain.ts"
import { decode, fail, requireServer } from "./validation.ts"
import type { ValueChange } from "./valueDiff.ts"

type ReadCtx = QueryCtx | MutationCtx

export interface TemplateGuildChannel {
    id: string
    name: string
    type: number
    parentId?: string | undefined
}

export interface TemplateGuildRole {
    id: string
    name: string
    position: number
    permissions: string
    managed: boolean
}

export interface EvaluateTemplatePlanInput {
    serverId: string
    ownerId: string
    isOwner: boolean
    template: unknown
    mapping: unknown
    guildChannels: readonly TemplateGuildChannel[]
    guildRoles: readonly TemplateGuildRole[]
    now?: number
}

export interface TemplatePlannedWrite {
    item: BackupConfigObject
    disposition: "create" | "update"
    changes: ValueChange[]
}

export interface EvaluatedTemplatePlan {
    preview: TemplatePreviewResult
    writes: TemplatePlannedWrite[]
}

const TEMPLATE_RELOAD_FAMILY: Partial<Record<BackupConfigFamily, string>> = {
    general: "general",
    analytics: "analytics",
    moderation: "moderation",
    automod: "moderation",
    responses: "responses",
    response: "responses",
    commandRule: "commandrules",
    leveling: "leveling",
    helpdesk: "helpdesk",
    helpdeskAnswer: "helpdesk",
    sticky: "sticky",
    alerts: "alerts",
    metadata: "metadata",
    counters: "counters",
    counter: "counters",
    boards: "boards",
    board: "boards",
    events: "events",
    event: "events",
    suggestions: "suggestions",
    onboarding: "onboarding",
    lockdown: "lockdown",
    antinuke: "antinuke",
}

/** Maps a backup configuration family to the bot runtime reload family name, when the bot caches it */
export function templateReloadFamily(family: BackupConfigFamily): string | undefined {
    return TEMPLATE_RELOAD_FAMILY[family]
}

/** Converts live Fluxer guild roles into role snapshots for owner-verified template role checks */
export function templateRoleSnapshots(serverId: string, guildRoles: readonly TemplateGuildRole[]): RolesRoleSnapshot[] {
    return guildRoles.map((role) => ({
        roleId: role.id,
        permissions: role.permissions,
        botCanManage: !role.managed && role.id !== serverId,
        actorCanManage: !role.managed && role.id !== serverId,
    }))
}

/** Checks whether a target Fluxer channel numeric type is compatible with the required channel usage kind */
export function channelKindCompatible(
    kind: TemplateChannelUsageKind,
    channelType: number,
    family: BackupConfigFamily,
): boolean {
    switch (kind) {
        case "category":
            return channelType === ChannelType.Category
        case "voice":
            return channelType === ChannelType.Voice
        case "forum":
            return channelType === ChannelType.Forum || channelType === ChannelType.Media
        case "text":
            return channelType === ChannelType.Text || channelType === ChannelType.Announcement
        case "any":
            return family === "counter" ? true : channelType !== ChannelType.Category
    }
}

function channelKindLabel(kind: TemplateChannelUsageKind): string {
    switch (kind) {
        case "category":
            return "category"
        case "voice":
            return "voice"
        case "forum":
            return "forum"
        case "text":
            return "text"
        case "any":
            return "non-category"
    }
}

function errorMessage(error: unknown, fallback: string): string {
    if (
        error instanceof ConvexError &&
        typeof error.data === "object" &&
        error.data !== null &&
        "error" in error.data &&
        typeof error.data.error === "string"
    )
        return error.data.error
    return fallback
}

const ALERT_ACTION_LABELS = {
    kickBots: "kick unknown bots",
    deleteWebhooks: "delete new webhooks",
    removePermissions: "strip dangerous permissions",
} as const

function crossServerWarnings(item: BackupConfigObject, current: BackupConfigObject | null): string[] {
    const warnings: string[] = []
    if (item.family === "moderation") {
        const previous = current?.family === "moderation" ? current.value.staffRoleIds : null
        const hasStaff = Object.values(item.value.staffRoleIds).some((ids) => ids.length > 0)
        if (hasStaff && canonicalBackupJson(previous) !== canonicalBackupJson(item.value.staffRoleIds))
            warnings.push("Updates moderation staff roles on the target server")
    } else if (item.family === "antinuke") {
        const wasEnforce = current?.family === "antinuke" && current.value.mode === "enforce"
        if (item.value.mode === "enforce" && !wasEnforce)
            warnings.push("Enables anti-nuke enforce mode, which can automatically act on staff")
    } else if (item.family === "alerts") {
        const previous = current?.family === "alerts" ? current.value : null
        const enabledActions = (["kickBots", "deleteWebhooks", "removePermissions"] as const).filter(
            (action) => item.value[action] && !previous?.[action],
        )
        if (enabledActions.length > 0) {
            const [first, ...rest] = enabledActions.map((action) => ALERT_ACTION_LABELS[action])
            const labels = [first![0]!.toUpperCase() + first!.slice(1), ...rest].join(", ")
            warnings.push(`Enables automated security alert actions: ${labels}`)
        }
    }
    return warnings
}

async function validateTargetReferences(
    ctx: ReadCtx,
    serverId: string,
    item: BackupConfigObject,
    roleById: ReadonlyMap<string, TemplateGuildRole>,
    channelById: ReadonlyMap<string, TemplateGuildChannel>,
    roleSnapshots: RolesRoleSnapshot[],
    effectiveStaffRoleIds: ReadonlySet<string>,
    plannedSafeRoleIds: ReadonlySet<string>,
): Promise<string | null> {
    const refs = extractTemplateReferences(item)
    const staffList = [...effectiveStaffRoleIds]

    for (const ref of refs.roles) {
        const targetRole = roleById.get(ref.id)
        if (!targetRole) return `Target role ${ref.id} does not exist on the target server`
        if (ref.staff && ref.id === serverId) return "@everyone cannot be a staff role"
        if (ref.listed && ref.id === serverId)
            return "The everyone role cannot be named here. An empty allow list already means everyone"
        if (ref.safeRole) {
            if (ref.id === serverId) return "Members cannot get @everyone from a self-service role setting"
            if (targetRole.managed) return `Role ${targetRole.name} is managed by an integration and cannot be assigned`
            try {
                safeRole(serverId, ref.id, roleSnapshots, staffList, true)
            } catch {
                return `Members cannot get role ${targetRole.name} (${ref.id}) because it is a staff role or grants elevated permissions`
            }
        }
        if (ref.staff) {
            if (plannedSafeRoleIds.has(ref.id))
                return `Role ${targetRole.name} (${ref.id}) is assigned by an earlier self-service role setting in this template`
            const heldReference = await ctx.db
                .query("roleReferences")
                .withIndex("by_server_role", (q) => q.eq("serverId", serverId).eq("roleId", ref.id))
                .first()
            const heldOwnership = heldReference
                ? null
                : await ctx.db
                      .query("roleOwnership")
                      .withIndex("by_server_role", (q) =>
                          q.eq("serverId", serverId).eq("roleId", ref.id).eq("protected", true),
                      )
                      .first()
            if (heldReference || heldOwnership)
                return `Another NeonFlux feature manages role ${targetRole.name} (${ref.id})`
        }
    }

    for (const ref of refs.channels) {
        const targetChannel = channelById.get(ref.id)
        if (!targetChannel) return `Target channel ${ref.id} does not exist on the target server`
        if (!channelKindCompatible(ref.kind, targetChannel.type, item.family))
            return `Target channel #${targetChannel.name} (${ref.id}) is not a compatible ${channelKindLabel(ref.kind)} channel`
    }

    return null
}

/**
 * Evaluates a portable settings template against a target server's live Fluxer catalog and current Convex settings,
 * producing an immutable preview result, deterministic previewToken and ordered write plan
 */
export async function evaluateTemplatePlan(
    ctx: ReadCtx,
    input: EvaluateTemplatePlanInput,
): Promise<EvaluatedTemplatePlan> {
    const { serverId, ownerId, isOwner, guildChannels, guildRoles } = input
    const now = input.now ?? Date.now()
    requireServer(serverId)

    let serializedTemplate: string
    try {
        serializedTemplate = JSON.stringify(input.template)
    } catch {
        fail(400, "Invalid settings template")
    }
    if (typeof serializedTemplate !== "string") fail(400, "Invalid settings template")
    if (new TextEncoder().encode(serializedTemplate).length > TEMPLATE_MAX_BYTES)
        fail(413, "Settings template exceeds maximum size limit")

    const template = decode(SettingsTemplateFile, input.template, "Invalid settings template")
    const mapping = decode(TemplateMapping, input.mapping, "Invalid template mapping")
    const orderedItems = orderTemplateItems(template.items)

    const channelById = new Map(guildChannels.map((channel) => [channel.id, channel]))
    const roleById = new Map(guildRoles.map((role) => [role.id, role]))
    const roleSnapshots = templateRoleSnapshots(serverId, guildRoles)
    const selectedFamilies = mapping.families ? new Set(mapping.families) : null

    const policy = await rolePolicy(ctx, serverId)
    const effectiveStaffRoleIds = new Set(policy.staffRoleIds)
    const plannedSafeRoleIds = new Set<string>()
    const seenTargetKeys = new Set<string>()
    const rowsOf = new Map<BackupConfigFamily, Awaited<ReturnType<typeof backupConfigRows>>>()

    const planned: BackupConfigObject[] = []
    const plannedCreates: BackupConfigObject[] = []
    const writes: TemplatePlannedWrite[] = []
    const previewItems: TemplatePreviewItem[] = []
    const warningSet = new Set<string>()
    const currentHashes: Array<{ family: BackupConfigFamily; sourceId: string; targetId: string; hash: string }> = []
    const summary = { create: 0, update: 0, unchanged: 0, blocked: 0, skipped: 0 }

    for (const item of orderedItems) {
        if (selectedFamilies && !selectedFamilies.has(item.family)) {
            summary.skipped++
            previewItems.push({
                family: item.family,
                sourceId: item.sourceId,
                targetId: item.sourceId,
                disposition: "skipped",
                reason: "Skipped because this section was not selected",
            })
            continue
        }

        const rewrite = rewriteTemplateConfig(item, mapping, ownerId)
        if (rewrite.missingRoles.length > 0 || rewrite.missingChannels.length > 0) {
            const parts: string[] = []
            if (rewrite.missingRoles.length > 0) parts.push(`unmapped roles: ${rewrite.missingRoles.join(", ")}`)
            if (rewrite.missingChannels.length > 0)
                parts.push(`unmapped channels: ${rewrite.missingChannels.join(", ")}`)
            summary.blocked++
            previewItems.push({
                family: item.family,
                sourceId: item.sourceId,
                targetId: item.sourceId,
                disposition: "blocked",
                reason: `Missing target mapping for ${parts.join(" and ")}`,
            })
            continue
        }
        if (rewrite.conflicts.length > 0 || !rewrite.item) {
            summary.blocked++
            previewItems.push({
                family: item.family,
                sourceId: item.sourceId,
                targetId: item.sourceId,
                disposition: "blocked",
                reason:
                    rewrite.conflicts.length > 0
                        ? rewrite.conflicts.join(". ")
                        : "This setting could not be adapted for the target server",
            })
            continue
        }

        let rewritten: BackupConfigObject
        try {
            rewritten = backupConfig(rewrite.item)
        } catch (error) {
            summary.blocked++
            previewItems.push({
                family: item.family,
                sourceId: item.sourceId,
                targetId: rewrite.item.sourceId,
                disposition: "blocked",
                reason: errorMessage(error, "This setting is not valid on the target server"),
            })
            continue
        }

        const targetKey = `${rewritten.family}:${rewritten.sourceId}`
        if (seenTargetKeys.has(targetKey)) {
            summary.blocked++
            previewItems.push({
                family: item.family,
                sourceId: item.sourceId,
                targetId: rewritten.sourceId,
                disposition: "blocked",
                reason: "Another item in this template already targets the same setting",
            })
            continue
        }
        seenTargetKeys.add(targetKey)

        if (!backupPagedFamily(rewritten.family) && !rowsOf.has(rewritten.family))
            rowsOf.set(rewritten.family, await backupConfigRows(ctx, serverId, rewritten.family))
        const rows = backupPagedFamily(rewritten.family)
            ? await backupFamilyRows(ctx, serverId, rewritten)
            : rowsOf.get(rewritten.family)!
        const current = await backupImports.backupCurrentConfig(ctx, serverId, rewritten, rows)
        currentHashes.push({
            family: rewritten.family,
            sourceId: item.sourceId,
            targetId: rewritten.sourceId,
            hash: current.hash,
        })

        const refRefusal = await validateTargetReferences(
            ctx,
            serverId,
            rewritten,
            roleById,
            channelById,
            roleSnapshots,
            effectiveStaffRoleIds,
            plannedSafeRoleIds,
        )
        if (refRefusal) {
            summary.blocked++
            previewItems.push({
                family: item.family,
                sourceId: item.sourceId,
                targetId: rewritten.sourceId,
                disposition: "blocked",
                reason: refRefusal,
            })
            continue
        }

        const effectiveTarget = backupTarget(rewritten, current.value, now)
        const currentNormalized = current.value ? backupNormalized(current.value) : null
        const targetNormalized = backupNormalized(effectiveTarget)
        const changes: TemplatePreviewFieldChange[] = backupDiff(
            currentNormalized ? currentNormalized.value : undefined,
            targetNormalized.value,
        )

        const isUnchanged =
            currentNormalized !== null &&
            (canonicalBackupJson(currentNormalized) === canonicalBackupJson(targetNormalized) || changes.length === 0)
        if (isUnchanged) {
            summary.unchanged++
            previewItems.push({
                family: item.family,
                sourceId: item.sourceId,
                targetId: effectiveTarget.sourceId,
                disposition: "unchanged",
            })
            continue
        }

        const plannedRolePicker = planned.find((entry) => entry.family === "rolepicker")
        const replacedMenuRefusal =
            effectiveTarget.family === "onboarding" && plannedRolePicker
                ? (effectiveTarget.value.steps
                      .filter((step) => step.type === "menu")
                      .map((step) =>
                          plannedRolePicker.value.menus.some((menu) => menu.name === step.name)
                              ? null
                              : `The checklist needs the role picker menu ${step.name}, which the template removes`,
                      )
                      .find((entry) => entry !== null) ?? null)
                : null

        const refusal =
            backupImports.backupFamilyRefusal(effectiveTarget, current.value, current.row) ??
            replacedMenuRefusal ??
            (await backupImports.backupDependencyRefusal(ctx, serverId, effectiveTarget, planned)) ??
            (backupTakesPlace(effectiveTarget, current.row)
                ? await backupImports.backupConfigurationCapacity(ctx, serverId, effectiveTarget, plannedCreates, rows)
                : null) ??
            backupImports.backupAutomodPatterns(effectiveTarget, planned, rows) ??
            backupImports.backupCleanupExclusions(effectiveTarget, planned, rows)

        if (refusal) {
            summary.blocked++
            previewItems.push({
                family: item.family,
                sourceId: item.sourceId,
                targetId: effectiveTarget.sourceId,
                disposition: "blocked",
                reason: refusal,
            })
            continue
        }

        const disposition: "create" | "update" = current.value === null ? "create" : "update"
        summary[disposition]++
        planned.push(effectiveTarget)
        if (backupTakesPlace(effectiveTarget, current.row)) plannedCreates.push(effectiveTarget)

        if (effectiveTarget.family === "moderation") {
            for (const ids of Object.values(effectiveTarget.value.staffRoleIds))
                for (const id of ids) effectiveStaffRoleIds.add(id)
        } else if (effectiveTarget.family === "ticketCategory") {
            for (const id of effectiveTarget.value.supportRoleIds) effectiveStaffRoleIds.add(id)
        }
        for (const roleRef of extractTemplateReferences(effectiveTarget).roles) {
            if (roleRef.safeRole) plannedSafeRoleIds.add(roleRef.id)
        }

        const retained =
            effectiveTarget.family === "cleanup" ? await backupImports.backupRetainedPolicies(ctx, serverId) : []
        const itemWarnings = [
            backupImports.backupWarning(effectiveTarget, current.value, retained, rewritten, current.row),
            ...crossServerWarnings(effectiveTarget, current.value),
        ].filter((entry): entry is string => Boolean(entry))
        const uniqueItemWarnings = [...new Set(itemWarnings)]
        for (const text of uniqueItemWarnings) warningSet.add(text)
        const warning = uniqueItemWarnings.length > 0 ? uniqueItemWarnings.join(". ") : undefined

        writes.push({
            item: effectiveTarget,
            disposition,
            changes,
        })
        previewItems.push({
            family: item.family,
            sourceId: item.sourceId,
            targetId: effectiveTarget.sourceId,
            disposition,
            ...(warning !== undefined ? { warning } : {}),
            changes,
        })
    }

    const liveRolePermissions = [...guildRoles]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((role) => [role.id, role.permissions, role.managed])
    const liveChannelTypes = [...guildChannels]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((channel) => [channel.id, channel.type])
    const previewToken = await backupHash({
        serverId,
        templateItems: orderedItems,
        mapping,
        currentHashes,
        policyStaffRoleIds: [...policy.staffRoleIds].sort(),
        liveRolePermissions,
        liveChannelTypes,
        dispositions: previewItems.map((entry) => ({
            family: entry.family,
            sourceId: entry.sourceId,
            targetId: entry.targetId,
            disposition: entry.disposition,
            reason: entry.reason ?? null,
        })),
        desiredTargets: writes.map((write) => write.item),
    })

    return {
        preview: {
            previewToken,
            sourceServerId: template.sourceServerId,
            targetServerId: serverId,
            canApply: isOwner,
            summary,
            warnings: [...warningSet],
            items: previewItems,
        },
        writes,
    }
}
