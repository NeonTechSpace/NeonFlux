import { v } from "convex/values"
import type { BackupConfigFamily, BackupConfigObject } from "@neonflux/contracts/backup"
import {
    SETTINGS_TEMPLATE_FORMAT,
    SETTINGS_TEMPLATE_VERSION,
    SettingsTemplateFile,
    TEMPLATE_MAX_BYTES,
    TEMPLATE_MAX_ITEMS,
    extractAllTemplateReferences,
    orderTemplateItems,
    sanitizeTemplateConfig,
    type TemplateApplyResult,
    type TemplateChannelRef,
    type TemplateChannelUsageKind,
    type TemplatePreviewItem,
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
import {
    evaluateTemplatePart,
    prepareTemplate,
    TEMPLATE_COMPARE_ITEMS,
    TEMPLATE_WRITE_ITEMS,
    templatePreview,
    templateReloadFamily,
    templateRoleSnapshots,
    type EvaluatedTemplatePart,
    type EvaluateTemplatePartInput,
    type PreparedTemplate,
    type TemplatePlanCarry,
} from "./templatesDomain.ts"
import { decode, fail, requireServer } from "./validation.ts"

/** The sections whose texts can fill a settings file, by the words of their pages */
const LARGE_SECTIONS: Partial<Record<BackupConfigFamily, string>> = {
    draft: "saved messages",
    response: "custom commands and automatic replies",
    automod: "automod rules",
    helpdeskAnswer: "saved help desk answers",
    sticky: "sticky messages",
    event: "events",
    schedule: "scheduled messages",
    cleanupPolicy: "cleanup",
    panel: "role panels",
}
/** Items after which a query leaves the rest of the settings to the next one */
const COLLECT_ITEMS = 100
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
        case "post":
        case "any":
            return 0
    }
}

/**
 * Reads the next authored configuration items of a server. One query reads one page of saved messages, since Convex allows one
 * paginated read each, and goes on through the other families until it holds enough
 */
export const collectConfig = internalQuery({
    args: { serverId: v.string(), cursor: v.optional(v.string()) },
    handler: async (ctx, { serverId, cursor }): Promise<{ items: BackupConfigObject[]; cursor: string | null }> => {
        requireServer(serverId)
        const items: BackupConfigObject[] = []
        let next = cursor
        for (;;) {
            const page = await backupSnapshotPage(ctx, serverId, ["config"], next)
            items.push(...page.config)
            if (page.cursor === null) return { items, cursor: null }
            next = page.cursor
            const paginated = !page.config.length || page.config.some((item) => item.family === "draft")
            if (paginated || items.length >= COLLECT_ITEMS) return { items, cursor: next }
        }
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

const partArgs = {
    serverId: v.string(),
    ownerId: v.string(),
    items: v.any(),
    mapping: v.any(),
    names: v.any(),
    carry: v.optional(v.any()),
    guildChannels: v.array(guildChannelValidator),
    guildRoles: v.array(guildRoleValidator),
    higherRoleIds: v.optional(v.array(v.string())),
}

/** Compares one part of a settings file with the server's settings and live Fluxer catalog */
export const previewPart = internalQuery({
    args: partArgs,
    handler: async (ctx, args): Promise<Omit<EvaluatedTemplatePart, "writes">> => {
        const { writes: _writes, ...part } = await evaluateTemplatePart(ctx, args as EvaluateTemplatePartInput)
        return part
    },
})

/**
 * Writes one part of a compared settings file. It decides again from the settings the parts before left, and reloads what the bot
 * keeps in memory with the part itself, so a copy that stops later leaves no setting the bot does not know
 */
export const applyPart = internalMutation({
    args: { ...partArgs, now: v.number(), offset: v.number() },
    handler: async (ctx, args): Promise<Pick<EvaluatedTemplatePart, "items" | "carry"> & { reloaded: string[] }> => {
        const { offset, ...input } = args as typeof args & EvaluateTemplatePartInput
        const part = await evaluateTemplatePart(ctx, input)
        const roles = templateRoleSnapshots(args.serverId, args.guildRoles, args.higherRoleIds),
            families = new Set<string>(),
            reloaded: string[] = []
        for (const [index, write] of part.writes.entries()) {
            await backupWriteConfig(
                {
                    ctx,
                    serverId: args.serverId,
                    ownerId: args.ownerId,
                    key: `template:${args.now}:${offset + index}`,
                    changes: write.changes,
                    roles,
                    now: Date.now(),
                    origin: "template",
                },
                write.item,
            )
            const family = templateReloadFamily(write.item.family)
            if (family) families.add(family)
        }
        for (const family of families) if (await markRuntimeReload(ctx, args.serverId, family)) reloaded.push(family)
        // What was written is in the server's settings now, so only the names already used matter to the next part
        return { items: part.items, carry: { ...part.carry, planned: [], creates: [] }, reloaded }
    },
})

/** Records a finished copy in the audit log */
export const recordApplyAudit = internalMutation({
    args: { serverId: v.string(), ownerId: v.string(), ownerName: v.string(), summary: v.string() },
    handler: async (ctx, args) => {
        await recordAudit(
            ctx,
            args.serverId,
            { userId: args.ownerId, name: args.ownerName, source: "backup" },
            { kind: "setting", feature: "export", setting: "settings template apply", summary: args.summary },
            { mirror: true },
        )
    },
})

type PartsInput = Omit<EvaluateTemplatePartInput, "items" | "carry" | "now"> & { items: BackupConfigObject[] }
/** Splits a prepared file into parts of a size and hands each what the parts before decided */
async function eachPart<R extends { carry: TemplatePlanCarry }>(
    items: readonly BackupConfigObject[],
    size: number,
    run: (part: BackupConfigObject[], carry: TemplatePlanCarry | undefined, offset: number) => Promise<R>,
) {
    const results: R[] = []
    // An empty file still has a comparison
    for (let offset = 0; offset === 0 || offset < items.length; offset += size)
        results.push(
            await run(items.slice(offset, offset + size) as BackupConfigObject[], results.at(-1)?.carry, offset),
        )
    return results
}
/** Compares a whole file in parts, each in a query of its own */
async function compareTemplate(ctx: ActionCtx, input: PartsInput, isOwner: boolean, template: PreparedTemplate) {
    const { items, ...shared } = input
    const parts = await eachPart(
        items,
        TEMPLATE_COMPARE_ITEMS,
        (part, carry): Promise<Omit<EvaluatedTemplatePart, "writes">> =>
            ctx.runQuery(internal.templates.previewPart, partInput(shared, part, carry)),
    )
    return templatePreview({ ...shared, isOwner, template, parts })
}
const partInput = (shared: Omit<PartsInput, "items">, items: BackupConfigObject[], carry?: TemplatePlanCarry) => ({
    serverId: shared.serverId,
    ownerId: shared.ownerId,
    mapping: shared.mapping,
    names: shared.names,
    guildChannels: shared.guildChannels.map(({ parentId, ...channel }) => ({
        ...channel,
        ...(parentId === undefined ? {} : { parentId }),
    })),
    guildRoles: [...shared.guildRoles],
    ...(shared.higherRoleIds ? { higherRoleIds: [...shared.higherRoleIds] } : {}),
    items,
    ...(carry ? { carry } : {}),
})
const guildOf = (snapshot: ProviderGuildTemplateSnapshot) => ({
    guildChannels: snapshot.channels,
    guildRoles: snapshot.roles.map(({ id, name, position, permissions, managed }) => ({
        id,
        name,
        position,
        permissions,
        managed,
    })),
    higherRoleIds: snapshot.higherRoleIds,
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
        const collected = { items: [] as BackupConfigObject[], truncated: false }
        let cursor: string | null | undefined
        do {
            const page: { items: BackupConfigObject[]; cursor: string | null } = await ctx.runQuery(
                internal.templates.collectConfig,
                { serverId, ...(cursor ? { cursor } : {}) },
            )
            collected.items.push(...page.items)
            cursor = page.cursor
            collected.truncated = collected.items.length > TEMPLATE_MAX_ITEMS
        } while (cursor && !collected.truncated)
        collected.items.length = Math.min(collected.items.length, TEMPLATE_MAX_ITEMS)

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

        const size = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length
        if (size(validated) > TEMPLATE_MAX_BYTES) {
            // A file past the limit could not be copied into any server, so it is refused here with what to shorten
            const sizes = new Map<string, number>()
            for (const item of validated.items) {
                const name = LARGE_SECTIONS[item.family] ?? "other settings"
                sizes.set(name, (sizes.get(name) ?? 0) + size(item))
            }
            const [first, second] = [...sizes].sort(([, a], [, b]) => b - a).map(([name]) => name)
            fail(
                413,
                `These settings are too big for one file. Most of it is ${first}${second ? ` and ${second}` : ""}. Remove or shorten some there, then save the file again`,
                "REFUSED",
            )
        }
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
        const prepared = prepareTemplate(template, mapping)
        return compareTemplate(
            ctx,
            {
                serverId,
                ownerId: liveOwner ? identity.user.id : (snapshot.ownerId ?? identity.user.id),
                ...guildOf(snapshot),
                mapping: prepared.mapping,
                names: prepared.names,
                items: prepared.items,
            },
            liveOwner,
            prepared,
        )
    },
})

/**
 * Applies a previewed settings template onto a target server after verifying live server ownership. The whole file is compared again
 * first, and nothing is written when that differs from the preview. It is then written in parts, so a copy that a failure stops keeps
 * the parts before it and says which settings are missing
 */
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

        const prepared = prepareTemplate(template, mapping),
            { items, ...shared } = {
                serverId,
                ownerId: identity.user.id,
                ...guildOf(snapshot),
                mapping: prepared.mapping,
                names: prepared.names,
                items: prepared.items,
            }
        const compared = await compareTemplate(ctx, { ...shared, items }, true, prepared)
        if (compared.previewToken !== previewToken)
            fail(409, "Server settings or roles changed since preview. Run preview again before applying")

        const now = Date.now(),
            reloaded = new Set<string>(),
            results: TemplatePreviewItem[] = []
        try {
            await eachPart(items, TEMPLATE_WRITE_ITEMS, async (part, carry, offset) => {
                const written: Pick<EvaluatedTemplatePart, "items" | "carry"> & { reloaded: string[] } =
                    await ctx.runMutation(internal.templates.applyPart, {
                        ...partInput(shared, part, carry),
                        now,
                        offset,
                    })
                results.push(...written.items)
                for (const family of written.reloaded) reloaded.add(family)
                return written
            })
        } catch (error) {
            if (!results.length) throw error
            // The settings after the failure were not looked at, so they are compared and copied again
            for (const entry of compared.items.slice(results.length))
                results.push({
                    ...entry,
                    disposition: "blocked",
                    reason: "Not copied, because the copy stopped before it. Compare the file again to copy the rest",
                })
        }
        const count = (disposition: TemplatePreviewItem["disposition"]) =>
                results.filter((entry) => entry.disposition === disposition).length,
            created = count("create"),
            updated = count("update"),
            unchanged = count("unchanged"),
            skipped = count("skipped"),
            blocked = count("blocked")
        if (created + updated > 0)
            await ctx.runMutation(internal.templates.recordApplyAudit, {
                serverId,
                ownerId: identity.user.id,
                ownerName: identity.user.name,
                summary: `Applied settings template (${created} created, ${updated} updated, ${unchanged} unchanged, ${skipped} skipped, ${blocked} blocked)`,
            })
        return {
            applied: created + updated,
            created,
            updated,
            unchanged,
            skipped,
            blocked,
            reloadedFamilies: [...reloaded],
            items: results.map((entry) => ({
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
            })),
        }
    },
})
