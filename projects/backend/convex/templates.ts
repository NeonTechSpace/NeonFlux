import { v } from "convex/values"
import type { BackupConfigObject } from "@neonflux/contracts/backup"
import {
    SETTINGS_TEMPLATE_FORMAT,
    SETTINGS_TEMPLATE_VERSION,
    SettingsTemplateFile,
    TEMPLATE_MAX_ITEMS,
    extractAllTemplateReferences,
    orderTemplateItems,
    sanitizeTemplateConfig,
    type TemplateApplyResult,
    type TemplateChannelRef,
    type TemplateChannelUsageKind,
    type TemplatePreviewResult,
    type TemplateRoleRef,
} from "@neonflux/contracts/templates"
import { action, internalMutation, internalQuery, type ActionCtx } from "./_generated/server.js"
import { internal } from "./_generated/api.js"
import { recordAudit } from "./auditLog.ts"
import { backupSnapshotPage } from "./backupProjections.ts"
import { backupWriteConfig } from "./backupWrites.ts"
import { markRuntimeReload } from "./configurationReload.ts"
import { verifiedManager } from "./dashboard.ts"
import {
    providerGuildTemplateSnapshot,
    type ProviderGuildTemplateSnapshot,
    type ProviderIdentity,
} from "./dashboardProvider.ts"
import { CATALOG_FRESH_MS, CATALOG_TEMPLATE_MAX_AGE_MS } from "./dashboardCatalog.ts"
import { evaluateTemplatePlan, templateReloadFamily, templateRoleSnapshots } from "./templatesDomain.ts"
import { decode, fail, requireServer } from "./validation.ts"

const guildChannelValidator = v.object({
    id: v.string(),
    name: v.string(),
    type: v.number(),
    parentId: v.optional(v.string()),
})

const guildRoleValidator = v.object({
    id: v.string(),
    name: v.string(),
    position: v.number(),
    permissions: v.string(),
    managed: v.boolean(),
})

function fallbackChannelType(kind: TemplateChannelUsageKind): number {
    switch (kind) {
        case "category":
            return 4
        case "voice":
            return 2
        case "forum":
            return 15
        case "text":
        case "any":
            return 0
    }
}

/** Reads every authored configuration item for a server across all 46 families, capped at TEMPLATE_MAX_ITEMS */
export const collectConfig = internalQuery({
    args: { serverId: v.string() },
    handler: async (ctx, { serverId }): Promise<{ items: BackupConfigObject[]; truncated: boolean }> => {
        requireServer(serverId)
        const items: BackupConfigObject[] = []
        let cursor: string | undefined
        let truncated = false
        for (let pageNo = 0; pageNo < 200; pageNo++) {
            const page = await backupSnapshotPage(ctx, serverId, ["config"], cursor)
            for (const item of page.config) {
                if (items.length >= TEMPLATE_MAX_ITEMS) {
                    truncated = true
                    break
                }
                items.push(item)
            }
            if (truncated || page.cursor === null) break
            cursor = page.cursor
        }
        return { items, truncated }
    },
})

/** Records a governance audit entry when a manager exports a portable settings template */
export const recordExportAudit = internalMutation({
    args: {
        serverId: v.string(),
        userId: v.string(),
        userName: v.string(),
        itemCount: v.number(),
    },
    handler: async (ctx, args) => {
        requireServer(args.serverId)
        await recordAudit(
            ctx,
            args.serverId,
            { userId: args.userId, name: args.userName, source: "dashboard" },
            {
                kind: "server-exported",
                feature: "export",
                setting: "settings template export",
                summary: `Exported settings template (${args.itemCount} items)`,
            },
            { mirror: false },
        )
    },
})

/** Runs read-only template evaluation against current server settings and live Fluxer catalog */
export const previewInternal = internalQuery({
    args: {
        serverId: v.string(),
        ownerId: v.string(),
        isOwner: v.boolean(),
        template: v.any(),
        mapping: v.any(),
        guildChannels: v.array(guildChannelValidator),
        guildRoles: v.array(guildRoleValidator),
    },
    handler: async (ctx, args): Promise<TemplatePreviewResult> => {
        const plan = await evaluateTemplatePlan(ctx, args)
        return plan.preview
    },
})

/** Atomically re-validates previewToken, applies planned template writes, triggers runtime reloads and records audit logs */
export const applyInternal = internalMutation({
    args: {
        serverId: v.string(),
        ownerId: v.string(),
        ownerName: v.string(),
        template: v.any(),
        mapping: v.any(),
        previewToken: v.string(),
        guildChannels: v.array(guildChannelValidator),
        guildRoles: v.array(guildRoleValidator),
    },
    handler: async (ctx, args): Promise<TemplateApplyResult> => {
        const now = Date.now()
        const plan = await evaluateTemplatePlan(ctx, {
            serverId: args.serverId,
            ownerId: args.ownerId,
            isOwner: true,
            template: args.template,
            mapping: args.mapping,
            guildChannels: args.guildChannels,
            guildRoles: args.guildRoles,
            now,
        })
        if (plan.preview.previewToken !== args.previewToken)
            fail(409, "Server settings or roles changed since preview. Run preview again before applying")

        const roleSnapshots = templateRoleSnapshots(args.serverId, args.guildRoles)
        const reloadedSet = new Set<string>()
        let created = 0
        let updated = 0

        for (const [index, write] of plan.writes.entries()) {
            await backupWriteConfig(
                {
                    ctx,
                    serverId: args.serverId,
                    ownerId: args.ownerId,
                    key: `template:${now}:${index}`,
                    changes: write.changes,
                    roles: roleSnapshots,
                    now,
                    origin: "template",
                },
                write.item,
            )
            if (write.disposition === "create") created++
            else updated++
            const reloadFamily = templateReloadFamily(write.item.family)
            if (reloadFamily) reloadedSet.add(reloadFamily)
        }

        const reloadedFamilies: string[] = []
        for (const family of reloadedSet) {
            if (await markRuntimeReload(ctx, args.serverId, family)) reloadedFamilies.push(family)
        }

        const applied = created + updated
        if (applied > 0) {
            await recordAudit(
                ctx,
                args.serverId,
                { userId: args.ownerId, name: args.ownerName, source: "backup" },
                {
                    kind: "setting",
                    feature: "export",
                    setting: "settings template apply",
                    summary: `Applied settings template (${created} created, ${updated} updated, ${plan.preview.summary.unchanged} unchanged, ${plan.preview.summary.skipped} skipped, ${plan.preview.summary.blocked} blocked)`,
                },
                { mirror: true },
            )
        }

        const items: TemplateApplyResult["items"] = plan.preview.items.map((entry) => ({
            family: entry.family,
            sourceId: entry.sourceId,
            targetId: entry.targetId,
            status:
                entry.disposition === "create"
                    ? "created"
                    : entry.disposition === "update"
                      ? "updated"
                      : entry.disposition,
            ...(entry.reason !== undefined ? { reason: entry.reason } : {}),
        }))

        return {
            applied,
            created,
            updated,
            unchanged: plan.preview.summary.unchanged,
            skipped: plan.preview.summary.skipped,
            blocked: plan.preview.summary.blocked,
            reloadedFamilies,
            items,
        }
    },
})

async function resolveTemplateSnapshot(
    ctx: ActionCtx,
    serverId: string,
    identity: ProviderIdentity,
    accessToken: string,
    maxAgeMs: number,
): Promise<{ snapshot: ProviderGuildTemplateSnapshot; fromBot: boolean }> {
    const botSnapshot: ProviderGuildTemplateSnapshot | null = await ctx.runQuery(
        internal.dashboardCatalog.readSnapshot,
        {
            serverId,
            userId: identity.user.id,
            maxAgeMs,
        },
    )
    if (botSnapshot) return { snapshot: botSnapshot, fromBot: true }
    return { snapshot: await providerGuildTemplateSnapshot(identity.api, accessToken, serverId), fromBot: false }
}

/** Exports a server's sanitized, portable settings template containing only referenced role and channel metadata */
export const exportTemplate = action({
    args: { sessionToken: v.string(), serverId: v.string() },
    handler: async (ctx, { sessionToken, serverId }): Promise<SettingsTemplateFile> => {
        requireServer(serverId)
        const { stored, identity } = await verifiedManager(ctx, sessionToken, serverId)
        const { servers }: { servers: Array<{ id: string; name: string; icon: string | null }> } =
            await ctx.runMutation(internal.dashboard.renew, {
                sessionToken,
                user: identity.user,
                servers: identity.servers,
            })
        if (!servers.some((server) => server.id === serverId))
            fail(403, "NeonFlux is no longer installed on this server")

        const { snapshot } = await resolveTemplateSnapshot(
            ctx,
            serverId,
            identity,
            stored.accessToken,
            CATALOG_TEMPLATE_MAX_AGE_MS,
        )
        const collected: { items: BackupConfigObject[]; truncated: boolean } = await ctx.runQuery(
            internal.templates.collectConfig,
            { serverId },
        )

        const strippedSet = new Set<string>()
        const sanitizedItems: BackupConfigObject[] = []
        for (const item of orderTemplateItems(collected.items)) {
            const sanitized = sanitizeTemplateConfig(item)
            sanitizedItems.push(sanitized.item)
            for (const entry of sanitized.stripped) strippedSet.add(entry)
        }
        if (collected.truncated) strippedSet.add(`items.truncated(${TEMPLATE_MAX_ITEMS})`)

        const refs = extractAllTemplateReferences(sanitizedItems)
        const roleById = new Map(snapshot.roles.map((role) => [role.id, role]))
        const channelById = new Map(snapshot.channels.map((channel) => [channel.id, channel]))

        const roles: TemplateRoleRef[] = refs.roles.map((ref) => {
            const found = roleById.get(ref.id)
            return {
                id: ref.id,
                name: found ? found.name : `Unknown role ${ref.id}`.slice(0, 100),
                isEveryone: ref.id === serverId,
            }
        })

        const channels: TemplateChannelRef[] = refs.channels.map((ref) => {
            const found = channelById.get(ref.id)
            if (!found) {
                return {
                    id: ref.id,
                    name: `Unknown channel ${ref.id}`.slice(0, 100),
                    type: fallbackChannelType(ref.kind),
                }
            }
            const parent = found.parentId ? channelById.get(found.parentId) : undefined
            return {
                id: found.id,
                name: found.name,
                type: found.type >= 0 && found.type <= 1000 ? found.type : 0,
                ...(found.parentId !== undefined ? { parentId: found.parentId } : {}),
                ...(parent !== undefined ? { parentName: parent.name } : {}),
            }
        })

        const candidate = {
            format: SETTINGS_TEMPLATE_FORMAT,
            version: SETTINGS_TEMPLATE_VERSION,
            exportedAt: Date.now(),
            sourceServerId: serverId,
            ...(snapshot.serverName !== undefined ? { sourceServerName: snapshot.serverName } : {}),
            roles,
            channels,
            items: sanitizedItems,
            stripped: [...strippedSet].map((entry) => entry.slice(0, 200)),
        }
        const validated = decode(
            SettingsTemplateFile,
            candidate,
            "The settings template could not be exported right now",
        )

        await ctx.runMutation(internal.templates.recordExportAudit, {
            serverId,
            userId: identity.user.id,
            userName: identity.user.name,
            itemCount: validated.items.length,
        })

        return validated
    },
})

/** Evaluates a dry-run preview of applying a settings template onto a target server */
export const preview = action({
    args: {
        sessionToken: v.string(),
        serverId: v.string(),
        template: v.any(),
        mapping: v.any(),
    },
    handler: async (ctx, { sessionToken, serverId, template, mapping }): Promise<TemplatePreviewResult> => {
        requireServer(serverId)
        const { stored, identity } = await verifiedManager(ctx, sessionToken, serverId)
        const { servers }: { servers: Array<{ id: string; name: string; icon: string | null }> } =
            await ctx.runMutation(internal.dashboard.renew, {
                sessionToken,
                user: identity.user,
                servers: identity.servers,
            })
        if (!servers.some((server) => server.id === serverId))
            fail(403, "NeonFlux is no longer installed on this server")

        const { snapshot, fromBot } = await resolveTemplateSnapshot(
            ctx,
            serverId,
            identity,
            stored.accessToken,
            CATALOG_TEMPLATE_MAX_AGE_MS,
        )
        const liveOwner = fromBot
            ? identity.ownedServerIds.includes(serverId)
            : snapshot.ownerId !== undefined && snapshot.ownerId === identity.user.id
        return ctx.runQuery(internal.templates.previewInternal, {
            serverId,
            ownerId: liveOwner ? identity.user.id : (snapshot.ownerId ?? identity.user.id),
            isOwner: liveOwner,
            template,
            mapping,
            guildChannels: snapshot.channels,
            guildRoles: snapshot.roles.map(({ id, name, position, permissions, managed }) => ({
                id,
                name,
                position,
                permissions,
                managed,
            })),
        })
    },
})

/** Applies a previewed settings template onto a target server after verifying live server ownership */
export const apply = action({
    args: {
        sessionToken: v.string(),
        serverId: v.string(),
        template: v.any(),
        mapping: v.any(),
        previewToken: v.string(),
    },
    handler: async (ctx, { sessionToken, serverId, template, mapping, previewToken }): Promise<TemplateApplyResult> => {
        requireServer(serverId)
        const { stored, identity } = await verifiedManager(ctx, sessionToken, serverId)
        const { servers }: { servers: Array<{ id: string; name: string; icon: string | null }> } =
            await ctx.runMutation(internal.dashboard.renew, {
                sessionToken,
                user: identity.user,
                servers: identity.servers,
            })
        if (!servers.some((server) => server.id === serverId))
            fail(403, "NeonFlux is no longer installed on this server")

        const { snapshot, fromBot } = await resolveTemplateSnapshot(
            ctx,
            serverId,
            identity,
            stored.accessToken,
            CATALOG_FRESH_MS,
        )
        const isOwner = fromBot
            ? identity.ownedServerIds.includes(serverId)
            : snapshot.ownerId !== undefined && snapshot.ownerId === identity.user.id
        if (!isOwner) fail(403, "Only the server owner can apply a settings template")

        return ctx.runMutation(internal.templates.applyInternal, {
            serverId,
            ownerId: identity.user.id,
            ownerName: identity.user.name,
            template,
            mapping,
            previewToken,
            guildChannels: snapshot.channels,
            guildRoles: snapshot.roles.map(({ id, name, position, permissions, managed }) => ({
                id,
                name,
                position,
                permissions,
                managed,
            })),
        })
    },
})
