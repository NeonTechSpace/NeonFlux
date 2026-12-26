import { v } from "convex/values"
import {
    RuntimeReloadAckRequest,
    RuntimeReloadPendingRequest,
    type RuntimeReloadAckResult,
    type RuntimeReloadPendingResult,
} from "@neonflux/contracts/service"
import type { MutationCtx } from "./_generated/server.js"
import { serviceMutation, serviceQuery } from "./serviceGuard.ts"
import { decode } from "./validation.ts"
import { ringWork } from "./workSignal.ts"

/** Families whose running bot caches must reload when mutated directly in Convex outside a bot handler */
const RELOADABLE_FAMILIES = new Set([
    "general",
    "analytics",
    "moderation",
    "responses",
    "commandrules",
    "leveling",
    "helpdesk",
    "sticky",
    "alerts",
    "metadata",
    "counters",
    "boards",
    "links",
    "events",
    "suggestions",
    "presets",
    "onboarding",
    "greetings",
    "lockdown",
    "antinuke",
    "jail",
    "rights",
    "voiceGenerator",
])

/** Records that a server's running bot must reload its in-memory cache for family and rings the shared work signal */
export async function markRuntimeReload(ctx: MutationCtx, serverId: string, family: string): Promise<boolean> {
    if (!RELOADABLE_FAMILIES.has(family)) return false
    const row = await ctx.db
        .query("serverRuntimeReloads")
        .withIndex("by_server", (q) => q.eq("serverId", serverId))
        .unique()
    const seq = (row?.seq ?? 0) + 1
    const families = row?.due ? [...new Set([...row.families, family])] : [family]
    if (row) await ctx.db.patch(row._id, { families, seq, due: true })
    else await ctx.db.insert("serverRuntimeReloads", { serverId, families, seq, due: true })
    await ringWork(ctx)
    return true
}

/** Reads the families whose bot runtime caches are due for reload along with the monotonic sequence token */
export const pending = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<RuntimeReloadPendingResult> => {
        const { serverId } = decode(RuntimeReloadPendingRequest, request)
        const row = await ctx.db
            .query("serverRuntimeReloads")
            .withIndex("by_server", (q) => q.eq("serverId", serverId))
            .unique()
        return {
            seq: row?.seq ?? 0,
            families: row?.due ? row.families : [],
        }
    },
})

/** Clears pending runtime reloads only when seq still matches, so a concurrent write during reload is never lost */
export const ack = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<RuntimeReloadAckResult> => {
        const { serverId, seq } = decode(RuntimeReloadAckRequest, request)
        const row = await ctx.db
            .query("serverRuntimeReloads")
            .withIndex("by_server", (q) => q.eq("serverId", serverId))
            .unique()
        if (!row || !row.due || row.seq !== seq) return { cleared: false }
        await ctx.db.patch(row._id, { families: [], due: undefined })
        return { cleared: true }
    },
})
