import { turnstileBackendReady } from "./turnstile.ts"
import { v } from "convex/values"
import { query } from "./_generated/server.js"
import type {
    DashboardGeneralView,
    DashboardMessagesView,
    DashboardOverview,
    DashboardRolesView,
    DashboardTemplatesView,
} from "../dashboard-contracts.js"
import { twitchConfig } from "./twitchDomain.ts"
import { websubConfig } from "./youtubeDomain.ts"
import { dashboardSession } from "./dashboard.ts"
import { generalView, readGeneral } from "./generalSettings.ts"
import { readRolesSettings, publicRolePanel } from "./rolesStore.ts"
import { defaultRolesSettings } from "./rolesDomain.ts"
import { publicDashboardRoleJob } from "./dashboardRoles.ts"
import { publicDashboardMessageJob } from "./dashboardMessages.ts"
import { readScopeFieldRevisions } from "./configurationScopeRevisions.ts"
import { readServerConfigured, readSetupSections } from "./setupCheck.ts"

// One query per dashboard view, so the website subscribes only to what the open section shows
// Template choices come in pages of names. A page also stops once it has read TEMPLATE_PAGE_BYTES, since every row carries
// both copies of its saved content
const TEMPLATE_PAGE = 100,
    TEMPLATE_PAGE_BYTES = 4194304
const viewArgs = { sessionToken: v.string(), serverId: v.string() }

export const general = query({
    args: viewArgs,
    handler: async (ctx, { sessionToken, serverId }): Promise<DashboardGeneralView> => {
        await dashboardSession(ctx, sessionToken, serverId)
        const row = await readGeneral(ctx, serverId)
        const fieldMeta = await readScopeFieldRevisions(ctx, serverId, "general", "settings")
        return { serverId, ...generalView(row), revision: row?.revision ?? 0, ...(fieldMeta ? { fieldMeta } : {}) }
    },
})
export const roles = query({
    args: viewArgs,
    handler: async (ctx, { sessionToken, serverId }): Promise<DashboardRolesView> => {
        await dashboardSession(ctx, sessionToken, serverId)
        const general = await readGeneral(ctx, serverId),
            state = await readRolesSettings(ctx, serverId)
        const panels = await ctx.db
            .query("rolePanels")
            .withIndex("by_server_name", (q) => q.eq("serverId", serverId))
            .take(52)
        const jobs = await ctx.db
            .query("dashboardRoleJobs")
            .withIndex("by_server", (q) => q.eq("serverId", serverId))
            .order("desc")
            .take(10)
        const openWithdrawals = (
            await Promise.all(
                (["pending", "blocked"] as const).map((status) =>
                    ctx.db
                        .query("roleWithdrawals")
                        .withIndex("by_server_status", (q) => q.eq("serverId", serverId).eq("status", status))
                        .take(52),
                ),
            )
        )
            .flat()
            .sort((a, b) => b.createdAt - a.createdAt)
            .slice(0, 52)
            .map((row) => {
                const parts = row.consumerKey.split(":"),
                    scope = parts[0] === "panel" ? ("panel" as const) : ("autorole" as const),
                    revision = Number(parts.at(-1)) || 1
                return {
                    withdrawalId: row._id,
                    scope,
                    ...(scope === "panel" && parts[1] ? { panelName: parts[1] } : {}),
                    revision,
                    deletePanel: row.deletePanel,
                    status: row.status,
                    step: row.step,
                }
            })
        const [reactionMeta, autoroleMeta, verificationMeta] = await Promise.all([
            readScopeFieldRevisions(ctx, serverId, "roles", "settings:reaction"),
            readScopeFieldRevisions(ctx, serverId, "roles", "settings:autorole"),
            readScopeFieldRevisions(ctx, serverId, "roles", "settings:verification"),
        ])
        const mergedFieldMeta = { ...reactionMeta, ...autoroleMeta, ...verificationMeta }
        return {
            serverId,
            general: { prefix: general?.prefix ?? "!" },
            roles: {
                turnstileBackendReady: turnstileBackendReady(),
                revision: state?.dashboardRevision ?? 0,
                settings: state?.config ?? defaultRolesSettings(),
                panels: panels.map(publicRolePanel),
                ...(openWithdrawals.length ? { withdrawals: openWithdrawals } : {}),
                jobs: jobs.map(publicDashboardRoleJob),
                ...(Object.keys(mergedFieldMeta).length ? { fieldMeta: mergedFieldMeta } : {}),
            },
        }
    },
})
export const messages = query({
    args: viewArgs,
    handler: async (ctx, { sessionToken, serverId }): Promise<DashboardMessagesView> => {
        await dashboardSession(ctx, sessionToken, serverId)
        return {
            serverId,
            jobs: (
                await ctx.db
                    .query("dashboardMessageJobs")
                    .withIndex("by_server", (q) => q.eq("serverId", serverId))
                    .order("desc")
                    .take(10)
            ).map(publicDashboardMessageJob),
        }
    },
})
// Template pickers need names and revisions only, never the saved message content. Drafts and templates share one name-ordered page chain
/** Fetch one selected version without loading unrelated draft pages or job history */
export const templatePreview = query({
    args: { ...viewArgs, name: v.string(), revision: v.number() },
    handler: async (ctx, { sessionToken, serverId, name, revision }) => {
        await dashboardSession(ctx, sessionToken, serverId)
        const row = await ctx.db
            .query("publishingDrafts")
            .withIndex("by_server_kind_name", (q) => q.eq("serverId", serverId).eq("kind", "template").eq("name", name))
            .unique()
        return row?.revision === revision ? row.content : null
    },
})

export const templates = query({
    args: { ...viewArgs, cursor: v.union(v.string(), v.null()) },
    handler: async (ctx, { sessionToken, serverId, cursor }): Promise<DashboardTemplatesView> => {
        await dashboardSession(ctx, sessionToken, serverId)
        const page = await ctx.db
            .query("publishingDrafts")
            .withIndex("by_server_kind_name", (q) => q.eq("serverId", serverId))
            .paginate({ cursor, numItems: TEMPLATE_PAGE, maximumBytesRead: TEMPLATE_PAGE_BYTES })
        return {
            serverId,
            templates: page.page.map((row) => ({ kind: row.kind, name: row.name, revision: row.revision })),
            cursor: page.isDone ? null : page.continueCursor,
        }
    },
})

// Setup progress, shared with the bot's !setup and !health
export const overview = query({
    args: viewArgs,
    handler: async (ctx, { sessionToken, serverId }): Promise<DashboardOverview> => {
        await dashboardSession(ctx, sessionToken, serverId)
        const sections = await readSetupSections(ctx, serverId)
        const configured = await readServerConfigured(ctx, serverId, sections)
        return {
            serverId,
            sections,
            configured,
            integrations: { youtube: websubConfig() !== null, twitch: twitchConfig() !== null },
        }
    },
})
