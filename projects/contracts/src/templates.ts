import { Schema } from "effect"
import { BackupConfigFamily, BackupConfigObject, backupConfigFamilies, backupConfigIdentity } from "./backup.ts"
import { Id, Int, List, Millis, SERVER_ROLES, STRUCTURE_CHANNELS, Str, isId } from "./common.ts"

// Portable cross-server settings templates: export, auto-mapping, dry-run preview and owner-verified apply

export const SETTINGS_TEMPLATE_FORMAT = "neonflux-settings-template"
export const SETTINGS_TEMPLATE_VERSION = 1
/** Synthetic placeholder stored for personal route/policy ownerId fields inside portable template files */
export const TEMPLATE_OWNER_PLACEHOLDER = "1"
export const TEMPLATE_MAX_ITEMS = 1000
export const TEMPLATE_MAX_BYTES = 1572864

const optional = Schema.optionalKey
const unique = <A>(values: readonly A[], key: (value: A) => unknown = (value) => value) =>
    new Set(values.map(key)).size === values.length

/** A role referenced by a settings template, carrying only portable display metadata */
export const TemplateRoleRef = Schema.Struct({
    id: Id,
    name: Str(100),
    isEveryone: Schema.Boolean,
})
export type TemplateRoleRef = typeof TemplateRoleRef.Type

/** A channel referenced by a settings template, carrying its Fluxer numeric type and optional category context */
export const TemplateChannelRef = Schema.Struct({
    id: Id,
    name: Str(100),
    type: Int(0, 1000),
    parentId: optional(Id),
    parentName: optional(Str(100)),
})
export type TemplateChannelRef = typeof TemplateChannelRef.Type

/** Portable, zero-PII settings template file covering any subset of NeonFlux configuration families */
export const SettingsTemplateFile = Schema.Struct({
    format: Schema.Literal(SETTINGS_TEMPLATE_FORMAT),
    version: Schema.Literal(SETTINGS_TEMPLATE_VERSION),
    exportedAt: Millis,
    sourceServerId: Id,
    sourceServerName: optional(Str(100)),
    roles: List(TemplateRoleRef, SERVER_ROLES),
    channels: List(TemplateChannelRef, STRUCTURE_CHANNELS),
    items: List(BackupConfigObject, TEMPLATE_MAX_ITEMS),
    stripped: Schema.mutable(Schema.Array(Str(200))),
}).check(
    Schema.makeFilter(
        (v) =>
            unique(v.roles, (role) => role.id) &&
            unique(v.channels, (channel) => channel.id) &&
            unique(v.items, (item) => `${item.family}:${item.sourceId}`),
    ),
)
export type SettingsTemplateFile = typeof SettingsTemplateFile.Type

/** Explicit source-to-target ID mapping and optional family filter for template preview and apply */
export const TemplateMapping = Schema.Struct({
    roles: Schema.Record(Id, Id),
    channels: Schema.Record(Id, Id),
    families: optional(
        List(BackupConfigFamily, backupConfigFamilies.length).check(Schema.makeFilter((list) => unique(list))),
    ),
})
export type TemplateMapping = typeof TemplateMapping.Type

/** post is a channel for posts: A text, announcement or forum channel */
export type TemplateChannelUsageKind = "category" | "text" | "post" | "voice" | "forum" | "any"

export interface TemplateRoleUsage {
    id: string
    safeRole: boolean
    staff: boolean
    listed: boolean
    families: BackupConfigFamily[]
}

export interface TemplateChannelUsage {
    id: string
    kind: TemplateChannelUsageKind
    families: BackupConfigFamily[]
}

export type TemplateMatchStatus = "matched" | "ambiguous" | "unmapped"
export type TemplateMatchReason = "explicit" | "id" | "everyone" | "name" | "name+category" | "none"

export interface TemplateRoleMatch {
    sourceId: string
    sourceName: string
    isEveryone: boolean
    status: TemplateMatchStatus
    reason: TemplateMatchReason
    targetId?: string
    targetName?: string
    candidates: Array<{ id: string; name: string }>
}

export interface TemplateChannelMatch {
    sourceId: string
    sourceName: string
    sourceType: number
    sourceParentName?: string
    status: TemplateMatchStatus
    reason: TemplateMatchReason
    targetId?: string
    targetName?: string
    targetType?: number
    candidates: Array<{ id: string; name: string; type: number; parentName?: string }>
}

export interface TemplateCatalogMatch {
    roles: TemplateRoleMatch[]
    channels: TemplateChannelMatch[]
    suggestedMapping: {
        roles: Record<string, string>
        channels: Record<string, string>
    }
}

export interface TemplateTargetRole {
    id: string
    name: string
    isEveryone?: boolean
}

export interface TemplateTargetChannel {
    id: string
    name: string
    type: number
    parentId?: string
}

export interface TemplateTargetCatalog {
    serverId: string
    roles: readonly TemplateTargetRole[]
    channels: readonly TemplateTargetChannel[]
}

export type TemplatePreviewDisposition = "create" | "update" | "unchanged" | "blocked" | "skipped"

export interface TemplatePreviewFieldChange {
    path: string
    before?: unknown
    after?: unknown
}

export interface TemplatePreviewItem {
    family: BackupConfigFamily
    sourceId: string
    targetId: string
    disposition: TemplatePreviewDisposition
    reason?: string
    warning?: string
    changes?: TemplatePreviewFieldChange[]
}

export interface TemplatePreviewResult {
    previewToken: string
    sourceServerId: string
    targetServerId: string
    /** True when the verified viewer is the live owner of the target server and may apply this template */
    canApply: boolean
    summary: {
        create: number
        update: number
        unchanged: number
        blocked: number
        skipped: number
    }
    warnings: string[]
    items: TemplatePreviewItem[]
}

export interface TemplateApplyResult {
    applied: number
    created: number
    updated: number
    unchanged: number
    skipped: number
    blocked: number
    reloadedFamilies: string[]
    items: Array<{
        family: BackupConfigFamily
        sourceId: string
        targetId: string
        status: "created" | "updated" | "unchanged" | "skipped" | "blocked"
        reason?: string
    }>
}

function assertNever(value: never): never {
    throw new Error(`Unhandled backup configuration family: ${JSON.stringify(value)}`)
}

function dedupe(values: readonly string[]): string[] {
    return [...new Set(values)]
}

function normalizeName(value: string): string {
    return value.trim().replace(/\s+/g, " ").toLowerCase()
}

/**
 * Strips server-specific member, message, bot and webhook IDs from a configuration item so exported templates carry no PII
 * or cross-server personal bindings. Also replaces route/policy ownerId fields with TEMPLATE_OWNER_PLACEHOLDER
 */
export function sanitizeTemplateConfig(item: BackupConfigObject): {
    item: BackupConfigObject
    stripped: string[]
} {
    const stripped: string[] = []
    switch (item.family) {
        case "roles": {
            const { reservations, ...rest } = item.value
            if (reservations && reservations.length > 0) stripped.push("roles.reservations")
            return { item: { ...item, value: rest }, stripped }
        }
        case "cleanupPolicy": {
            if (item.value.ownerId !== TEMPLATE_OWNER_PLACEHOLDER)
                stripped.push(`cleanupPolicy(${item.sourceId}).ownerId`)
            if (item.value.excludedAuthorIds.length > 0)
                stripped.push(`cleanupPolicy(${item.sourceId}).excludedAuthorIds`)
            if (item.value.excludedMessageIds.length > 0)
                stripped.push(`cleanupPolicy(${item.sourceId}).excludedMessageIds`)
            return {
                item: {
                    ...item,
                    value: {
                        ...item.value,
                        ownerId: TEMPLATE_OWNER_PLACEHOLDER,
                        excludedAuthorIds: [],
                        excludedMessageIds: [],
                    },
                },
                stripped,
            }
        }
        case "metadata": {
            let routeOwners = false
            const routes = item.value.routes.map((route) => {
                if (route.ownerId && route.ownerId !== TEMPLATE_OWNER_PLACEHOLDER) routeOwners = true
                return route.channelId !== undefined ? { ...route, ownerId: TEMPLATE_OWNER_PLACEHOLDER } : route
            })
            const eventRoutes = item.value.eventRoutes.map((route) => {
                if (route.ownerId && route.ownerId !== TEMPLATE_OWNER_PLACEHOLDER) routeOwners = true
                return route.channelId !== undefined ? { ...route, ownerId: TEMPLATE_OWNER_PLACEHOLDER } : route
            })
            if (routeOwners) stripped.push("metadata.routeOwners")
            const { joinPings, ...value } = item.value
            if (joinPings) stripped.push("metadata.joinPings")
            return {
                item: {
                    ...item,
                    value: { ...value, routes, eventRoutes },
                },
                stripped,
            }
        }
        case "access": {
            if (item.value.allowUserIds.length > 0) stripped.push(`access(${item.value.feature}).allowUserIds`)
            if (item.value.blockUserIds.length > 0) stripped.push(`access(${item.value.feature}).blockUserIds`)
            return {
                item: {
                    ...item,
                    value: { ...item.value, allowUserIds: [], blockUserIds: [] },
                },
                stripped,
            }
        }
        case "alerts": {
            if (item.value.expectedBotIds.length > 0) stripped.push("alerts.expectedBotIds")
            if (item.value.expectedWebhookIds.length > 0) stripped.push("alerts.expectedWebhookIds")
            return {
                item: {
                    ...item,
                    value: { ...item.value, expectedBotIds: [], expectedWebhookIds: [] },
                },
                stripped,
            }
        }
        case "antinuke": {
            if (item.value.trustedIds.length > 0) stripped.push("antinuke.trustedIds")
            return {
                item: {
                    ...item,
                    value: { ...item.value, trustedIds: [] },
                },
                stripped,
            }
        }
        case "moderation":
        case "responses":
        case "response":
        case "automod":
        case "publishing":
        case "draft":
        case "panel":
        case "greetings":
        case "tickets":
        case "ticketCategory":
        case "leveling":
        case "milestones":
        case "milestoneRoute":
        case "suggestions":
        case "cleanup":
        case "events":
        case "event":
        case "schedules":
        case "schedule":
        case "general":
        case "analytics":
        case "voiceGenerator":
        case "lfg":
        case "rolepicker":
        case "temproles":
        case "onboarding":
        case "sticky":
        case "commandRule":
        case "lockdown":
        case "helpdesk":
        case "helpdeskAnswer":
        case "showcase":
        case "profile":
        case "youtube":
        case "twitch":
        case "counters":
        case "counter":
        case "boards":
        case "board":
        case "feeds":
            return { item, stripped }
        default:
            return assertNever(item)
    }
}

const CHANNEL_KIND_SPECIFICITY: Record<TemplateChannelUsageKind, number> = {
    any: 0,
    post: 1,
    text: 2,
    forum: 3,
    voice: 4,
    category: 5,
}

/** Extracts every role and channel ID referenced by one configuration item across all 46 configuration families */
export function extractTemplateReferences(item: BackupConfigObject): {
    roles: TemplateRoleUsage[]
    channels: TemplateChannelUsage[]
} {
    const roles = new Map<string, TemplateRoleUsage>()
    const channels = new Map<string, TemplateChannelUsage>()

    const addRole = (
        id: string | null | undefined,
        flags: { safeRole?: boolean; staff?: boolean; listed?: boolean } = {},
    ) => {
        if (!id) return
        const existing = roles.get(id)
        if (existing) {
            existing.safeRole = existing.safeRole || Boolean(flags.safeRole)
            existing.staff = existing.staff || Boolean(flags.staff)
            existing.listed = existing.listed || Boolean(flags.listed)
            if (!existing.families.includes(item.family)) existing.families.push(item.family)
        } else {
            roles.set(id, {
                id,
                safeRole: Boolean(flags.safeRole),
                staff: Boolean(flags.staff),
                listed: Boolean(flags.listed),
                families: [item.family],
            })
        }
    }

    const addChannel = (id: string | null | undefined, kind: TemplateChannelUsageKind = "text") => {
        if (!id) return
        const existing = channels.get(id)
        if (existing) {
            if (CHANNEL_KIND_SPECIFICITY[kind] > CHANNEL_KIND_SPECIFICITY[existing.kind]) existing.kind = kind
            if (!existing.families.includes(item.family)) existing.families.push(item.family)
        } else {
            channels.set(id, { id, kind, families: [item.family] })
        }
    }

    switch (item.family) {
        case "moderation":
            for (const list of Object.values(item.value.staffRoleIds))
                for (const id of list) addRole(id, { staff: true })
            addChannel(item.value.logChannelId, "text")
            addChannel(item.value.reportChannelId, "text")
            for (const id of item.value.honeypotChannelIds) addChannel(id, "text")
            for (const id of item.value.probationExemptRoleIds ?? []) addRole(id)
            addRole(item.value.privateDataRoleId, { listed: true })
            break
        case "response":
            for (const id of item.value.roleIds) addRole(id)
            for (const id of item.value.channelIds) addChannel(id, "any")
            break
        case "automod":
            for (const id of item.value.exemptRoleIds) addRole(id)
            for (const id of item.value.channelIds) addChannel(id, "any")
            for (const id of item.value.exemptChannelIds) addChannel(id, "any")
            break
        case "roles":
            for (const id of item.value.autoroleIds) addRole(id, { safeRole: true })
            for (const reservation of item.value.reservations ?? [])
                for (const id of reservation.roleIds) addRole(id, { safeRole: true })
            break
        case "panel":
            for (const mapping of item.value.mappings) {
                addRole(mapping.roleId, { safeRole: true })
                for (const id of mapping.prerequisiteRoleIds) addRole(id)
                for (const id of mapping.exclusionRoleIds) addRole(id)
            }
            break
        case "greetings":
            addChannel(item.value.routes.welcome.channelId, "text")
            addChannel(item.value.routes.dm.channelId, "text")
            addChannel(item.value.routes.goodbye.channelId, "text")
            break
        case "ticketCategory":
            addChannel(item.value.parentId, "category")
            for (const id of item.value.supportRoleIds) addRole(id, { staff: true })
            break
        case "leveling":
            for (const id of item.value.excludedRoleIds) addRole(id)
            for (const id of item.value.onlyChannelIds ?? []) addChannel(id, "any")
            for (const id of item.value.excludedChannelIds) addChannel(id, "any")
            for (const mapping of item.value.mappings) addRole(mapping.roleId, { safeRole: true })
            addChannel(item.value.levelUp?.channelId, "text")
            break
        case "milestoneRoute":
            addChannel(item.value.channelId, "text")
            break
        case "suggestions":
            addChannel(item.value.channelId, "post")
            break
        case "cleanupPolicy":
            addChannel(item.value.channelId, "text")
            break
        case "metadata":
            for (const route of item.value.routes) addChannel(route.channelId, "text")
            for (const route of item.value.eventRoutes) addChannel(route.channelId, "text")
            for (const id of item.value.messageChannelIds) addChannel(id, "any")
            for (const id of item.value.excludedChannelIds) addChannel(id, "any")
            break
        case "schedule":
        case "sticky":
            addChannel(item.value.channelId, "text")
            break
        case "youtube":
        case "twitch":
        case "feeds":
            addChannel(item.value.channelId, "post")
            addRole(item.value.roleId)
            break
        case "event":
        case "showcase":
            addChannel(item.value.channelId, "post")
            break
        case "counter":
            addChannel(item.value.channelId, "any")
            addRole(item.value.roleId)
            break
        case "board":
            addChannel(item.value.channelId, "text")
            for (const id of item.value.ignoredChannelIds) addChannel(id, "any")
            break
        case "commandRule":
            for (const id of item.value.channelIds) addChannel(id, "any")
            for (const id of item.value.roleIds) addRole(id)
            break
        case "voiceGenerator":
            addChannel(item.value.channelId, "voice")
            addChannel(item.value.categoryId, "category")
            break
        case "lfg":
            addChannel(item.value.channelId, "text")
            addChannel(item.value.generatorChannelId, "voice")
            break
        case "rolepicker":
            for (const menu of item.value.menus) for (const id of menu.roleIds) addRole(id, { safeRole: true })
            break
        case "access":
            for (const id of item.value.allowRoleIds) addRole(id, { listed: true })
            for (const id of item.value.blockRoleIds) addRole(id, { listed: true })
            break
        case "temproles":
            for (const entry of item.value.roles) addRole(entry.roleId, { listed: true })
            break
        case "onboarding":
            addRole(item.value.completionRoleId, { safeRole: true })
            for (const step of item.value.steps) if (step.type === "link") addChannel(step.channelId, "any")
            break
        case "lockdown":
            for (const id of item.value.exemptChannelIds) addChannel(id, "any")
            break
        case "helpdesk":
            for (const id of item.value.forumIds) addChannel(id, "forum")
            addChannel(item.value.guardChannelId, "text")
            break
        case "alerts":
        case "antinuke":
        case "analytics":
        case "cleanup":
        case "draft":
        case "events":
        case "general":
        case "helpdeskAnswer":
        case "milestones":
        case "profile":
        case "publishing":
        case "responses":
        case "counters":
        case "boards":
        case "schedules":
        case "tickets":
            break
        default:
            return assertNever(item)
    }

    return { roles: [...roles.values()], channels: [...channels.values()] }
}

/** Collects deduplicated role and channel usages across an entire list of configuration items */
export function extractAllTemplateReferences(items: readonly BackupConfigObject[]): {
    roles: TemplateRoleUsage[]
    channels: TemplateChannelUsage[]
} {
    const roles = new Map<string, TemplateRoleUsage>()
    const channels = new Map<string, TemplateChannelUsage>()
    for (const item of items) {
        const extracted = extractTemplateReferences(item)
        for (const role of extracted.roles) {
            const existing = roles.get(role.id)
            if (existing) {
                existing.safeRole = existing.safeRole || role.safeRole
                existing.staff = existing.staff || role.staff
                existing.listed = existing.listed || role.listed
                for (const family of role.families)
                    if (!existing.families.includes(family)) existing.families.push(family)
            } else {
                roles.set(role.id, { ...role, families: [...role.families] })
            }
        }
        for (const channel of extracted.channels) {
            const existing = channels.get(channel.id)
            if (existing) {
                if (CHANNEL_KIND_SPECIFICITY[channel.kind] > CHANNEL_KIND_SPECIFICITY[existing.kind])
                    existing.kind = channel.kind
                for (const family of channel.families)
                    if (!existing.families.includes(family)) existing.families.push(family)
            } else {
                channels.set(channel.id, { ...channel, families: [...channel.families] })
            }
        }
    }
    return { roles: [...roles.values()], channels: [...channels.values()] }
}

export interface RewriteTemplateResult {
    item?: BackupConfigObject
    /** Without these the setting cannot work, or would reach more members or channels than before, so it is not copied */
    missingRoles: string[]
    missingChannels: string[]
    /** Left out of the copied setting, which works without them */
    leftOutRoles: string[]
    leftOutChannels: string[]
    conflicts: string[]
}

/**
 * Rewrites all role and channel IDs in a configuration item using mapping, strips any personal fields for defense in depth,
 * binds route/policy ownerId to targetOwnerId, recomputes sourceId and detects mapping collisions. A role or channel without a
 * mapping is left out where the setting works without it
 */
export function rewriteTemplateConfig(
    rawItem: BackupConfigObject,
    mapping: Pick<TemplateMapping, "roles" | "channels">,
    targetOwnerId: string = TEMPLATE_OWNER_PLACEHOLDER,
): RewriteTemplateResult {
    const sanitized = sanitizeTemplateConfig(rawItem).item
    const missingRoles = new Set<string>()
    const missingChannels = new Set<string>()
    const leftOutRoles = new Set<string>()
    const leftOutChannels = new Set<string>()
    const conflicts: string[] = []
    const target = (ids: Readonly<Record<string, string>>, id: string) => {
        const mapped = ids[id]
        return mapped && isId(mapped) ? mapped : undefined
    }

    const mapRole = (id: string): string => {
        const mapped = mapping.roles[id]
        if (!mapped || !isId(mapped)) {
            missingRoles.add(id)
            return id
        }
        return mapped
    }
    const mapRoleOptional = (id: string | undefined): string | undefined => (id === undefined ? undefined : mapRole(id))
    const roleOrNull = (id: string | null): string | null => {
        const mapped = id === null ? undefined : target(mapping.roles, id)
        if (id !== null && !mapped) leftOutRoles.add(id)
        return mapped ?? null
    }
    /** A list the setting works without, such as exceptions */
    const mapRoles = (ids: readonly string[]): string[] => dedupe(ids.flatMap((id) => roleOrNull(id) ?? []))
    /** A list the setting is limited to. Emptied, it would mean everyone, so then its roles are missing */
    const limitRoles = (ids: readonly string[]): string[] => {
        const mapped = mapRoles(ids)
        if (!mapped.length) for (const id of ids) missingRoles.add(id)
        return mapped
    }

    const mapChannel = (id: string): string => {
        const mapped = mapping.channels[id]
        if (!mapped || !isId(mapped)) {
            missingChannels.add(id)
            return id
        }
        return mapped
    }
    const mapChannelOptional = (id: string | undefined): string | undefined =>
        id === undefined ? undefined : mapChannel(id)
    const channelOrNull = (id: string | null): string | null => {
        const mapped = id === null ? undefined : target(mapping.channels, id)
        if (id !== null && !mapped) leftOutChannels.add(id)
        return mapped ?? null
    }
    /** A list the setting works without, such as exceptions */
    const mapChannels = (ids: readonly string[]): string[] => dedupe(ids.flatMap((id) => channelOrNull(id) ?? []))
    /** A list the setting is limited to. Emptied, it would mean every channel, so then its channels are missing */
    const limitChannels = (ids: readonly string[]): string[] => {
        const mapped = mapChannels(ids)
        if (!mapped.length) for (const id of ids) missingChannels.add(id)
        return mapped
    }

    let rewritten: BackupConfigObject

    switch (sanitized.family) {
        case "moderation": {
            const v = sanitized.value,
                { privateDataRoleId: _privateDataRoleId, ...rest } = v
            const privateDataRoleId = v.privateDataRoleId === undefined ? undefined : roleOrNull(v.privateDataRoleId)
            const probationExemptRoleIds =
                v.probationExemptRoleIds !== undefined ? mapRoles(v.probationExemptRoleIds) : undefined
            rewritten = {
                ...sanitized,
                value: {
                    ...rest,
                    logChannelId: channelOrNull(v.logChannelId),
                    ...(v.reportChannelId !== undefined ? { reportChannelId: channelOrNull(v.reportChannelId) } : {}),
                    honeypotChannelIds: mapChannels(v.honeypotChannelIds),
                    staffRoleIds: {
                        moderation: mapRoles(v.staffRoleIds.moderation),
                        cases: mapRoles(v.staffRoleIds.cases),
                        automod: mapRoles(v.staffRoleIds.automod),
                        security: mapRoles(v.staffRoleIds.security),
                        appeals: mapRoles(v.staffRoleIds.appeals),
                    },
                    ...(probationExemptRoleIds !== undefined ? { probationExemptRoleIds } : {}),
                    ...(privateDataRoleId ? { privateDataRoleId } : {}),
                },
            }
            break
        }
        case "response": {
            const v = sanitized.value
            rewritten = {
                ...sanitized,
                value: {
                    ...v,
                    roleIds: limitRoles(v.roleIds),
                    channelIds: limitChannels(v.channelIds),
                },
            }
            break
        }
        case "automod": {
            const v = sanitized.value
            rewritten = {
                ...sanitized,
                value: {
                    ...v,
                    channelIds: limitChannels(v.channelIds),
                    exemptChannelIds: mapChannels(v.exemptChannelIds),
                    exemptRoleIds: mapRoles(v.exemptRoleIds),
                },
            }
            break
        }
        case "roles": {
            const v = sanitized.value
            rewritten = {
                ...sanitized,
                value: {
                    ...v,
                    autoroleIds: mapRoles(v.autoroleIds),
                },
            }
            break
        }
        case "panel": {
            const v = sanitized.value
            const seenRoleIds = new Set<string>()
            // A reaction goes with its role, and with a role it asks for, since nobody could hold that one here
            const kept = v.mappings.filter((entry) => {
                const absent = [entry.roleId, ...entry.prerequisiteRoleIds].filter((id) => !target(mapping.roles, id))
                for (const id of absent) leftOutRoles.add(id)
                return !absent.length
            })
            if (!kept.length) for (const entry of v.mappings) mapRole(entry.roleId)
            const mappings = kept.map((entry) => {
                const roleId = mapRole(entry.roleId)
                const prerequisiteRoleIds = mapRoles(entry.prerequisiteRoleIds)
                const exclusionRoleIds = mapRoles(entry.exclusionRoleIds)
                if (seenRoleIds.has(roleId))
                    conflicts.push(`Role panel ${v.name} maps two reactions to the same target role ${roleId}`)
                seenRoleIds.add(roleId)
                if (prerequisiteRoleIds.includes(roleId) || exclusionRoleIds.includes(roleId))
                    conflicts.push(
                        `Role panel ${v.name} maps a prerequisite or exclusion role onto target role ${roleId}`,
                    )
                if (prerequisiteRoleIds.some((id) => exclusionRoleIds.includes(id)))
                    conflicts.push(`Role panel ${v.name} maps the same target role as both prerequisite and exclusion`)
                return { ...entry, roleId, prerequisiteRoleIds, exclusionRoleIds }
            })
            rewritten = { ...sanitized, value: { ...v, mappings } }
            break
        }
        case "greetings": {
            const v = sanitized.value
            // A greeting without its channel stays off
            const mapRoute = <R extends { channelId?: string; enabled: boolean }>(route: R): R => {
                const { channelId: from, ...rest } = route,
                    channelId = from === undefined ? undefined : channelOrNull(from)
                if (channelId) return { ...route, channelId }
                return channelId === null ? ({ ...rest, enabled: false } as R) : route
            }
            rewritten = {
                ...sanitized,
                value: {
                    ...v,
                    routes: {
                        welcome: mapRoute(v.routes.welcome),
                        dm: mapRoute(v.routes.dm),
                        goodbye: mapRoute(v.routes.goodbye),
                    },
                },
            }
            break
        }
        case "ticketCategory": {
            const v = sanitized.value
            rewritten = {
                ...sanitized,
                value: {
                    ...v,
                    parentId: channelOrNull(v.parentId),
                    supportRoleIds: mapRoles(v.supportRoleIds),
                },
            }
            break
        }
        case "leveling": {
            const v = sanitized.value
            const seenRoleIds = new Set<string>()
            const mappings = v.mappings.flatMap((entry) => {
                const roleId = roleOrNull(entry.roleId)
                if (!roleId) return []
                if (seenRoleIds.has(roleId))
                    conflicts.push(`Leveling rewards map two levels to the same target role ${roleId}`)
                seenRoleIds.add(roleId)
                return { ...entry, roleId }
            })
            const onlyChannelIds = v.onlyChannelIds !== undefined ? limitChannels(v.onlyChannelIds) : undefined
            const levelUp =
                v.levelUp !== undefined ? { ...v.levelUp, channelId: channelOrNull(v.levelUp.channelId) } : undefined
            rewritten = {
                ...sanitized,
                value: {
                    ...v,
                    ...(onlyChannelIds !== undefined ? { onlyChannelIds } : {}),
                    excludedChannelIds: mapChannels(v.excludedChannelIds),
                    excludedRoleIds: mapRoles(v.excludedRoleIds),
                    mappings,
                    ...(levelUp !== undefined ? { levelUp } : {}),
                },
            }
            break
        }
        case "milestoneRoute": {
            const v = sanitized.value
            rewritten = { ...sanitized, value: { ...v, channelId: mapChannel(v.channelId) } }
            break
        }
        case "suggestions": {
            const v = sanitized.value
            const channelId = mapChannelOptional(v.channelId)
            rewritten = {
                ...sanitized,
                value: { ...v, ...(channelId !== undefined ? { channelId } : {}) },
            }
            break
        }
        case "cleanupPolicy": {
            const v = sanitized.value
            const channelId = mapChannel(v.channelId)
            rewritten = {
                ...sanitized,
                sourceId: channelId,
                value: {
                    ...v,
                    channelId,
                    ownerId: targetOwnerId,
                    excludedAuthorIds: [],
                    excludedMessageIds: [],
                },
            }
            break
        }
        case "metadata": {
            const v = sanitized.value
            // A category without its channel stops posting, and an event without its own channel follows its category again
            const mapDest = <R extends { channelId?: string; ownerId?: string; enabled: boolean }>(route: R): R => {
                const { channelId: from, ownerId: _ownerId, ...rest } = route
                if (from === undefined) return route
                const channelId = channelOrNull(from)
                return channelId ? { ...route, channelId, ownerId: targetOwnerId } : ({ ...rest, enabled: false } as R)
            }
            rewritten = {
                ...sanitized,
                value: {
                    ...v,
                    routes: v.routes.map(mapDest),
                    eventRoutes: v.eventRoutes
                        .map((route) => ({ from: route, to: mapDest(route) }))
                        .flatMap(({ from, to }) => (from.channelId && !to.channelId ? [] : [to])),
                    messageChannelIds: mapChannels(v.messageChannelIds),
                    excludedChannelIds: mapChannels(v.excludedChannelIds),
                },
            }
            break
        }
        case "event":
        case "schedule": {
            rewritten = {
                ...sanitized,
                value: { ...sanitized.value, channelId: mapChannel(sanitized.value.channelId) },
            } as BackupConfigObject
            break
        }
        case "youtube":
        case "twitch":
        case "feeds": {
            // Alerts work without the role they mention, so a role without a mapping is left out
            const { roleId: mentioned, ...value } = sanitized.value,
                roleId = roleOrNull(mentioned ?? null)
            rewritten = {
                ...sanitized,
                value: { ...value, channelId: mapChannel(value.channelId), ...(roleId ? { roleId } : {}) },
            } as BackupConfigObject
            break
        }
        case "sticky": {
            const channelId = mapChannel(sanitized.value.channelId)
            rewritten = {
                ...sanitized,
                sourceId: channelId,
                value: { ...sanitized.value, channelId },
            }
            break
        }
        case "counter": {
            const channelId = mapChannel(sanitized.value.channelId)
            const roleId = mapRoleOptional(sanitized.value.roleId)
            rewritten = {
                ...sanitized,
                sourceId: channelId,
                value: {
                    ...sanitized.value,
                    channelId,
                    ...(roleId !== undefined ? { roleId } : {}),
                },
            }
            break
        }
        case "board": {
            const v = sanitized.value
            rewritten = {
                ...sanitized,
                value: {
                    ...v,
                    channelId: mapChannel(v.channelId),
                    ignoredChannelIds: mapChannels(v.ignoredChannelIds),
                },
            }
            break
        }
        case "showcase": {
            const v = sanitized.value
            rewritten = { ...sanitized, value: { ...v, channelId: channelOrNull(v.channelId) } }
            break
        }
        case "commandRule": {
            const v = sanitized.value
            rewritten = {
                ...sanitized,
                value: { ...v, channelIds: limitChannels(v.channelIds), roleIds: limitRoles(v.roleIds) },
            }
            break
        }
        case "voiceGenerator": {
            const v = sanitized.value
            const channelId = mapChannel(v.channelId)
            rewritten = {
                ...sanitized,
                sourceId: channelId,
                value: { ...v, channelId, categoryId: channelOrNull(v.categoryId) },
            }
            break
        }
        case "lfg": {
            const v = sanitized.value
            rewritten = {
                ...sanitized,
                value: {
                    ...v,
                    channelId: channelOrNull(v.channelId),
                    generatorChannelId: channelOrNull(v.generatorChannelId),
                },
            }
            break
        }
        case "rolepicker": {
            const v = sanitized.value
            const ownerMenu = new Map<string, string>()
            const menus = v.menus.flatMap((menu) => {
                const roleIds = mapRoles(menu.roleIds)
                if (menu.roleIds.length && !roleIds.length) return []
                for (const roleId of roleIds) {
                    const prev = ownerMenu.get(roleId)
                    if (prev && prev !== menu.name)
                        conflicts.push(`Role picker menus ${prev} and ${menu.name} both map onto target role ${roleId}`)
                    ownerMenu.set(roleId, menu.name)
                }
                return { ...menu, roleIds }
            })
            rewritten = { ...sanitized, value: { ...v, menus } }
            break
        }
        case "access": {
            const v = sanitized.value
            rewritten = {
                ...sanitized,
                value: {
                    ...v,
                    allowRoleIds: limitRoles(v.allowRoleIds),
                    blockRoleIds: mapRoles(v.blockRoleIds),
                    allowUserIds: [],
                    blockUserIds: [],
                },
            }
            break
        }
        case "temproles": {
            const v = sanitized.value
            const seen = new Set<string>()
            const roles = v.roles.flatMap((entry) => {
                const roleId = roleOrNull(entry.roleId)
                if (!roleId) return []
                if (seen.has(roleId))
                    conflicts.push(`Temporary role defaults map two source roles onto target role ${roleId}`)
                seen.add(roleId)
                return { ...entry, roleId }
            })
            rewritten = { ...sanitized, value: { ...v, roles } }
            break
        }
        case "onboarding": {
            const v = sanitized.value
            rewritten = {
                ...sanitized,
                value: {
                    ...v,
                    completionRoleId: roleOrNull(v.completionRoleId),
                    steps: v.steps.flatMap((step): (typeof v.steps)[number][] => {
                        if (step.type !== "link") return [step]
                        const channelId = channelOrNull(step.channelId)
                        return channelId ? [{ ...step, channelId }] : []
                    }),
                },
            }
            break
        }
        case "lockdown": {
            const v = sanitized.value
            rewritten = { ...sanitized, value: { ...v, exemptChannelIds: mapChannels(v.exemptChannelIds) } }
            break
        }
        case "helpdesk": {
            const v = sanitized.value
            rewritten = {
                ...sanitized,
                value: {
                    ...v,
                    forumIds: mapChannels(v.forumIds),
                    guardChannelId: channelOrNull(v.guardChannelId),
                },
            }
            break
        }
        case "alerts":
        case "antinuke":
        case "analytics":
        case "cleanup":
        case "draft":
        case "events":
        case "general":
        case "helpdeskAnswer":
        case "milestones":
        case "profile":
        case "publishing":
        case "responses":
        case "counters":
        case "boards":
        case "schedules":
        case "tickets":
            rewritten = sanitized
            break
        default:
            return assertNever(sanitized)
    }

    if (missingRoles.size > 0 || missingChannels.size > 0 || conflicts.length > 0) {
        return {
            missingRoles: [...missingRoles],
            missingChannels: [...missingChannels],
            leftOutRoles: [],
            leftOutChannels: [],
            conflicts,
        }
    }

    const sourceId = backupConfigIdentity(rewritten)
    return {
        item: { ...rewritten, sourceId } as BackupConfigObject,
        missingRoles: [],
        missingChannels: [],
        leftOutRoles: [...leftOutRoles],
        leftOutChannels: [...leftOutChannels],
        conflicts: [],
    }
}

/**
 * Deterministic 4-tier matcher for roles and channels: explicit override -> exact ID -> @everyone -> normalized name (+ category).
 * Multi-matches are marked ambiguous and left out of suggestedMapping so sensitive channels and roles are never guessed
 */
export function matchTemplateCatalog(
    template: Pick<SettingsTemplateFile, "sourceServerId" | "roles" | "channels">,
    targetCatalog: TemplateTargetCatalog,
    explicit?: Partial<Pick<TemplateMapping, "roles" | "channels">>,
): TemplateCatalogMatch {
    const targetRolesById = new Map(targetCatalog.roles.map((role) => [role.id, role]))
    const targetChannelsById = new Map(targetCatalog.channels.map((channel) => [channel.id, channel]))
    const targetCategoryName = (parentId?: string) => (parentId ? targetChannelsById.get(parentId)?.name : undefined)
    const isTargetEveryone = (role: TemplateTargetRole) =>
        role.isEveryone === true || role.id === targetCatalog.serverId

    const suggestedRoles: Record<string, string> = {}
    const roleMatches: TemplateRoleMatch[] = template.roles.map((ref) => {
        const overrideId = explicit?.roles?.[ref.id]
        const overrideTarget = overrideId ? targetRolesById.get(overrideId) : undefined
        if (overrideTarget) {
            suggestedRoles[ref.id] = overrideTarget.id
            return {
                sourceId: ref.id,
                sourceName: ref.name,
                isEveryone: ref.isEveryone,
                status: "matched",
                reason: "explicit",
                targetId: overrideTarget.id,
                targetName: overrideTarget.name,
                candidates: [],
            }
        }

        const sameId = targetRolesById.get(ref.id)
        if (sameId && (ref.isEveryone === isTargetEveryone(sameId) || ref.id === targetCatalog.serverId)) {
            suggestedRoles[ref.id] = sameId.id
            return {
                sourceId: ref.id,
                sourceName: ref.name,
                isEveryone: ref.isEveryone,
                status: "matched",
                reason: "id",
                targetId: sameId.id,
                targetName: sameId.name,
                candidates: [],
            }
        }

        if (ref.isEveryone || ref.id === template.sourceServerId) {
            const targetEveryone = targetCatalog.roles.find(isTargetEveryone)
            if (targetEveryone) {
                suggestedRoles[ref.id] = targetEveryone.id
                return {
                    sourceId: ref.id,
                    sourceName: ref.name,
                    isEveryone: true,
                    status: "matched",
                    reason: "everyone",
                    targetId: targetEveryone.id,
                    targetName: targetEveryone.name,
                    candidates: [],
                }
            }
        }

        const wanted = normalizeName(ref.name)
        const byName = targetCatalog.roles.filter(
            (role) => !isTargetEveryone(role) && normalizeName(role.name) === wanted,
        )
        if (byName.length === 1) {
            const target = byName[0]!
            suggestedRoles[ref.id] = target.id
            return {
                sourceId: ref.id,
                sourceName: ref.name,
                isEveryone: ref.isEveryone,
                status: "matched",
                reason: "name",
                targetId: target.id,
                targetName: target.name,
                candidates: [],
            }
        }
        if (byName.length > 1) {
            return {
                sourceId: ref.id,
                sourceName: ref.name,
                isEveryone: ref.isEveryone,
                status: "ambiguous",
                reason: "none",
                candidates: byName.map((role) => ({ id: role.id, name: role.name })),
            }
        }

        return {
            sourceId: ref.id,
            sourceName: ref.name,
            isEveryone: ref.isEveryone,
            status: "unmapped",
            reason: "none",
            candidates: [],
        }
    })

    const suggestedChannels: Record<string, string> = {}
    const channelMatches: TemplateChannelMatch[] = template.channels.map((ref) => {
        const overrideId = explicit?.channels?.[ref.id]
        const overrideTarget = overrideId ? targetChannelsById.get(overrideId) : undefined
        // Refuse an explicit override that crosses category vs non-category boundary
        if (overrideTarget && (overrideTarget.type === 4) === (ref.type === 4)) {
            suggestedChannels[ref.id] = overrideTarget.id
            return {
                sourceId: ref.id,
                sourceName: ref.name,
                sourceType: ref.type,
                ...(ref.parentName !== undefined ? { sourceParentName: ref.parentName } : {}),
                status: "matched",
                reason: "explicit",
                targetId: overrideTarget.id,
                targetName: overrideTarget.name,
                targetType: overrideTarget.type,
                candidates: [],
            }
        }

        const sameId = targetChannelsById.get(ref.id)
        if (sameId && sameId.type === ref.type) {
            suggestedChannels[ref.id] = sameId.id
            return {
                sourceId: ref.id,
                sourceName: ref.name,
                sourceType: ref.type,
                ...(ref.parentName !== undefined ? { sourceParentName: ref.parentName } : {}),
                status: "matched",
                reason: "id",
                targetId: sameId.id,
                targetName: sameId.name,
                targetType: sameId.type,
                candidates: [],
            }
        }

        const wanted = normalizeName(ref.name)
        const byTypeAndName = targetCatalog.channels.filter(
            (channel) => channel.type === ref.type && normalizeName(channel.name) === wanted,
        )
        if (byTypeAndName.length === 1) {
            const target = byTypeAndName[0]!
            suggestedChannels[ref.id] = target.id
            return {
                sourceId: ref.id,
                sourceName: ref.name,
                sourceType: ref.type,
                ...(ref.parentName !== undefined ? { sourceParentName: ref.parentName } : {}),
                status: "matched",
                reason: "name",
                targetId: target.id,
                targetName: target.name,
                targetType: target.type,
                candidates: [],
            }
        }

        if (byTypeAndName.length > 1 && ref.parentName !== undefined) {
            const wantedParent = normalizeName(ref.parentName)
            const byParent = byTypeAndName.filter((channel) => {
                const parentName = targetCategoryName(channel.parentId)
                return parentName !== undefined && normalizeName(parentName) === wantedParent
            })
            if (byParent.length === 1) {
                const target = byParent[0]!
                suggestedChannels[ref.id] = target.id
                return {
                    sourceId: ref.id,
                    sourceName: ref.name,
                    sourceType: ref.type,
                    sourceParentName: ref.parentName,
                    status: "matched",
                    reason: "name+category",
                    targetId: target.id,
                    targetName: target.name,
                    targetType: target.type,
                    candidates: [],
                }
            }
        }

        if (byTypeAndName.length > 1) {
            return {
                sourceId: ref.id,
                sourceName: ref.name,
                sourceType: ref.type,
                ...(ref.parentName !== undefined ? { sourceParentName: ref.parentName } : {}),
                status: "ambiguous",
                reason: "none",
                candidates: byTypeAndName.map((channel) => {
                    const parentName = targetCategoryName(channel.parentId)
                    return {
                        id: channel.id,
                        name: channel.name,
                        type: channel.type,
                        ...(parentName !== undefined ? { parentName } : {}),
                    }
                }),
            }
        }

        return {
            sourceId: ref.id,
            sourceName: ref.name,
            sourceType: ref.type,
            ...(ref.parentName !== undefined ? { sourceParentName: ref.parentName } : {}),
            status: "unmapped",
            reason: "none",
            candidates: [],
        }
    })

    return {
        roles: roleMatches,
        channels: channelMatches,
        suggestedMapping: { roles: suggestedRoles, channels: suggestedChannels },
    }
}

function stringIdRecord(value: unknown): Record<string, string> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {}
    const out: Record<string, string> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>))
        if (isId(key) && isId(entry)) out[key] = entry
    return out
}

function invertRecord(record: Record<string, string>): Record<string, string> {
    const out: Record<string, string> = {}
    for (const [key, value] of Object.entries(record)) out[value] = key
    return out
}

/**
 * Parses an ID map JSON object from either generic { roles, channels } or clone output { roleIdMap, channelIdMap, targetGuildId }.
 * Automatically inverts the map when moving settings from the cloned target server back to the original source server
 */
export function parseIdMapJson(
    raw: unknown,
    sourceServerId?: string,
    targetServerId?: string,
    referenceIds?: { roles?: ReadonlySet<string>; channels?: ReadonlySet<string> },
): { roles: Record<string, string>; channels: Record<string, string>; inverted: boolean } {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("ID map must be a JSON object")
    const obj = raw as Record<string, unknown>
    const rawRoles = stringIdRecord(obj.roles ?? obj.roleIdMap)
    const rawChannels = stringIdRecord(obj.channels ?? obj.channelIdMap)
    if (Object.keys(rawRoles).length === 0 && Object.keys(rawChannels).length === 0)
        throw new Error("ID map contains no valid role or channel ID mappings")

    const mapSource = isId(obj.sourceServerId)
        ? obj.sourceServerId
        : isId(obj.sourceGuildId)
          ? obj.sourceGuildId
          : undefined
    const mapTarget = isId(obj.targetServerId)
        ? obj.targetServerId
        : isId(obj.targetGuildId)
          ? obj.targetGuildId
          : undefined

    let inverted = false
    if (sourceServerId && targetServerId && sourceServerId !== targetServerId) {
        if (mapTarget === sourceServerId || mapSource === targetServerId) {
            inverted = true
        } else if (mapSource === sourceServerId || mapTarget === targetServerId) {
            inverted = false
        } else {
            // Check @everyone entry or referenced IDs to determine direction automatically
            if (rawRoles[targetServerId] === sourceServerId) inverted = true
            else if (rawRoles[sourceServerId] === targetServerId) inverted = false
            else if (referenceIds) {
                let forwardHits = 0
                let reverseHits = 0
                for (const [k, v] of Object.entries(rawRoles)) {
                    if (referenceIds.roles?.has(k)) forwardHits++
                    if (referenceIds.roles?.has(v)) reverseHits++
                }
                for (const [k, v] of Object.entries(rawChannels)) {
                    if (referenceIds.channels?.has(k)) forwardHits++
                    if (referenceIds.channels?.has(v)) reverseHits++
                }
                if (reverseHits > forwardHits) inverted = true
            }
        }
    } else if (sourceServerId && mapTarget === sourceServerId && mapSource !== sourceServerId) {
        inverted = true
    }

    return {
        roles: inverted ? invertRecord(rawRoles) : rawRoles,
        channels: inverted ? invertRecord(rawChannels) : rawChannels,
        inverted,
    }
}

const FAMILY_ORDER = new Map<BackupConfigFamily, number>(backupConfigFamilies.map((family, index) => [family, index]))

/** Orders configuration items in deterministic topological apply order (moderation, roles, panels, rolepicker, voiceGenerator before dependents) */
export function orderTemplateItems(items: readonly BackupConfigObject[]): BackupConfigObject[] {
    return [...items].sort((a, b) => {
        const familyDiff = (FAMILY_ORDER.get(a.family) ?? 999) - (FAMILY_ORDER.get(b.family) ?? 999)
        return familyDiff !== 0 ? familyDiff : a.sourceId.localeCompare(b.sourceId)
    })
}
