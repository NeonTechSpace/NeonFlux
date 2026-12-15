import { v } from "convex/values"
import type { Doc } from "./_generated/dataModel.js"
import { mutation, query, type MutationCtx } from "./_generated/server.js"
import { dashboardSession } from "./dashboard.ts"
import type { RetentionPass } from "./retentionStore.ts"
import { fail } from "./validation.ts"

export const PRESENCE_TTL_MS = 120_000
export const MAX_TABS_PER_SESSION = 5
export const PRESENCE_LIST_LIMIT = 20
const PRESENCE_CLEANUP_BATCH = 256
const MAX_SECTION_LEN = 40
const MAX_SCOPE_LEN = 120
const MAX_USER_NAME_LEN = 40

export interface EditingPresenceEntry {
    tabId: string
    userId: string
    userName: string
    dirty: boolean
    scopeKey?: string
    updatedAt: number
    expiresAt: number
}

const VALID_TAB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const VALID_SECTION = /^[a-z0-9-]{1,40}$/

function validTabId(tabId: string): string {
    if (!VALID_TAB_ID.test(tabId)) fail(400, "Invalid tabId")
    return tabId
}

function validSection(section: string): string {
    if (!section || section.length > MAX_SECTION_LEN || !VALID_SECTION.test(section)) fail(400, "Invalid section")
    return section
}

function validScopeKey(scopeKey?: string): string | undefined {
    if (scopeKey === undefined) return undefined
    const trimmed = scopeKey.trim()
    if (!trimmed) return undefined
    if (trimmed.length > MAX_SCOPE_LEN) fail(400, "Invalid scopeKey")
    return trimmed
}

/** Heartbeats an active dashboard editor (called only while a form is dirty or focused in a visible tab) */
export const heartbeat = mutation({
    args: {
        sessionToken: v.string(),
        serverId: v.string(),
        section: v.string(),
        tabId: v.string(),
        dirty: v.boolean(),
        scopeKey: v.optional(v.string()),
    },
    handler: async (ctx, input): Promise<{ expiresAt: number }> => {
        const session = await dashboardSession(ctx, input.sessionToken, input.serverId)
        const section = validSection(input.section)
        const tabId = validTabId(input.tabId)
        const scopeKey = validScopeKey(input.scopeKey)
        const now = Date.now()
        const expiresAt = now + PRESENCE_TTL_MS
        const userName = session.userName.trim().slice(0, MAX_USER_NAME_LEN) || session.userId

        const existing = await ctx.db
            .query("editingPresence")
            .withIndex("by_session_tab", (q) =>
                q.eq("sessionId", session._id).eq("serverId", input.serverId).eq("tabId", tabId),
            )
            .unique()

        if (existing) {
            await ctx.db.patch(existing._id, {
                section,
                scopeKey,
                userName,
                dirty: input.dirty,
                updatedAt: now,
                expiresAt,
            })
            return { expiresAt }
        }

        // Bound active tabs per (session, server) at MAX_TABS_PER_SESSION by evicting the stalest row(s)
        const activeTabs = await ctx.db
            .query("editingPresence")
            .withIndex("by_session_tab", (q) => q.eq("sessionId", session._id).eq("serverId", input.serverId))
            .take(MAX_TABS_PER_SESSION + 5)
        if (activeTabs.length >= MAX_TABS_PER_SESSION) {
            activeTabs.sort((a, b) => a.updatedAt - b.updatedAt)
            const evictCount = activeTabs.length - MAX_TABS_PER_SESSION + 1
            for (let i = 0; i < evictCount; i++) {
                await ctx.db.delete(activeTabs[i]!._id)
            }
        }

        await ctx.db.insert("editingPresence", {
            serverId: input.serverId,
            section,
            ...(scopeKey ? { scopeKey } : {}),
            sessionId: session._id,
            tabId,
            userId: session.userId,
            userName,
            dirty: input.dirty,
            updatedAt: now,
            expiresAt,
        })
        return { expiresAt }
    },
})

/** Immediately clears presence when a form saves, discards, unmounts, or loses focus while clean */
export const clear = mutation({
    args: {
        sessionToken: v.string(),
        serverId: v.string(),
        tabId: v.optional(v.string()),
    },
    handler: async (ctx, input): Promise<null> => {
        const session = await dashboardSession(ctx, input.sessionToken, input.serverId)
        if (input.tabId !== undefined) {
            const tabId = validTabId(input.tabId)
            const existing = await ctx.db
                .query("editingPresence")
                .withIndex("by_session_tab", (q) =>
                    q.eq("sessionId", session._id).eq("serverId", input.serverId).eq("tabId", tabId),
                )
                .unique()
            if (existing) await ctx.db.delete(existing._id)
            return null
        }
        const rows = await ctx.db
            .query("editingPresence")
            .withIndex("by_session_tab", (q) => q.eq("sessionId", session._id).eq("serverId", input.serverId))
            .take(PRESENCE_LIST_LIMIT)
        for (const row of rows) await ctx.db.delete(row._id)
        return null
    },
})

/** Bounded live query listing currently active editors for one (serverId, section) */
export const list = query({
    args: {
        sessionToken: v.string(),
        serverId: v.string(),
        section: v.string(),
    },
    handler: async (ctx, input): Promise<EditingPresenceEntry[]> => {
        await dashboardSession(ctx, input.sessionToken, input.serverId)
        const section = validSection(input.section)
        const now = Date.now()
        const rows = await ctx.db
            .query("editingPresence")
            .withIndex("by_server_section", (q) => q.eq("serverId", input.serverId).eq("section", section))
            .order("desc")
            .take(PRESENCE_LIST_LIMIT)
        return rows
            .filter((row) => row.expiresAt > now)
            .map((row) => ({
                tabId: row.tabId,
                userId: row.userId,
                userName: row.userName,
                dirty: row.dirty,
                ...(row.scopeKey ? { scopeKey: row.scopeKey } : {}),
                updatedAt: row.updatedAt,
                expiresAt: row.expiresAt,
            }))
    },
})

/** Clears all presence rows belonging to a dashboard session on sign-out or session deletion */
export async function clearSessionPresence(ctx: MutationCtx, sessionId: Doc<"dashboardSessions">["_id"]) {
    const rows = await ctx.db
        .query("editingPresence")
        .withIndex("by_session_tab", (q) => q.eq("sessionId", sessionId))
        .take(PRESENCE_LIST_LIMIT)
    for (const row of rows) await ctx.db.delete(row._id)
}

/** Retention pass deleting expired ephemeral editing presence rows in bounded batches */
export const cleanupEditingPresence: RetentionPass = async (ctx, now) => {
    const expired = await ctx.db
        .query("editingPresence")
        .withIndex("by_expiry", (q) => q.lte("expiresAt", now))
        .take(PRESENCE_CLEANUP_BATCH)
    for (const row of expired) await ctx.db.delete(row._id)
    return { more: expired.length === PRESENCE_CLEANUP_BATCH }
}
