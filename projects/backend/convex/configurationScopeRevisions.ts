import type { MutationCtx, QueryCtx } from "./_generated/server.js"
import { fail, object, type AuditActor } from "./validation.ts"

/** Canonical 6-value change source taxonomy shared across sync attribution and audit trails */
export type FieldChangeSource = "dashboard" | "chat" | "mcp" | "preset" | "backup" | "system"

export interface FieldRevisionMeta {
    rev: number
    actorId: string
    actorName?: string
    source: FieldChangeSource
    at: number
}

export interface ScopeFieldActor {
    actorId: string
    actorName?: string
    source: FieldChangeSource
    at?: number
}

export const MAX_SCOPE_FIELDS = 128
const MAX_ACTOR_NAME = 40
const MAX_EXPECTED_FIELD_REVS = 64

function clipActorName(name?: string): string | undefined {
    if (!name) return undefined
    const trimmed = name.trim()
    return trimmed ? trimmed.slice(0, MAX_ACTOR_NAME) : undefined
}

/** Derives canonical FieldChangeSource from an AuditActor unless an explicit source override is given */
export function sourceFromAuditActor(actor: AuditActor, override?: FieldChangeSource): FieldChangeSource {
    if (override) return override
    if (actor.source === "command" || actor.source === "chat") return "chat"
    if (actor.source === "mcp" || actor.source === "preset" || actor.source === "backup" || actor.source === "system")
        return actor.source
    if (actor.name && /\((?:MCP|AI access):/.test(actor.name)) return "mcp"
    return "dashboard"
}

/** Validates an optional client-sent expectedFieldRevs map (bounded <= 64 safe non-negative integer entries) */
export function validExpectedFieldRevs(value: unknown): Record<string, number> | undefined {
    if (value === undefined) return undefined
    if (typeof value !== "object" || value === null || Array.isArray(value)) fail(400, "Invalid expectedFieldRevs")
    const entries = Object.entries(value as Record<string, unknown>)
    if (entries.length > MAX_EXPECTED_FIELD_REVS) fail(400, "Too many expectedFieldRevs keys")
    const result: Record<string, number> = {}
    for (const [key, rev] of entries) {
        if (!key || key.length > 120) fail(400, "Invalid expectedFieldRevs key")
        if (typeof rev !== "number" || !Number.isInteger(rev) || rev < 0 || !Number.isSafeInteger(rev))
            fail(400, "Invalid expectedFieldRevs revision")
        result[key] = rev
    }
    return Object.keys(result).length ? result : undefined
}

/** Records per-field monotonic revision and actor/source attribution under one bounded scope document (max 128 keys) */
export async function recordScopeFieldRevisions(
    ctx: MutationCtx,
    serverId: string,
    family: string,
    scopeKey: string,
    rev: number,
    fieldKeys: readonly string[],
    actor: ScopeFieldActor,
) {
    const keys = [...new Set(fieldKeys.filter((key) => typeof key === "string" && key.length > 0 && key.length <= 120))]
    if (!keys.length) return
    const existing = await ctx.db
        .query("configurationScopeRevisions")
        .withIndex("by_scope", (q) => q.eq("serverId", serverId).eq("family", family).eq("scopeKey", scopeKey))
        .unique()
    const at = actor.at ?? Date.now()
    const actorName = clipActorName(actor.actorName)
    const entry: FieldRevisionMeta = {
        rev,
        actorId: actor.actorId,
        ...(actorName ? { actorName } : {}),
        source: actor.source,
        at,
    }
    const nextFields: Record<string, FieldRevisionMeta> = { ...existing?.fields }
    for (const key of keys) nextFields[key] = entry
    const allEntries = Object.entries(nextFields)
    if (allEntries.length > MAX_SCOPE_FIELDS) {
        allEntries.sort((a, b) => a[1].at - b[1].at || a[1].rev - b[1].rev || a[0].localeCompare(b[0]))
        const dropCount = allEntries.length - MAX_SCOPE_FIELDS
        for (let i = 0; i < dropCount; i++) delete nextFields[allEntries[i]![0]]
    }
    const nextRev = Math.max(existing?.revision ?? 0, rev)
    if (existing) {
        await ctx.db.patch(existing._id, { revision: nextRev, fields: nextFields })
    } else {
        await ctx.db.insert("configurationScopeRevisions", {
            serverId,
            family,
            scopeKey,
            revision: nextRev,
            fields: nextFields,
        })
    }
}

/** Reads per-field revision metadata for one scope in a single bounded index lookup */
export async function readScopeFieldRevisions(
    ctx: QueryCtx | MutationCtx,
    serverId: string,
    family: string,
    scopeKey: string,
): Promise<Record<string, FieldRevisionMeta> | undefined> {
    const row = await ctx.db
        .query("configurationScopeRevisions")
        .withIndex("by_scope", (q) => q.eq("serverId", serverId).eq("family", family).eq("scopeKey", scopeKey))
        .unique()
    if (!row || !Object.keys(row.fields).length) return undefined
    return row.fields
}

/** Deletes a scope's field revision metadata atomically when its underlying item is deleted */
export async function deleteScopeFieldRevisions(ctx: MutationCtx, serverId: string, family: string, scopeKey: string) {
    const row = await ctx.db
        .query("configurationScopeRevisions")
        .withIndex("by_scope", (q) => q.eq("serverId", serverId).eq("family", family).eq("scopeKey", scopeKey))
        .unique()
    if (row) await ctx.db.delete(row._id)
}

/** What names a follow among a server's follows: the account, since several accounts may post into one channel */
export function followKey(op: Record<string, unknown>): string | undefined {
    const key = op.youtubeChannelId ?? op.twitchChannelId ?? op.accountId
    if (typeof key !== "string" || !key) return undefined
    return typeof op.provider === "string" ? `${op.provider}:${key.toLowerCase()}` : key.toLowerCase()
}

/** Returns scope key(s) deleted by a configuration operation so their field revision rows do not leak */
export function deletedScopeKeys(family: string, operation: unknown): string[] {
    const op = object(operation)
    const type = typeof op.type === "string" ? op.type : ""
    switch (family) {
        case "moderation":
            if (type === "rule-delete" && typeof op.name === "string") return [`rule:${op.name.trim().toLowerCase()}`]
            if (type === "watchlist-remove" && typeof op.userId === "string") return [`watchlist:${op.userId}`]
            return []
        case "responses": {
            const inner = op.operation !== undefined ? object(op.operation) : op
            const kind = typeof op.kind === "string" ? op.kind : "custom"
            if (inner.type === "delete" && typeof inner.name === "string")
                return [`def:${kind}:${inner.name.trim().toLowerCase()}`]
            return []
        }
        case "publishing":
            if ((type === "draft-delete" || type === "template-delete") && typeof op.name === "string") {
                const kind = typeof op.kind === "string" ? op.kind : type.startsWith("template") ? "template" : "draft"
                return [`draft:${kind}:${op.name.trim().toLowerCase()}`]
            }
            return []
        case "tickets":
            if (type === "category-delete" && typeof op.name === "string")
                return [`category:${op.name.trim().toLowerCase()}`]
            return []
        case "events":
            if (type === "forget" && typeof op.eventNo === "number") return [`event:${op.eventNo}`]
            return []
        case "schedules":
            if (type === "forget" && typeof op.scheduleNo === "number") return [`schedule:${op.scheduleNo}`]
            return []
        case "cleanup":
            if (type === "policy-delete" && typeof op.channelId === "string") return [`policy:${op.channelId}`]
            return []
        case "voice":
            if (type === "generator-remove" && typeof op.channelId === "string") return [`generator:${op.channelId}`]
            return []
        case "commandrules":
            if ((type === "remove" || type === "clear") && typeof op.command === "string")
                return [`cmd:${op.command.trim().toLowerCase()}`]
            return []
        case "rolepicker":
            if (type === "menu-remove" && typeof op.name === "string") return [`menu:${op.name.trim().toLowerCase()}`]
            return []
        case "sticky":
            if ((type === "remove" || type === "clear") && typeof op.channelId === "string")
                return [`sticky:${op.channelId}`]
            return []
        case "helpdesk":
            if (type === "answer-remove" && typeof op.name === "string")
                return [`answer:${op.name.trim().toLowerCase()}`]
            return []
        case "youtube":
        case "twitch":
        case "feeds": {
            const key = followKey(op)
            return type === "remove" && key ? [`item:${key}`] : []
        }
        case "counters":
        case "boards": {
            if (type === "remove" || type === "delete") {
                const key = op.channelId ?? op.id ?? op.url ?? op.name ?? op.login
                if (typeof key === "string" && key.length > 0) return [`item:${key.trim().toLowerCase()}`]
            }
            return []
        }
        default:
            return []
    }
}

/** Extracts touched field keys from an operation for per-field revision recording */
export function extractChangedFieldKeys(family: string, operation: unknown): string[] {
    const op = object(operation)
    const keys = new Set<string>()
    const addPatch = (patch: unknown) => {
        if (!patch || typeof patch !== "object" || Array.isArray(patch)) return
        for (const [key, val] of Object.entries(patch as Record<string, unknown>)) {
            if (val === undefined) continue
            if (key === "staffRoleIds" && val && typeof val === "object" && !Array.isArray(val)) {
                keys.add("staffRoleIds")
                for (const scope of Object.keys(val as Record<string, unknown>)) keys.add(`staffRoleIds.${scope}`)
            } else {
                keys.add(key)
            }
        }
    }
    if (family === "responses") {
        const inner = op.operation !== undefined ? object(op.operation) : op
        const kind = typeof op.kind === "string" ? op.kind : "custom"
        if (inner.type === "module" && typeof inner.enabled === "boolean") {
            keys.add(kind === "custom" ? "customEnabled" : "autoEnabled")
            return [...keys]
        }
        addPatch(inner.patch)
        for (const key of Object.keys(inner)) {
            if (!["type", "expectedRevision", "name"].includes(key)) keys.add(key)
        }
        return [...keys]
    }
    if (family === "alerts") {
        if (op.type === "set" && typeof op.alert === "string") return [op.alert]
        if (op.type === "action" && typeof op.action === "string") return [op.action]
    }
    if (op.patch !== undefined) addPatch(op.patch)
    if (op.rule && typeof op.rule === "object" && !Array.isArray(op.rule)) {
        for (const key of Object.keys(op.rule as Record<string, unknown>)) keys.add(key)
    }
    if (keys.size === 0) {
        for (const [key, val] of Object.entries(op)) {
            if (val === undefined) continue
            if (
                ["type", "expectedRevision", "expectedMappingRevision", "expectedTemplateRevision", "name"].includes(
                    key,
                )
            )
                continue
            keys.add(key)
        }
    }
    return [...keys]
}
