import { v } from "convex/values"
import {
    LINK_HOST_DEFAULTS,
    LINK_PLATFORMS,
    LinkPreviewGetRequest,
    LinkPreviewManageRequest,
    LinkPreviewSettingsPatch,
    type LinkHosts,
    type LinkPreviewResult,
    type LinkPreviewSettings,
    type LinkPreviewView,
} from "@neonflux/contracts/link-previews"
import type { MutationCtx, QueryCtx } from "./_generated/server.js"
import { changeConfiguration } from "./configurationChange.ts"
import { actor } from "./moderationDomain.ts"
import { serviceMutation, serviceQuery } from "./serviceGuard.ts"
import { decode, fail, source } from "./validation.ts"

type Read = QueryCtx | MutationCtx
const settingsRow = (ctx: Read, serverId: string) =>
    ctx.db
        .query("linkPreviewSettings")
        .withIndex("by_server", (q) => q.eq("serverId", serverId))
        .unique()
/** A server's settings. Only the hosts it chose are stored, so the others follow the defaults of the running release */
export async function readLinkPreviewSettings(ctx: Read, serverId: string): Promise<LinkPreviewSettings> {
    const row = await settingsRow(ctx, serverId)
    return {
        enabled: row?.enabled ?? false,
        hosts: { ...LINK_HOST_DEFAULTS, ...row?.hosts } as LinkHosts,
        ignoredChannelIds: row?.ignoredChannelIds ?? [],
    }
}
// Chat and dashboard share these rules
export async function applyLinkPreviewSettings(
    ctx: MutationCtx,
    serverId: string,
    value: unknown,
): Promise<LinkPreviewSettings> {
    const { hosts: changed, ...patch } = decode(LinkPreviewSettingsPatch, value),
        row = await settingsRow(ctx, serverId),
        hosts = { ...row?.hosts }
    for (const platform of LINK_PLATFORMS) {
        const host = changed?.[platform]
        if (host === undefined) continue
        if (host === "default" || host === LINK_HOST_DEFAULTS[platform]) delete hosts[platform]
        else hosts[platform] = host
    }
    const next = {
        enabled: row?.enabled ?? false,
        ignoredChannelIds: row?.ignoredChannelIds ?? [],
        ...patch,
        hosts,
    }
    if (row) await ctx.db.patch(row._id, next)
    else await ctx.db.insert("linkPreviewSettings", { serverId, ...next })
    return readLinkPreviewSettings(ctx, serverId)
}

// The bot reads the settings at the first link of a platform and keeps them, so ordinary messages cost no backend call
export const get = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<LinkPreviewResult> => ({
        settings: await readLinkPreviewSettings(ctx, decode(LinkPreviewGetRequest, request).serverId),
    }),
})

export const manage = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<LinkPreviewResult> => {
        const input = decode(LinkPreviewManageRequest, request),
            identity = source(input, Date.now()),
            who = actor(input.actor)
        if (!who.nativePermissionAuthorized) fail(403, "Manage community permission required")
        const settings = await changeConfiguration(
            ctx,
            identity.serverId,
            "links",
            {
                kind: "chat",
                createdAt: identity.createdAt,
                actor: { userId: who.userId, source: "command" },
                operation: input.operation,
            },
            () => applyLinkPreviewSettings(ctx, identity.serverId, input.operation.patch),
        )
        return { settings }
    },
})

export const linkPreviewView = async (ctx: Read, serverId: string): Promise<LinkPreviewView> => ({
    settings: await readLinkPreviewSettings(ctx, serverId),
    defaults: { ...LINK_HOST_DEFAULTS },
})
