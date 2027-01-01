import { VERIFICATION_KICK_HOURS } from "@neonflux/contracts/roles"
import type { DashboardConfigurationFamily, DashboardRoleOperation } from "@neonflux/contracts/dashboard"
import type { MetadataConfigurationOperation } from "@neonflux/contracts/metadata-logs"
import type { FieldConflictDetail, FieldRevisionMeta } from "../dashboard-contracts.js"
import type { MutationCtx, QueryCtx } from "./_generated/server.js"
import { configurationNativeTarget } from "./configurationNative.ts"
import { readScopeFieldRevisions } from "./configurationScopeRevisions.ts"
import { config as moderationConfig, readSettings as readModerationSettings } from "./moderationStore.ts"
import { defaultLevelingSettings } from "./levelingDomain.ts"
import { defaultRolesSettings } from "./rolesDomain.ts"
import { readRolesSettings } from "./rolesStore.ts"
import { publicMetadataSettings, readMetadataSettings } from "./metadataLogsStore.ts"
import { readLinkPreviewSettings } from "./linkPreviews.ts"
import { readReminderSettings } from "./remindersStore.ts"
import { readGiveawaySettings } from "./giveawaysStore.ts"
import { readLfgSettings } from "./lfg.ts"
import { readBoardSettings } from "./boardsStore.ts"
import { publicHelpDesk, readHelpDesk } from "./helpDesk.ts"
import { canonicalJson, object } from "./validation.ts"

type Read = QueryCtx | MutationCtx

const TIER_3_FAMILIES = new Set<DashboardConfigurationFamily>([
    "nickname",
    "voice",
    "sidebar",
    "memberlist",
    "tickets",
    "rolepicker",
    "onboarding",
    "presets",
    "lockdown",
    "antinuke",
    "jail",
    "rights",
])

/**
 * Whether a live OAuth verifiedManager operation is pure-DB and safe to commit directly in Convex without bot mediation.
 * Never returns true for Tier 3 families, channel/role/hierarchy/owner-admin proofs, native side effects or MCP callers
 */
export async function isDirectCommitEligible(
    ctx: Read,
    serverId: string,
    family: DashboardConfigurationFamily,
    operation: unknown,
): Promise<boolean> {
    if (TIER_3_FAMILIES.has(family)) return false
    const target = await configurationNativeTarget(ctx, serverId, family, operation)
    if (
        target.channelIds?.length ||
        target.roleIds?.length ||
        target.channelId ||
        target.ownerId ||
        target.parentId !== undefined ||
        target.requiresOwnerAdmin ||
        target.requiresManageRoles ||
        target.userId !== undefined ||
        target.eventMove !== undefined ||
        target.publishingPost !== undefined
    )
        return false
    const raw = object(operation),
        op = family === "responses" ? object(raw.operation) : raw,
        patch = op.patch === undefined ? {} : object(op.patch),
        type = String(op.type)
    if (op.calendar !== undefined) return false
    switch (family) {
        case "reminders":
            return true
        case "publishing":
            return type !== "edit" && type !== "forget" && type !== "resolve"
        case "responses":
        case "commandrules":
            return true
        case "moderation":
            if (type === "private-role") return false
            if (type === "settings")
                return (
                    patch.staffRoleIds === undefined &&
                    patch.logChannelId === undefined &&
                    typeof patch.reportChannelId !== "string" &&
                    patch.honeypotChannelIds === undefined &&
                    patch.probationExemptRoleIds === undefined &&
                    patch.defcon === undefined
                )
            return true
        case "links":
            return patch.ignoredChannelIds === undefined
        case "leveling":
            if (type !== "settings") return false
            return (
                patch.onlyChannelIds === undefined &&
                patch.excludedChannelIds === undefined &&
                patch.excludedRoleIds === undefined &&
                !(patch.levelUp && typeof object(patch.levelUp).channelId === "string")
            )
        case "lfg":
            return type === "settings" && patch.channelId === undefined && patch.generatorChannelId === undefined
        case "helpdesk":
            return type === "settings" || type === "answer-set" || type === "answer-remove" || type === "forum-remove"
        case "sticky":
            return type === "module" || type === "remove" || type === "clear"
        case "alerts":
            return (
                type === "set" ||
                type === "expect" ||
                type === "expected-set" ||
                (type === "action" && op.enabled === false)
            )
        case "temproles":
            return type === "role" && op.defaultSeconds === null && op.maxSeconds === null
        case "giveaways":
            return type === "settings" && typeof patch.requiredRoleId !== "string"
        case "youtube":
        case "twitch":
        case "feeds":
        case "counters":
            return type === "module" || type === "remove"
        case "boards":
            return type === "module" || type === "remove" || type === "ignore" || type === "settings"
        case "showcase":
        case "profile":
            return type === "settings" || type === "access-set"
        case "greetings":
            return (type === "module" && op.enabled === false) || type === "clear" || type === "mentions"
        case "events":
            return type === "settings" || type === "threads" || type === "mentions" || type === "cancel"
        case "schedules":
        case "milestones":
        case "suggestions":
            return type === "settings"
        case "cleanup":
            return type === "module" || type === "exclude" || type === "exclusions"
        default:
            return false
    }
}

/** Whether a live OAuth verifiedManager logging operation is pure-DB and needs no native route-owner channel proof */
export function isDirectCommitMetadataEligible(operation: MetadataConfigurationOperation): boolean {
    if (operation.type === "routes-batch") {
        // Any route enabling or assigning a channelId must stay bot-routed for fresh native permission proof
        return operation.routes.every((route) => !route.enabled && route.channelId === undefined)
    }
    return (
        operation.type === "module" ||
        operation.type === "webhook-posts" ||
        operation.type === "join-pings" ||
        operation.type === "channels" ||
        operation.type === "clear" ||
        operation.type === "event-clear" ||
        (operation.type === "event-route" && operation.enabled === false)
    )
}

export function validExpectedBase(value: unknown): Record<string, unknown> | undefined {
    if (value === undefined) return undefined
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
    const entries = Object.entries(value as Record<string, unknown>)
    if (!entries.length || entries.length > 64) return undefined
    return value as Record<string, unknown>
}

export type MergeEvaluation<Op = unknown> =
    { mergeable: true; operation: Op } | { mergeable: false; conflicts: FieldConflictDetail[] }

function comparePatchKeys(
    touchedKeys: readonly string[],
    current: Record<string, unknown>,
    expectedBase: Record<string, unknown>,
    scopeFieldMeta?: Record<string, FieldRevisionMeta>,
    expectedFieldRevs?: Record<string, number>,
    expectedRevision?: number,
): FieldConflictDetail[] {
    const conflicts: FieldConflictDetail[] = []
    for (const key of touchedKeys) {
        const meta = scopeFieldMeta?.[key]
        const baseRev = expectedFieldRevs?.[key] ?? expectedRevision
        const abaChanged = meta !== undefined && baseRev !== undefined && meta.rev > baseRev
        if (!Object.hasOwn(expectedBase, key)) {
            conflicts.push({ key, currentValue: current[key], ...(meta ? { meta } : {}) })
            continue
        }
        const cur = current[key] === undefined ? null : current[key]
        const exp = expectedBase[key] === undefined ? null : expectedBase[key]
        if (canonicalJson(cur) !== canonicalJson(exp)) {
            conflicts.push({ key, currentValue: current[key], ...(meta ? { meta } : {}) })
        } else if (abaChanged) {
            conflicts.push({ key, currentValue: current[key], aba: true, meta })
        }
    }
    return conflicts
}

/**
 * Evaluates whether a stale-revision configuration operation can safely 3-way merge onto the latest server state
 * by checking every touched key against expectedBase and expectedFieldRevs (catching ABA toggles and attaching attribution).
 * Structural and destructive operations always require exact revision
 */
export async function evaluateConfigurationMerge(
    ctx: Read,
    serverId: string,
    family: DashboardConfigurationFamily,
    operation: unknown,
    rawExpectedBase: unknown,
    expectedFieldRevs?: Record<string, number>,
    expectedRevision?: number,
): Promise<MergeEvaluation> {
    const expectedBase = validExpectedBase(rawExpectedBase)
    if (!expectedBase) return { mergeable: false, conflicts: [] }
    const raw = object(operation),
        op = family === "responses" ? object(raw.operation) : raw,
        type = String(op.type)
    const compare = async (scopeKey: string, touched: readonly string[], current: Record<string, unknown>) => {
        const fieldMeta = await readScopeFieldRevisions(ctx, serverId, family, scopeKey)
        return comparePatchKeys(touched, current, expectedBase, fieldMeta, expectedFieldRevs, expectedRevision)
    }

    if (family === "moderation" && type === "settings") {
        const patch = object(op.patch)
        const touched = Object.keys(patch)
        if (!touched.length || patch.defcon !== undefined) return { mergeable: false, conflicts: [] }
        const row = await readModerationSettings(ctx, serverId)
        const current = moderationConfig(row) as unknown as Record<string, unknown>
        const conflicts = await compare("settings", touched, current)
        return conflicts.length ? { mergeable: false, conflicts } : { mergeable: true, operation }
    }
    if (family === "moderation" && type === "rule-update" && typeof op.name === "string") {
        const patch = object(op.patch)
        const touched = Object.keys(patch)
        if (!touched.length) return { mergeable: false, conflicts: [] }
        const row = await ctx.db
            .query("automodRules")
            .withIndex("by_server_name", (q) => q.eq("serverId", serverId).eq("name", String(op.name)))
            .unique()
        if (!row) return { mergeable: false, conflicts: [{ key: "name", currentValue: null }] }
        const conflicts = await compare(
            `rule:${op.name.trim().toLowerCase()}`,
            touched,
            row.rule as unknown as Record<string, unknown>,
        )
        return conflicts.length ? { mergeable: false, conflicts } : { mergeable: true, operation }
    }
    if (family === "publishing" && type === "settings") {
        const patch = object(op.patch),
            touched = Object.keys(patch)
        if (!touched.length) return { mergeable: false, conflicts: [] }
        const row = await ctx.db
            .query("publishingSettings")
            .withIndex("by_server", (q) => q.eq("serverId", serverId))
            .unique()
        const current = { enabled: row?.enabled ?? false }
        const conflicts = await compare("settings", touched, current)
        return conflicts.length ? { mergeable: false, conflicts } : { mergeable: true, operation }
    }
    if (family === "reminders" && type === "settings") {
        const patch = object(op.patch),
            touched = Object.keys(patch)
        if (!touched.length) return { mergeable: false, conflicts: [] }
        const current = (await readReminderSettings(ctx, serverId)) as unknown as Record<string, unknown>
        const conflicts = await compare("settings", touched, current)
        return conflicts.length ? { mergeable: false, conflicts } : { mergeable: true, operation }
    }
    if (family === "links" && type === "settings") {
        const touched = Object.keys(object(op.patch))
        if (!touched.length) return { mergeable: false, conflicts: [] }
        const current = (await readLinkPreviewSettings(ctx, serverId)) as unknown as Record<string, unknown>
        const conflicts = await compare("settings", touched, current)
        return conflicts.length ? { mergeable: false, conflicts } : { mergeable: true, operation }
    }
    if (family === "leveling" && type === "settings") {
        const patch = object(op.patch),
            touched = Object.keys(patch)
        if (!touched.length) return { mergeable: false, conflicts: [] }
        const row = await ctx.db
            .query("levelingSettings")
            .withIndex("by_server", (q) => q.eq("serverId", serverId))
            .unique()
        const current = (row?.config ?? defaultLevelingSettings()) as unknown as Record<string, unknown>
        const conflicts = await compare("settings", touched, current)
        if (conflicts.length) return { mergeable: false, conflicts }
        return {
            mergeable: true,
            operation: { ...op, expectedRevision: row?.config.revision ?? 1 },
        }
    }
    if (family === "lfg" && type === "settings") {
        const patch = object(op.patch),
            touched = Object.keys(patch)
        if (!touched.length) return { mergeable: false, conflicts: [] }
        const current = (await readLfgSettings(ctx, serverId)) as unknown as Record<string, unknown>
        const conflicts = await compare("settings", touched, current)
        return conflicts.length ? { mergeable: false, conflicts } : { mergeable: true, operation }
    }
    if (family === "giveaways" && type === "settings") {
        const patch = object(op.patch),
            touched = Object.keys(patch)
        if (!touched.length) return { mergeable: false, conflicts: [] }
        const current = (await readGiveawaySettings(ctx, serverId)) as unknown as Record<string, unknown>
        const conflicts = await compare("settings", touched, current)
        return conflicts.length ? { mergeable: false, conflicts } : { mergeable: true, operation }
    }
    if (family === "responses" && type === "module") {
        const kind = raw.kind === "auto" ? "auto" : "custom"
        const field = kind === "auto" ? "autoEnabled" : "customEnabled"
        const row = await ctx.db
            .query("responseSettings")
            .withIndex("by_server", (q) => q.eq("serverId", serverId))
            .unique()
        const current = { [field]: row ? row[field] : false, enabled: row ? row[field] : false }
        const key = Object.hasOwn(expectedBase, field) ? field : "enabled"
        const conflicts = await compare("settings", [key], current)
        return conflicts.length ? { mergeable: false, conflicts } : { mergeable: true, operation }
    }
    if (family === "boards" && type === "module") {
        const row = await readBoardSettings(ctx, serverId)
        const current = { enabled: row?.enabled ?? false }
        const conflicts = await compare("settings", ["enabled"], current)
        return conflicts.length ? { mergeable: false, conflicts } : { mergeable: true, operation }
    }
    if (family === "helpdesk" && type === "settings") {
        const touched = Object.keys(op).filter((key) => key !== "type")
        if (!touched.length) return { mergeable: false, conflicts: [] }
        const current = publicHelpDesk(await readHelpDesk(ctx, serverId)) as unknown as Record<string, unknown>
        const conflicts = await compare("settings", touched, current)
        return conflicts.length ? { mergeable: false, conflicts } : { mergeable: true, operation }
    }
    if (family === "alerts" && type === "set") {
        const touched = typeof op.alert === "string" ? [op.alert] : Object.keys(op).filter((key) => key !== "type")
        if (!touched.length) return { mergeable: false, conflicts: [] }
        const row = await ctx.db
            .query("alertSettings")
            .withIndex("by_server", (q) => q.eq("serverId", serverId))
            .unique()
        const current: Record<string, unknown> = row
            ? {
                  invites: row.invites,
                  bots: row.bots,
                  webhooks: row.webhooks,
                  privileges: row.privileges,
                  impersonation: row.impersonation,
              }
            : { invites: false, bots: false, webhooks: false, privileges: false, impersonation: false }
        const conflicts = await compare("settings", touched, current)
        return conflicts.length ? { mergeable: false, conflicts } : { mergeable: true, operation }
    }
    if (family === "showcase" && type === "settings") {
        const touched = Object.keys(op).filter((key) => key !== "type")
        if (!touched.length) return { mergeable: false, conflicts: [] }
        const row = await ctx.db
            .query("showcaseSettings")
            .withIndex("by_server", (q) => q.eq("serverId", serverId))
            .unique()
        const current: Record<string, unknown> = row
            ? {
                  enabled: row.enabled,
                  channelId: row.channelId,
                  maxPerMember: row.maxPerMember,
                  intervalMinutes: row.intervalMinutes,
              }
            : { enabled: false, channelId: null, maxPerMember: null, intervalMinutes: null }
        const conflicts = await compare("settings", touched, current)
        return conflicts.length ? { mergeable: false, conflicts } : { mergeable: true, operation }
    }
    if (family === "profile" && type === "settings") {
        const touched = Object.keys(op).filter((key) => key !== "type")
        if (!touched.length) return { mergeable: false, conflicts: [] }
        const row = await ctx.db
            .query("profileSettings")
            .withIndex("by_server", (q) => q.eq("serverId", serverId))
            .unique()
        const current: Record<string, unknown> = row
            ? { enabled: row.enabled, cooldownSeconds: row.cooldownSeconds }
            : { enabled: false, cooldownSeconds: null }
        const conflicts = await compare("settings", touched, current)
        return conflicts.length ? { mergeable: false, conflicts } : { mergeable: true, operation }
    }
    return { mergeable: false, conflicts: [] }
}

/** Evaluates whether a stale-revision role operation can safely 3-way merge onto the latest server role settings */
export async function evaluateRolesMerge(
    ctx: Read,
    serverId: string,
    operation: DashboardRoleOperation,
    rawExpectedBase: unknown,
    expectedFieldRevs?: Record<string, number>,
    expectedRevision?: number,
): Promise<MergeEvaluation<DashboardRoleOperation>> {
    const expectedBase = validExpectedBase(rawExpectedBase)
    if (!expectedBase) return { mergeable: false, conflicts: [] }
    if (operation.type === "settings") {
        const touched = Object.keys(operation.patch)
        if (!touched.length) return { mergeable: false, conflicts: [] }
        const current = ((await readRolesSettings(ctx, serverId))?.config ??
            defaultRolesSettings()) as unknown as Record<string, unknown>
        const normalized: Record<string, unknown> = {
            ...current,
            reservations: current.reservations ?? [],
            turnstileEnabled: current.turnstileEnabled ?? false,
            verificationKickEnabled: current.verificationKickEnabled ?? false,
            verificationKickHours: current.verificationKickHours ?? VERIFICATION_KICK_HOURS,
        }
        const [reactionMeta, autoroleMeta, verificationMeta] = await Promise.all([
            readScopeFieldRevisions(ctx, serverId, "roles", "settings:reaction"),
            readScopeFieldRevisions(ctx, serverId, "roles", "settings:autorole"),
            readScopeFieldRevisions(ctx, serverId, "roles", "settings:verification"),
        ])
        const mergedMeta = { ...reactionMeta, ...autoroleMeta, ...verificationMeta }
        const conflicts = comparePatchKeys(
            touched,
            normalized,
            expectedBase,
            Object.keys(mergedMeta).length ? mergedMeta : undefined,
            expectedFieldRevs,
            expectedRevision,
        )
        return conflicts.length ? { mergeable: false, conflicts } : { mergeable: true, operation }
    }
    if (operation.type === "panel-update") {
        const panel = await ctx.db
            .query("rolePanels")
            .withIndex("by_server_name", (q) => q.eq("serverId", serverId).eq("name", operation.name))
            .unique()
        if (!panel || panel.withdrawing || panel.revision !== operation.expectedRevision)
            return { mergeable: false, conflicts: [{ key: "panel", currentValue: panel?.revision ?? null }] }
        const touched = Object.keys(operation.patch)
        if (!touched.length) return { mergeable: false, conflicts: [] }
        const current: Record<string, unknown> = {
            enabled: panel.enabled,
            exclusive: panel.exclusive,
            mappings: panel.mappings,
        }
        const fieldMeta = await readScopeFieldRevisions(
            ctx,
            serverId,
            "roles",
            `panel:${operation.name.trim().toLowerCase()}`,
        )
        const conflicts = comparePatchKeys(
            touched,
            current,
            expectedBase,
            fieldMeta,
            expectedFieldRevs,
            expectedRevision,
        )
        return conflicts.length ? { mergeable: false, conflicts } : { mergeable: true, operation }
    }
    return { mergeable: false, conflicts: [] }
}

/** Evaluates whether a stale-revision logging operation can safely 3-way merge onto the latest server logging settings */
export async function evaluateMetadataMerge(
    ctx: Read,
    serverId: string,
    operation: MetadataConfigurationOperation,
    rawExpectedBase: unknown,
    expectedFieldRevs?: Record<string, number>,
    expectedRevision?: number,
): Promise<MergeEvaluation<MetadataConfigurationOperation>> {
    const expectedBase = validExpectedBase(rawExpectedBase)
    if (!expectedBase) return { mergeable: false, conflicts: [] }
    const settings = publicMetadataSettings(await readMetadataSettings(ctx, serverId))
    if (operation.type === "module") {
        const fieldMeta = await readScopeFieldRevisions(ctx, serverId, "metadata", "settings")
        const conflicts = comparePatchKeys(
            ["enabled"],
            { enabled: settings.enabled },
            expectedBase,
            fieldMeta,
            expectedFieldRevs,
            expectedRevision,
        )
        return conflicts.length
            ? { mergeable: false, conflicts }
            : { mergeable: true, operation: { ...operation, expectedRevision: settings.revision } }
    }
    if (operation.type === "join-pings") {
        const fieldMeta = await readScopeFieldRevisions(ctx, serverId, "metadata", "settings")
        const conflicts = comparePatchKeys(
            ["joinPings"],
            { joinPings: settings.joinPings },
            expectedBase,
            fieldMeta,
            expectedFieldRevs,
            expectedRevision,
        )
        return conflicts.length
            ? { mergeable: false, conflicts }
            : { mergeable: true, operation: { ...operation, expectedRevision: settings.revision } }
    }
    if (operation.type === "webhook-posts") {
        const fieldMeta = await readScopeFieldRevisions(ctx, serverId, "metadata", "settings")
        const conflicts = comparePatchKeys(
            ["webhookPosts"],
            { webhookPosts: settings.webhookPosts },
            expectedBase,
            fieldMeta,
            expectedFieldRevs,
            expectedRevision,
        )
        return conflicts.length
            ? { mergeable: false, conflicts }
            : { mergeable: true, operation: { ...operation, expectedRevision: settings.revision } }
    }
    if (operation.type === "channels") {
        const current = {
            allChannels: settings.allChannels,
            messageChannelIds: settings.messageChannelIds,
            excludedChannelIds: settings.excludedChannelIds,
        }
        const fieldMeta = await readScopeFieldRevisions(ctx, serverId, "metadata", "settings")
        const conflicts = comparePatchKeys(
            ["allChannels", "messageChannelIds", "excludedChannelIds"],
            current,
            expectedBase,
            fieldMeta,
            expectedFieldRevs,
            expectedRevision,
        )
        return conflicts.length
            ? { mergeable: false, conflicts }
            : { mergeable: true, operation: { ...operation, expectedRevision: settings.revision } }
    }
    if (operation.type === "route" || operation.type === "clear") {
        const route = settings.routes.find((row) => row.category === operation.category)
        if (!route) return { mergeable: false, conflicts: [] }
        const current = {
            enabled: route.enabled,
            channelId: route.channelId ?? null,
            ownerId: route.ownerId ?? null,
        }
        const fieldMeta = await readScopeFieldRevisions(ctx, serverId, "metadata", `route:${operation.category}`)
        const conflicts = comparePatchKeys(
            ["enabled", "channelId", "ownerId"],
            current,
            expectedBase,
            fieldMeta,
            expectedFieldRevs,
            expectedRevision,
        )
        return conflicts.length
            ? { mergeable: false, conflicts }
            : { mergeable: true, operation: { ...operation, expectedRevision: route.revision } }
    }
    if (operation.type === "event-route" || operation.type === "event-clear") {
        const override = settings.eventRoutes.find((row) => row.eventType === operation.eventType)
        const current = {
            mode: !override ? "inherit" : override.enabled ? "channel" : "disabled",
            channelId: override?.channelId ?? null,
            ownerId: override?.ownerId ?? null,
        }
        const fieldMeta = await readScopeFieldRevisions(ctx, serverId, "metadata", `event-route:${operation.eventType}`)
        const conflicts = comparePatchKeys(
            ["mode", "channelId", "ownerId"],
            current,
            expectedBase,
            fieldMeta,
            expectedFieldRevs,
            expectedRevision,
        )
        return conflicts.length
            ? { mergeable: false, conflicts }
            : { mergeable: true, operation: { ...operation, expectedRevision: settings.configRevision } }
    }
    if (operation.type === "routes-batch") {
        const conflicts: FieldConflictDetail[] = []
        if (operation.enabled !== undefined) {
            const fieldMeta = await readScopeFieldRevisions(ctx, serverId, "metadata", "settings")
            conflicts.push(
                ...comparePatchKeys(
                    ["enabled"],
                    { enabled: settings.enabled },
                    expectedBase,
                    fieldMeta,
                    expectedFieldRevs,
                    expectedRevision,
                ),
            )
        }
        for (const item of operation.routes) {
            const route = settings.routes.find((row) => row.category === item.category)
            const key = `route:${item.category}`
            const current = {
                [key]: {
                    enabled: route?.enabled ?? false,
                    channelId: route?.channelId ?? null,
                },
            }
            const fieldMeta = await readScopeFieldRevisions(ctx, serverId, "metadata", key)
            const routeMeta = Object.values(fieldMeta ?? {}).reduce<FieldRevisionMeta | undefined>(
                (latest, entry) => (!latest || entry.rev > latest.rev ? entry : latest),
                undefined,
            )
            conflicts.push(
                ...comparePatchKeys(
                    [key],
                    current,
                    expectedBase,
                    routeMeta ? { [key]: routeMeta } : undefined,
                    expectedFieldRevs,
                    expectedRevision,
                ),
            )
        }
        return conflicts.length
            ? { mergeable: false, conflicts }
            : { mergeable: true, operation: { ...operation, expectedRevision: settings.configRevision } }
    }
    return { mergeable: false, conflicts: [] }
}
