import { ConvexError, v } from "convex/values"
import { Cause, Exit, Schema } from "effect"
import {
    MCP_ALLOWED_FAMILIES,
    MCP_BLOCKED_FAMILIES,
    MCP_CREATOR_REFUSED,
    MCP_DEFAULT_MESSAGE_LIMIT,
    MCP_MAX_FILTER_CHANNELS,
    MCP_MAX_MESSAGE_LIMIT,
    MCP_MAX_TOKENS_PER_SERVER,
    MCP_MAX_TTL_DAYS,
    MCP_MIN_TTL_DAYS,
    MCP_NAME_MAX_LENGTH,
    MCP_NO_EXPIRY,
    MCP_READ_JOB_EXPIRY_MS,
    MCP_TOKEN_PREFIX,
    McpReadAnswerRequest,
    McpReadReadyRequest,
    isMcpAllowedFamily,
    isMcpBlockedFamily,
    type DashboardMcpView,
    type McpChannelFilterMode,
    type McpReadAnswerResult,
    type McpReadJobWork,
    type McpReadReadyResult,
    type McpReadResult,
    type McpTokenCreateResult,
    type McpTokenScope,
    type McpTokenSummary,
} from "@neonflux/contracts/mcp"
import {
    DashboardConfigurationOperationMap,
    DashboardMetadataOperation,
    DashboardRoleOperation,
} from "@neonflux/contracts/dashboard"
import type {
    DashboardConfigurationFamily,
    DashboardMessageJob,
    DashboardMetadataJob,
    DashboardRoleJob,
} from "@neonflux/contracts/dashboard"
import type { RecoveryInbox, SetupProblem } from "@neonflux/contracts/setup"
import { action, internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server.js"
import { internal } from "./_generated/api.js"
import type { Doc } from "./_generated/dataModel.js"
import type {
    DashboardAnalyticsSnapshot,
    DashboardAuditDetail,
    DashboardAuditEntry,
    DashboardAuditFeature,
    DashboardConfigurationCursors,
    DashboardConfigurationQueueResult,
    DashboardConfigurationSnapshot,
    DashboardGeneralView,
    DashboardListedJob,
    DashboardMessagesView,
    DashboardMetadataQueueResult,
    DashboardMetadataSnapshot,
    DashboardOverview,
    DashboardRolesView,
    DashboardSaveResult,
    DashboardSetupCheck,
    DashboardStructure,
    DashboardStructurePreview,
    DashboardWorkRequestResult,
} from "../dashboard-contracts.js"
import { validPrefix } from "@neonflux/contracts/general"
import {
    dashboardSession,
    liveGrant,
    recordCreatorCheck,
    renewedDashboardSession,
    verifiedManager,
} from "./dashboard.ts"
import { renewalIdentity } from "./dashboardProvider.ts"
import { isServed, serviceMutation, serviceQuery } from "./serviceGuard.ts"
import { normalizeAuditSource, publicAuditSetting, readAuditEntryForServer, recordAudit } from "./auditLog.ts"
import { redactSecretString } from "./auditRedactor.ts"
import { generalView, readGeneral, writeGeneral } from "./generalSettings.ts"
import { readSetupSections, SETUP_CHECK_INTERVAL_MS, SETUP_CHECK_MS } from "./setupCheck.ts"
import { configurationData } from "./configurationSnapshot.ts"
import { configurationRevision } from "./configurationRevision.ts"
import { MAX_ACTIVE_DASHBOARD_JOBS, activeDashboardJobStatus, configurationScopes } from "./configurationScope.ts"
import { configurationOperation } from "./configurationDomain.ts"
import {
    listedConfigurationJob,
    numberConfigurationRequest,
    recentConfigurationJobs,
} from "./dashboardConfiguration.ts"
import { publicDashboardRoleJob, queueRoleJobForMcp, type DashboardRoleQueueResult } from "./dashboardRoles.ts"
import { publicDashboardMessageJob, queueMessageJobForMcp } from "./dashboardMessages.ts"
import {
    publicDashboardMetadataJob,
    queueMetadataJobForMcp,
    readMetadataSnapshotForServer,
} from "./dashboardMetadata.ts"
import { readRolesView } from "./dashboardViews.ts"
import { readAnalyticsDashboardForServer, writeAnalyticsEnabled } from "./analytics.ts"
import { readRecoveryInboxForServer } from "./recovery.ts"
import {
    previewStructureForActor,
    requestStructureForActor,
    saveStructureForActor,
    viewStructureForActor,
} from "./structure.ts"
import { ringWork } from "./workSignal.ts"
import { canonicalJson, decode, fail, failedWith, integer, requireId } from "./validation.ts"

const TOKEN_PATTERN = new RegExp(`^${MCP_TOKEN_PREFIX}[a-f0-9]{64}$`)
const UUID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const DAY_MS = 86400000
const MCP_RETENTION_GRACE_MS = 30 * DAY_MS
const MCP_CLEANUP_BATCH = 128
const MCP_JOB_EXPIRY_MS = 120000
const MCP_JOB_RETENTION_MS = DAY_MS
const MCP_READ_JOB_RETENTION_MS = 5 * 60000
/** An assistant often reads many channels side by side */
const MCP_MAX_PENDING_READ_JOBS = 16
// How long the last check of a key's creator counts while the key is used, and how soon a refused key may ask again
const CREATOR_CHECK_MS = 15 * 60000
const CREATOR_RECHECK_MS = 60000
const encoder = new TextEncoder()

const scopeValidator = v.union(v.literal("read"), v.literal("read-write"))
const filterModeValidator = v.union(v.literal("allowlist"), v.literal("denylist"))
/** How many days a key works, or null for one without an expiry */
const ttlValidator = v.union(v.number(), v.null())

function hexBytes(bytes: Uint8Array): string {
    let out = ""
    for (let index = 0; index < bytes.length; index++) out += bytes[index]!.toString(16).padStart(2, "0")
    return out
}

async function sha256Hex(value: string): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value))
    return hexBytes(new Uint8Array(digest))
}

/** A new key, and the parts of it that are stored */
async function generateMcpToken() {
    const bytes = new Uint8Array(32)
    crypto.getRandomValues(bytes)
    const token = `${MCP_TOKEN_PREFIX}${hexBytes(bytes)}`
    return {
        token,
        stored: { tokenHash: await sha256Hex(token), tokenPrefix: token.slice(0, MCP_TOKEN_PREFIX.length + 8) },
    }
}

function requireTtl(ttlDays: number | null) {
    if (ttlDays !== null) integer(ttlDays, MCP_MIN_TTL_DAYS, MCP_MAX_TTL_DAYS)
}
const expiry = (ttlDays: number | null, now: number) => (ttlDays === null ? MCP_NO_EXPIRY : now + ttlDays * DAY_MS)
const lifetime = (ttlDays: number | null) =>
    ttlDays === null ? "without an expiry" : `for ${ttlDays} day${ttlDays === 1 ? "" : "s"}`

function sanitizeTokenName(value: string): string {
    const trimmed = value.trim()
    if (!trimmed.length || trimmed.length > MCP_NAME_MAX_LENGTH || /[\r\n\t\x00-\x1f\x7f]/.test(trimmed))
        fail(400, `The name of a key must be 1 to ${MCP_NAME_MAX_LENGTH} normal characters`)
    return trimmed
}

function sanitizeChannelIds(rawIds: readonly string[] | undefined): string[] {
    if (!rawIds || rawIds.length === 0) return []
    const unique = [...new Set(rawIds.map((value) => requireId(value.trim())))]
    if (unique.length > MCP_MAX_FILTER_CHANNELS)
        fail(400, `A channel filter can hold at most ${MCP_MAX_FILTER_CHANNELS} channels or categories`)
    return unique
}

function publicToken(row: Doc<"dashboardMcpTokens">): McpTokenSummary {
    return {
        id: row._id,
        name: row.name,
        tokenPrefix: row.tokenPrefix,
        scope: row.scope,
        readMessages: row.readMessages === true,
        channelFilterMode: row.channelFilterMode ?? "allowlist",
        channelIds: row.channelIds ?? [],
        createdByUserId: row.createdByUserId,
        createdByUserName: row.createdByUserName,
        createdAt: row.createdAt,
        expiresAt: row.expiresAt,
        ...(row.lastUsedAt !== undefined ? { lastUsedAt: row.lastUsedAt } : {}),
        ...(row.revokedAt !== undefined ? { revokedAt: row.revokedAt } : {}),
        ...(row.creatorManages === false ? { creatorManages: false as const } : {}),
    }
}

/** When a key's creator may be checked again */
const nextCreatorCheck = (token: Doc<"dashboardMcpTokens">) =>
    (token.creatorCheckAt ?? token.createdAt) + (token.creatorManages === false ? CREATOR_RECHECK_MS : CREATOR_CHECK_MS)

async function findMcpToken(ctx: QueryCtx | MutationCtx, bearerToken: string): Promise<Doc<"dashboardMcpTokens">> {
    if (!TOKEN_PATTERN.test(bearerToken)) fail(401, "This AI access key is not valid")
    const hash = await sha256Hex(bearerToken)
    const row = await ctx.db
        .query("dashboardMcpTokens")
        .withIndex("by_token", (q) => q.eq("tokenHash", hash))
        .unique()
    const now = Date.now()
    if (!row || row.revokedAt !== undefined || row.expiresAt <= now)
        fail(401, "This AI access key ended or was removed")
    if (!(await isServed(ctx, row.serverId))) fail(403, "NeonFlux is no longer installed on this server")
    return row
}

async function resolveMcpToken(
    ctx: QueryCtx | MutationCtx,
    bearerToken: string,
    requiredScope: McpTokenScope = "read",
): Promise<Doc<"dashboardMcpTokens">> {
    const row = await findMcpToken(ctx, bearerToken)
    // A query cannot ask the bot itself, so the refusal tells the MCP route when checkCreator may
    if (row.creatorManages === false)
        throw new ConvexError({
            status: 403,
            error: MCP_CREATOR_REFUSED,
            ...(nextCreatorCheck(row) <= Date.now() ? { creatorCheckDue: true } : {}),
        })
    if (requiredScope === "read-write" && row.scope !== "read-write")
        fail(403, "This AI access key cannot change anything. Create one with Change settings and send messages")
    return row
}

function requireMessageReadToken(token: Doc<"dashboardMcpTokens">) {
    if (token.readMessages !== true)
        fail(403, "This AI access key cannot read chat. Create one with See settings and read chat")
}

function requireAllowedFamily(family: string): DashboardConfigurationFamily {
    const requested = family
    if (isMcpBlockedFamily(family))
        fail(
            403,
            `The ${requested} family is blocked for AI access to protect server security (${MCP_BLOCKED_FAMILIES.join(", ")} require the dashboard or chat)`,
        )
    if (!isMcpAllowedFamily(family)) fail(400, "Unknown configuration family")
    return family
}

function mcpActorName(token: Doc<"dashboardMcpTokens">): string {
    return `${token.createdByUserName} (AI access: ${token.name})`
}

async function touchLastUsed(ctx: MutationCtx, token: Doc<"dashboardMcpTokens">, now: number) {
    // Throttle writes to once a minute so rapid MCP tool calls avoid redundant token patches
    if (token.lastUsedAt === undefined || now - token.lastUsedAt >= 60000) {
        await ctx.db.patch(token._id, { lastUsedAt: now })
    }
}

// --- Dashboard manager endpoints (require signed-in Fluxer manager session) ---

export const list = query({
    args: { sessionToken: v.string(), serverId: v.string() },
    handler: async (ctx, { sessionToken, serverId }): Promise<DashboardMcpView> => {
        await dashboardSession(ctx, sessionToken, serverId)
        const now = Date.now()
        const activeRows = await ctx.db
            .query("dashboardMcpTokens")
            .withIndex("by_server_active", (q) =>
                q.eq("serverId", serverId).eq("revokedAt", undefined).gt("expiresAt", now),
            )
            .take(30)
        activeRows.sort((a, b) => b.createdAt - a.createdAt)
        const activeIds = new Set(activeRows.map((row) => row._id))
        const remaining = Math.max(0, 30 - activeRows.length)
        const recentRows = remaining
            ? (
                  await ctx.db
                      .query("dashboardMcpTokens")
                      .withIndex("by_server", (q) => q.eq("serverId", serverId))
                      .order("desc")
                      .take(30)
              )
                  .filter((row) => !activeIds.has(row._id))
                  .slice(0, remaining)
            : []
        return {
            serverId,
            tokens: [...activeRows, ...recentRows].map(publicToken),
            allowedFamilies: MCP_ALLOWED_FAMILIES,
            blockedFamilies: MCP_BLOCKED_FAMILIES,
        }
    },
})

export const mint = internalMutation({
    args: {
        sessionToken: v.string(),
        serverId: v.string(),
        name: v.string(),
        scope: scopeValidator,
        ttlDays: ttlValidator,
        readMessages: v.optional(v.boolean()),
        channelFilterMode: v.optional(filterModeValidator),
        channelIds: v.optional(v.array(v.string())),
        tokenHash: v.string(),
        tokenPrefix: v.string(),
        identity: renewalIdentity,
    },
    handler: async (ctx, { identity, ...input }): Promise<McpTokenSummary> => {
        const session = await renewedDashboardSession(ctx, input.sessionToken, input.serverId, identity)
        const label = sanitizeTokenName(input.name)
        requireTtl(input.ttlDays)
        const readMessages = input.readMessages === true
        if (readMessages && input.scope === "read-write")
            fail(
                400,
                "A key that reads chat cannot change settings too, since a message could then trick the assistant",
            )
        const channelFilterMode: McpChannelFilterMode = input.channelFilterMode ?? "allowlist"
        const channelIds = readMessages ? sanitizeChannelIds(input.channelIds) : []
        const now = Date.now()
        const active = await ctx.db
            .query("dashboardMcpTokens")
            .withIndex("by_server_active", (q) =>
                q.eq("serverId", input.serverId).eq("revokedAt", undefined).gt("expiresAt", now),
            )
            .take(MCP_MAX_TOKENS_PER_SERVER)
        if (active.length >= MCP_MAX_TOKENS_PER_SERVER)
            fail(
                409,
                `A server can have at most ${MCP_MAX_TOKENS_PER_SERVER} working AI access keys. Remove one that is not used first`,
            )
        const id = await ctx.db.insert("dashboardMcpTokens", {
            serverId: input.serverId,
            name: label,
            tokenHash: input.tokenHash,
            tokenPrefix: input.tokenPrefix,
            scope: input.scope,
            ...(readMessages ? { readMessages: true, channelFilterMode, channelIds } : {}),
            createdByUserId: session.userId,
            createdByUserName: session.userName,
            createdAt: now,
            expiresAt: expiry(input.ttlDays, now),
        })
        const allows =
            input.scope === "read-write"
                ? "Change settings and send messages"
                : !readMessages
                  ? "See settings"
                  : `See settings and read chat, ${
                        channelIds.length
                            ? `${channelFilterMode === "allowlist" ? "only" : "all but"} ${channelIds.length} channel${channelIds.length === 1 ? "" : "s"}`
                            : "every channel"
                    }`
        await recordAudit(
            ctx,
            input.serverId,
            { userId: session.userId, name: session.userName, source: "dashboard" },
            {
                kind: "setting",
                feature: "mcp",
                setting: "token",
                summary: `Created the key "${label}" (${input.tokenPrefix}…) ${lifetime(input.ttlDays)}: ${allows}`,
            },
        )
        const created = (await ctx.db.get(id))!
        return publicToken(created)
    },
})

export const create = action({
    args: {
        sessionToken: v.string(),
        serverId: v.string(),
        name: v.string(),
        scope: scopeValidator,
        ttlDays: ttlValidator,
        readMessages: v.optional(v.boolean()),
        channelFilterMode: v.optional(filterModeValidator),
        channelIds: v.optional(v.array(v.string())),
    },
    handler: async (ctx, input): Promise<McpTokenCreateResult> => {
        sanitizeTokenName(input.name)
        requireTtl(input.ttlDays)
        if (input.readMessages === true && input.scope === "read-write")
            fail(
                400,
                "A key that reads chat cannot change settings too, since a message could then trick the assistant",
            )
        if (input.readMessages === true) sanitizeChannelIds(input.channelIds)
        const { identity } = await verifiedManager(ctx, input.sessionToken, input.serverId)
        const { token, stored } = await generateMcpToken()
        const record: McpTokenSummary = await ctx.runMutation(internal.dashboardMcp.mint, {
            ...input,
            ...stored,
            identity: { user: identity.user, servers: identity.servers },
        })
        return { token, record }
    },
})

async function serverToken(ctx: MutationCtx, serverId: string, tokenId: string) {
    const id = ctx.db.normalizeId("dashboardMcpTokens", tokenId)
    const row = id ? await ctx.db.get(id) : null
    if (!row || row.serverId !== serverId) fail(404, "This AI access key does not exist")
    return row
}

const renameArgs = { sessionToken: v.string(), serverId: v.string(), tokenId: v.string(), name: v.string() }

export const renameRow = internalMutation({
    args: { ...renameArgs, identity: renewalIdentity },
    handler: async (ctx, { sessionToken, serverId, tokenId, name, identity }) => {
        const session = await renewedDashboardSession(ctx, sessionToken, serverId, identity)
        const row = await serverToken(ctx, serverId, tokenId)
        if (row.revokedAt !== undefined || row.expiresAt <= Date.now()) fail(409, "This AI access key no longer works")
        const label = sanitizeTokenName(name)
        if (row.name === label) return
        await ctx.db.patch(row._id, { name: label })
        await recordAudit(
            ctx,
            serverId,
            { userId: session.userId, name: session.userName, source: "dashboard" },
            {
                kind: "setting",
                feature: "mcp",
                setting: "token",
                summary: `Renamed the key "${row.name}" to "${label}"`,
            },
        )
    },
})

export const rename = action({
    args: renameArgs,
    handler: async (ctx, input): Promise<void> => {
        const { identity } = await verifiedManager(ctx, input.sessionToken, input.serverId)
        await ctx.runMutation(internal.dashboardMcp.renameRow, {
            ...input,
            identity: { user: identity.user, servers: identity.servers },
        })
    },
})

const rollArgs = { sessionToken: v.string(), serverId: v.string(), tokenId: v.string(), ttlDays: ttlValidator }

/**
 * Puts a new key with the same name and rights in a working key's place. The old one is revoked rather than changed, so changes that wait
 * for it stop too. A key acts with its creator's rights, so whoever rolls it becomes the creator of the new one
 */
export const rollRow = internalMutation({
    args: { ...rollArgs, tokenHash: v.string(), tokenPrefix: v.string(), identity: renewalIdentity },
    handler: async (ctx, { identity, ...input }): Promise<McpTokenSummary> => {
        const session = await renewedDashboardSession(ctx, input.sessionToken, input.serverId, identity)
        requireTtl(input.ttlDays)
        const old = await serverToken(ctx, input.serverId, input.tokenId)
        const now = Date.now()
        if (old.revokedAt !== undefined || old.expiresAt <= now) fail(409, "This AI access key no longer works")
        await ctx.db.patch(old._id, { revokedAt: now })
        const id = await ctx.db.insert("dashboardMcpTokens", {
            serverId: old.serverId,
            name: old.name,
            tokenHash: input.tokenHash,
            tokenPrefix: input.tokenPrefix,
            scope: old.scope,
            ...(old.readMessages !== undefined ? { readMessages: old.readMessages } : {}),
            ...(old.channelFilterMode !== undefined ? { channelFilterMode: old.channelFilterMode } : {}),
            ...(old.channelIds !== undefined ? { channelIds: old.channelIds } : {}),
            createdByUserId: session.userId,
            createdByUserName: session.userName,
            createdAt: now,
            expiresAt: expiry(input.ttlDays, now),
        })
        await recordAudit(
            ctx,
            input.serverId,
            { userId: session.userId, name: session.userName, source: "dashboard" },
            {
                kind: "setting",
                feature: "mcp",
                setting: "token",
                summary: `Rolled the key "${old.name}". The new one works ${lifetime(input.ttlDays)}`,
            },
        )
        return publicToken((await ctx.db.get(id))!)
    },
})

export const roll = action({
    args: rollArgs,
    handler: async (ctx, input): Promise<McpTokenCreateResult> => {
        requireTtl(input.ttlDays)
        const { identity } = await verifiedManager(ctx, input.sessionToken, input.serverId)
        const { token, stored } = await generateMcpToken()
        const record: McpTokenSummary = await ctx.runMutation(internal.dashboardMcp.rollRow, {
            ...input,
            ...stored,
            identity: { user: identity.user, servers: identity.servers },
        })
        return { token, record }
    },
})

export const revokeRow = internalMutation({
    args: {
        sessionToken: v.string(),
        serverId: v.string(),
        tokenId: v.string(),
        identity: renewalIdentity,
    },
    handler: async (ctx, { identity, ...input }): Promise<{ revoked: boolean }> => {
        const session = await renewedDashboardSession(ctx, input.sessionToken, input.serverId, identity)
        const row = await serverToken(ctx, input.serverId, input.tokenId)
        if (row.revokedAt !== undefined) return { revoked: false }
        await ctx.db.patch(row._id, { revokedAt: Date.now() })
        await recordAudit(
            ctx,
            input.serverId,
            { userId: session.userId, name: session.userName, source: "dashboard" },
            {
                kind: "setting",
                feature: "mcp",
                setting: "token",
                summary: `Removed the key "${row.name}" (${row.tokenPrefix}…)`,
            },
        )
        return { revoked: true }
    },
})

export const revoke = action({
    args: { sessionToken: v.string(), serverId: v.string(), tokenId: v.string() },
    handler: async (ctx, input): Promise<{ revoked: boolean }> => {
        const { identity } = await verifiedManager(ctx, input.sessionToken, input.serverId)
        return ctx.runMutation(internal.dashboardMcp.revokeRow, {
            ...input,
            identity: { user: identity.user, servers: identity.servers },
        })
    },
})

// --- Scoped MCP bearer-token endpoints (invoked by the /api/mcp server route) ---

export const capabilities = query({
    args: { bearerToken: v.string() },
    handler: async (ctx, { bearerToken }) => {
        const token = await resolveMcpToken(ctx, bearerToken)
        return { scope: token.scope, readMessages: token.readMessages === true }
    },
})

/**
 * Asks the bot whether a key's creator still manages the server, unless that was checked recently. The MCP route calls it for a key in
 * use, so an unused key costs nothing. Nothing waits for the answer: The last one counts until the bot gives another. Returns when to
 * call again
 */
export const checkCreator = mutation({
    args: { bearerToken: v.string() },
    handler: async (ctx, { bearerToken }): Promise<{ nextAt: number }> => {
        const token = await findMcpToken(ctx, bearerToken)
        const now = Date.now()
        if (nextCreatorCheck(token) > now) return { nextAt: nextCreatorCheck(token) }
        await enqueueReadJob(ctx, token, { type: "manager" })
        await ctx.db.patch(token._id, { creatorCheckAt: now })
        return { nextAt: nextCreatorCheck({ ...token, creatorCheckAt: now }) }
    },
})

export interface McpOverviewResult {
    serverId: string
    tokenName: string
    scope: McpTokenScope
    readMessages: boolean
    channelFilterMode: McpChannelFilterMode
    channelIds: readonly string[]
    general: DashboardGeneralView
    sections: DashboardOverview["sections"]
    allowedFamilies: readonly string[]
    blockedFamilies: readonly string[]
}

export const readOverview = query({
    args: { bearerToken: v.string() },
    handler: async (ctx, { bearerToken }): Promise<McpOverviewResult> => {
        const token = await resolveMcpToken(ctx, bearerToken, "read")
        const row = await readGeneral(ctx, token.serverId)
        return {
            serverId: token.serverId,
            tokenName: token.name,
            scope: token.scope,
            readMessages: token.readMessages === true,
            channelFilterMode: token.channelFilterMode ?? "allowlist",
            channelIds: token.channelIds ?? [],
            general: { serverId: token.serverId, ...generalView(row), revision: row?.revision ?? 0 },
            sections: await readSetupSections(ctx, token.serverId),
            allowedFamilies: MCP_ALLOWED_FAMILIES,
            blockedFamilies: MCP_BLOCKED_FAMILIES,
        }
    },
})

export const readHealth = query({
    args: { bearerToken: v.string() },
    handler: async (ctx, { bearerToken }): Promise<DashboardSetupCheck | null> => {
        const token = await resolveMcpToken(ctx, bearerToken, "read")
        const row = await ctx.db
            .query("dashboardSetupJobs")
            .withIndex("by_server", (q) => q.eq("serverId", token.serverId))
            .unique()
        return row
            ? {
                  serverId: token.serverId,
                  state: row.state,
                  requestedAt: row.createdAt,
                  ...(row.checkedAt !== undefined ? { checkedAt: row.checkedAt } : {}),
                  problems: row.problems as SetupProblem[],
              }
            : null
    },
})

export const requestHealth = mutation({
    args: { bearerToken: v.string() },
    handler: async (ctx, { bearerToken }): Promise<{ requested: boolean; state: string }> => {
        const token = await resolveMcpToken(ctx, bearerToken, "read")
        const now = Date.now()
        await touchLastUsed(ctx, token, now)
        const row = await ctx.db
            .query("dashboardSetupJobs")
            .withIndex("by_server", (q) => q.eq("serverId", token.serverId))
            .unique()
        if (row && ((row.state === "queued" && row.expiresAt > now) || row.createdAt > now - SETUP_CHECK_INTERVAL_MS)) {
            return { requested: false, state: row.state }
        }
        const next = { state: "queued" as const, createdAt: now, expiresAt: now + SETUP_CHECK_MS }
        if (row) await ctx.db.patch(row._id, next)
        else await ctx.db.insert("dashboardSetupJobs", { serverId: token.serverId, ...next, problems: [] })
        await ctx.scheduler.runAt(next.expiresAt, internal.setupCheck.expire, { serverId: token.serverId })
        await ringWork(ctx)
        return { requested: true, state: "queued" }
    },
})

export type McpConfigResult =
    | DashboardConfigurationSnapshot
    | DashboardGeneralView
    | DashboardRolesView
    | DashboardMessagesView
    | DashboardMetadataSnapshot
    | DashboardAnalyticsSnapshot
    | RecoveryInbox

export const readConfig = query({
    args: {
        bearerToken: v.string(),
        family: v.string(),
        cursors: v.optional(v.any()),
        range: v.optional(v.number()),
        channelId: v.optional(v.string()),
        removalsBefore: v.optional(v.number()),
    },
    handler: async (
        ctx,
        { bearerToken, family: rawFamily, cursors, range, channelId, removalsBefore },
    ): Promise<McpConfigResult> => {
        const token = await resolveMcpToken(ctx, bearerToken, "read")
        if (rawFamily === "general") {
            const row = await readGeneral(ctx, token.serverId)
            return { serverId: token.serverId, ...generalView(row), revision: row?.revision ?? 0 }
        }
        if (rawFamily === "roles") return readRolesView(ctx, token.serverId)
        if (rawFamily === "messages") {
            return {
                serverId: token.serverId,
                jobs: (
                    await ctx.db
                        .query("dashboardMessageJobs")
                        .withIndex("by_server", (q) => q.eq("serverId", token.serverId))
                        .order("desc")
                        .take(10)
                ).map(publicDashboardMessageJob),
            }
        }
        if (rawFamily === "logs") return readMetadataSnapshotForServer(ctx, token.serverId)
        if (rawFamily === "analytics") return readAnalyticsDashboardForServer(ctx, token.serverId, range, channelId)
        if (rawFamily === "recovery") return readRecoveryInboxForServer(ctx, token.serverId, removalsBefore)
        const family = requireAllowedFamily(rawFamily)
        const data = await configurationData(
            ctx,
            token.serverId,
            family,
            cursors as DashboardConfigurationCursors | undefined,
        )
        return {
            family,
            serverId: token.serverId,
            configRevision: await configurationRevision(ctx, token.serverId, family),
            ...data,
            jobs: await recentConfigurationJobs(ctx, token.serverId, family),
        } as DashboardConfigurationSnapshot
    },
})

export const readAuditLog = query({
    args: {
        bearerToken: v.string(),
        feature: v.optional(v.string()),
        limit: v.optional(v.number()),
    },
    handler: async (
        ctx,
        { bearerToken, feature, limit = 15 },
    ): Promise<{ serverId: string; entries: DashboardAuditEntry[] }> => {
        const token = await resolveMcpToken(ctx, bearerToken, "read")
        integer(limit, 1, 25)
        if (feature !== undefined) {
            if (!/^[a-z-]{1,32}$/.test(feature)) fail(400, "Invalid audit feature")
            if (feature === "private-data" || isMcpBlockedFamily(feature))
                fail(403, "That audit feature is blocked for AI access")
        }
        const source =
            feature === undefined
                ? ctx.db.query("auditLogEntries").withIndex("by_server", (q) => q.eq("serverId", token.serverId))
                : ctx.db
                      .query("auditLogEntries")
                      .withIndex("by_server_feature", (q) => q.eq("serverId", token.serverId).eq("feature", feature))
        // Filter out private-data audit records so MCP stays strictly isolated from private moderation views
        const rows = (await source.order("desc").take(Math.min(limit + 25, 50)))
            .filter(
                (row) =>
                    row.kind !== "private-data-viewed" &&
                    row.feature !== "private-data" &&
                    !isMcpBlockedFamily(row.feature),
            )
            .slice(0, limit)
        return {
            serverId: token.serverId,
            entries: rows.map((row) => ({
                id: row._id,
                kind: row.kind,
                source: normalizeAuditSource(row.source),
                actorId: row.actorId,
                ...(row.actorName ? { actorName: row.actorName } : {}),
                feature: row.feature as DashboardAuditFeature,
                setting: publicAuditSetting(row),
                summary: redactSecretString(row.summary),
                ...(row.detail ? { detail: true as const } : {}),
                createdAt: row.createdAt,
            })),
        }
    },
})

export const readAuditEntry = query({
    args: { bearerToken: v.string(), entryId: v.string() },
    handler: async (ctx, { bearerToken, entryId }): Promise<DashboardAuditDetail | null> => {
        const token = await resolveMcpToken(ctx, bearerToken, "read")
        return readAuditEntryForServer(ctx, token.serverId, entryId, { excludePrivate: true })
    },
})

export interface McpBackupPlanSummary {
    planId: string
    backupId: string
    state: string
    match: boolean
    createdAt: number
    expiresAt: number
    itemCount: number
    warned: number
    confirmedAt?: number
}

export const readBackups = query({
    args: { bearerToken: v.string() },
    handler: async (ctx, { bearerToken }): Promise<{ serverId: string; plans: McpBackupPlanSummary[] }> => {
        const token = await resolveMcpToken(ctx, bearerToken, "read")
        const rows = await ctx.db
            .query("backupPlans")
            .withIndex("by_server", (q) => q.eq("serverId", token.serverId))
            .order("desc")
            .take(10)
        return {
            serverId: token.serverId,
            plans: rows
                .filter((row) => !row.forgotten)
                .map((row) => ({
                    planId: row._id,
                    backupId: row.backupId,
                    state: row.state ?? "ready",
                    match: row.match,
                    createdAt: row.createdAt,
                    expiresAt: row.expiresAt,
                    itemCount: row.itemCount,
                    warned: row.warned ?? 0,
                    ...(row.confirmedAt !== undefined ? { confirmedAt: row.confirmedAt } : {}),
                })),
        }
    },
})

const MCP_INTERNAL_FAMILIES = new Set(["member", "member-showcase", "member-profile", "member-voice", "private-action"])

export const readJob = query({
    args: { bearerToken: v.string(), jobId: v.string() },
    handler: async (ctx, { bearerToken, jobId }): Promise<DashboardListedJob | null> => {
        const token = await resolveMcpToken(ctx, bearerToken, "read")
        const id = ctx.db.normalizeId("dashboardConfigurationJobs", jobId)
        const row = id ? await ctx.db.get(id) : null
        if (!row || row.serverId !== token.serverId) return null
        if (MCP_INTERNAL_FAMILIES.has(row.family) || isMcpBlockedFamily(row.family))
            fail(403, "That configuration family is blocked for AI access")
        return listedConfigurationJob(row)
    },
})

export const updateGeneral = mutation({
    args: {
        bearerToken: v.string(),
        expectedRevision: v.number(),
        prefix: v.string(),
        replyStyle: v.optional(v.union(v.literal("embed"), v.literal("text"))),
    },
    handler: async (ctx, { bearerToken, expectedRevision, prefix, replyStyle }) => {
        const token = await resolveMcpToken(ctx, bearerToken, "read-write")
        integer(expectedRevision, 0, Number.MAX_SAFE_INTEGER)
        if (!validPrefix(prefix)) fail(400, "Use one to five punctuation characters for the prefix")
        return enqueueReadJob(ctx, token, {
            type: "manager",
            change: { family: "general", expectedRevision, prefix, ...(replyStyle ? { replyStyle } : {}) },
        })
    },
})

const PROBLEM_LENGTH = 200
/**
 * An assistant writes operations by hand, so one that does not fit names the first field that is wrong. The website builds its operations
 * and needs no such answer. A refusal that explains itself stays as it is
 */
async function explainOperation<A>(
    family: string,
    schema: Schema.ConstraintDecoder<unknown>,
    operation: unknown,
    run: () => A | Promise<A>,
): Promise<A> {
    try {
        return await run()
    } catch (error) {
        if (!failedWith(error, 400) || (error.data as { error?: unknown }).error !== "Invalid request") throw error
        const result = Schema.decodeUnknownExit(schema)(operation, { onExcessProperty: "error" })
        if (Exit.isSuccess(result)) throw error
        const [problem = "", at] = String((Cause.squash(result.cause) as Error).message).split("\n  at ")
        const path = at?.match(/"[^"]*"|\d+/g)?.map((key) => key.replaceAll('"', "")),
            // A rule across several fields has no text of its own
            text = problem.includes("<filter>")
                ? path
                    ? "The value is not allowed"
                    : "Its fields do not fit together"
                : problem
        fail(
            400,
            `Invalid operation. ${text.length > PROBLEM_LENGTH ? `${text.slice(0, PROBLEM_LENGTH)}…` : text}${path?.length ? ` at ${path.join(".")}` : ""}. Compare it with neonflux_describe_family({ family: "${family}" })`,
        )
    }
}

export const queueConfig = mutation({
    args: {
        bearerToken: v.string(),
        family: v.string(),
        requestId: v.string(),
        expectedConfigRevision: v.number(),
        operation: v.any(),
    },
    handler: async (
        ctx,
        { bearerToken, family: rawFamily, requestId, expectedConfigRevision, operation: rawOperation },
    ): Promise<DashboardConfigurationQueueResult> => {
        const token = await resolveMcpToken(ctx, bearerToken, "read-write")
        const family = requireAllowedFamily(rawFamily)
        const operation = await explainOperation(family, DashboardConfigurationOperationMap[family], rawOperation, () =>
            configurationOperation(family, rawOperation),
        )
        integer(expectedConfigRevision, 0, Number.MAX_SAFE_INTEGER)
        if (!UUID_PATTERN.test(requestId)) fail(400, "Invalid requestId (expected lowercase UUID v4)")
        const now = Date.now()
        await touchLastUsed(ctx, token, now)
        const revision = await configurationRevision(ctx, token.serverId, family)
        const existing = await ctx.db
            .query("dashboardConfigurationJobs")
            .withIndex("by_mcp_request", (q) =>
                q.eq("mcpTokenId", token._id).eq("serverId", token.serverId).eq("requestId", requestId),
            )
            .unique()
        if (existing) {
            if (
                existing.family !== family ||
                existing.expectedConfigRevision !== expectedConfigRevision ||
                canonicalJson(existing.operation) !== canonicalJson(operation)
            )
                fail(409, "Configuration request already used with different arguments")
            return { queued: true, conflict: false, revision, jobId: existing._id }
        }
        if (revision !== expectedConfigRevision) return { queued: false, conflict: true, revision }
        const scopeKeys = configurationScopes(family, operation)
        const jobStatus = await activeDashboardJobStatus(ctx, token.serverId, family, scopeKeys, now)
        if (jobStatus.overlapping) fail(409, "A configuration change is already pending for this setting")
        if (jobStatus.activeCount >= MAX_ACTIVE_DASHBOARD_JOBS) fail(429, "Too many pending configuration changes")
        const expiresAt = Math.min(now + MCP_JOB_EXPIRY_MS, token.expiresAt)
        const id = await ctx.db.insert("dashboardConfigurationJobs", {
            serverId: token.serverId,
            family,
            actorId: token.createdByUserId,
            mcpTokenId: token._id,
            requestId,
            expectedConfigRevision: revision,
            operation,
            scopeKeys,
            state: "queued",
            createdAt: now,
            expiresAt,
            cleanupAt: now + MCP_JOB_RETENTION_MS,
            requestNo: await numberConfigurationRequest(ctx, token.serverId, family),
        })
        await ctx.scheduler.runAt(expiresAt, internal.dashboardConfiguration.expire, { id })
        await ctx.scheduler.runAt(now + MCP_JOB_RETENTION_MS, internal.dashboardConfiguration.cleanup, { id })
        await ringWork(ctx)
        return { queued: true, conflict: false, revision, jobId: id }
    },
})

export const queueRoles = mutation({
    args: {
        bearerToken: v.string(),
        section: v.union(v.literal("reaction"), v.literal("autorole"), v.literal("verification")),
        requestId: v.string(),
        expectedRevision: v.number(),
        operation: v.any(),
        publication: v.optional(
            v.object({ channelId: v.string(), content: v.any(), edit: v.optional(v.literal(true)) }),
        ),
    },
    handler: async (
        ctx,
        { bearerToken, section, requestId, expectedRevision, operation, publication },
    ): Promise<DashboardRoleQueueResult> => {
        const token = await resolveMcpToken(ctx, bearerToken, "read-write")
        await touchLastUsed(ctx, token, Date.now())
        return explainOperation("roles", DashboardRoleOperation, operation, () =>
            queueRoleJobForMcp(ctx, {
                serverId: token.serverId,
                actorId: token.createdByUserId,
                mcpTokenId: token._id,
                tokenExpiresAt: token.expiresAt,
                section,
                requestId,
                expectedRevision,
                operation,
                ...(publication ? { publication } : {}),
            }),
        )
    },
})

export const readRoleJob = query({
    args: { bearerToken: v.string(), jobId: v.string() },
    handler: async (ctx, { bearerToken, jobId }): Promise<DashboardRoleJob | null> => {
        const token = await resolveMcpToken(ctx, bearerToken, "read")
        const id = ctx.db.normalizeId("dashboardRoleJobs", jobId)
        const row = id ? await ctx.db.get(id) : null
        if (!row || row.serverId !== token.serverId) return null
        return publicDashboardRoleJob(row)
    },
})

export const queueMessage = mutation({
    args: {
        bearerToken: v.string(),
        requestId: v.string(),
        channelId: v.string(),
        content: v.any(),
    },
    handler: async (ctx, { bearerToken, requestId, channelId, content }): Promise<{ jobId: string }> => {
        const token = await resolveMcpToken(ctx, bearerToken, "read-write")
        await touchLastUsed(ctx, token, Date.now())
        return queueMessageJobForMcp(ctx, {
            serverId: token.serverId,
            actorId: token.createdByUserId,
            mcpTokenId: token._id,
            tokenExpiresAt: token.expiresAt,
            requestId,
            channelId,
            content,
        })
    },
})

export const readMessageJob = query({
    args: { bearerToken: v.string(), jobId: v.string() },
    handler: async (ctx, { bearerToken, jobId }): Promise<DashboardMessageJob | null> => {
        const token = await resolveMcpToken(ctx, bearerToken, "read")
        const id = ctx.db.normalizeId("dashboardMessageJobs", jobId)
        const row = id ? await ctx.db.get(id) : null
        if (!row || row.serverId !== token.serverId) return null
        return publicDashboardMessageJob(row)
    },
})

export const queueLogs = mutation({
    args: {
        bearerToken: v.string(),
        requestId: v.string(),
        expectedConfigRevision: v.number(),
        operation: v.any(),
    },
    handler: async (
        ctx,
        { bearerToken, requestId, expectedConfigRevision, operation },
    ): Promise<DashboardMetadataQueueResult> => {
        const token = await resolveMcpToken(ctx, bearerToken, "read-write")
        await touchLastUsed(ctx, token, Date.now())
        return explainOperation("logs", DashboardMetadataOperation, operation, () =>
            queueMetadataJobForMcp(ctx, {
                serverId: token.serverId,
                actorId: token.createdByUserId,
                mcpTokenId: token._id,
                tokenExpiresAt: token.expiresAt,
                requestId,
                expectedConfigRevision,
                operation,
            }),
        )
    },
})

export const readLogsJob = query({
    args: { bearerToken: v.string(), jobId: v.string() },
    handler: async (ctx, { bearerToken, jobId }): Promise<DashboardMetadataJob | null> => {
        const token = await resolveMcpToken(ctx, bearerToken, "read")
        const id = ctx.db.normalizeId("dashboardMetadataJobs", jobId)
        const row = id ? await ctx.db.get(id) : null
        if (!row || row.serverId !== token.serverId) return null
        return publicDashboardMetadataJob(row)
    },
})

export const updateAnalytics = mutation({
    args: {
        bearerToken: v.string(),
        expectedRevision: v.number(),
        enabled: v.boolean(),
    },
    handler: async (ctx, { bearerToken, expectedRevision, enabled }) => {
        const token = await resolveMcpToken(ctx, bearerToken, "read-write")
        integer(expectedRevision, 0, Number.MAX_SAFE_INTEGER)
        return enqueueReadJob(ctx, token, {
            type: "manager",
            change: { family: "analytics", expectedRevision, enabled },
        })
    },
})

export const readStructure = query({
    args: { bearerToken: v.string() },
    handler: async (ctx, { bearerToken }): Promise<DashboardStructure | null> => {
        const token = await resolveMcpToken(ctx, bearerToken, "read")
        return viewStructureForActor(ctx, token.serverId, token.createdByUserId)
    },
})

export const requestStructure = mutation({
    args: { bearerToken: v.string() },
    handler: async (ctx, { bearerToken }): Promise<DashboardWorkRequestResult> => {
        const token = await resolveMcpToken(ctx, bearerToken, "read")
        await touchLastUsed(ctx, token, Date.now())
        return requestStructureForActor(ctx, token.serverId, token.createdByUserId, mcpActorName(token))
    },
})

export const previewStructure = query({
    args: { bearerToken: v.string(), base: v.any(), draft: v.any() },
    handler: async (ctx, { bearerToken, base, draft }): Promise<DashboardStructurePreview | null> => {
        const token = await resolveMcpToken(ctx, bearerToken, "read")
        return previewStructureForActor(ctx, token.serverId, token.createdByUserId, base, draft)
    },
})

export const saveStructure = mutation({
    args: { bearerToken: v.string(), base: v.any(), draft: v.any() },
    handler: async (ctx, { bearerToken, base, draft }): Promise<{ queued: boolean; requestedAt?: number }> => {
        const token = await resolveMcpToken(ctx, bearerToken, "read-write")
        await touchLastUsed(ctx, token, Date.now())
        return saveStructureForActor(
            ctx,
            token.serverId,
            token.createdByUserId,
            mcpActorName(token),
            base,
            draft,
            token,
        )
    },
})

// The change stays in Convex. The bot only checks the creator's current authority for this job. checkCreator asks without a change
type ManagerChange =
    | { family: "general"; expectedRevision: number; prefix: string; replyStyle?: "embed" | "text" }
    | { family: "analytics"; expectedRevision: number; enabled: boolean }
type StoredWork = Exclude<McpReadJobWork, { type: "manager" }> | { type: "manager"; change?: ManagerChange }

async function enqueueReadJob(ctx: MutationCtx, token: Doc<"dashboardMcpTokens">, work: StoredWork) {
    if (work.type === "messages") requireMessageReadToken(token)
    const now = Date.now()
    await touchLastUsed(ctx, token, now)
    const pending = await ctx.db
        .query("dashboardMcpReadJobs")
        .withIndex("by_work", (q) => q.eq("serverId", token.serverId).eq("state", "queued"))
        .filter((q) => q.gt(q.field("expiresAt"), now))
        .take(MCP_MAX_PENDING_READ_JOBS)
    if (pending.length >= MCP_MAX_PENDING_READ_JOBS) fail(429, "Too many reads at once. Try again in a moment")
    const expiresAt = Math.min(now + MCP_READ_JOB_EXPIRY_MS, token.expiresAt)
    const cleanupAt = now + MCP_READ_JOB_RETENTION_MS
    const id = await ctx.db.insert("dashboardMcpReadJobs", {
        serverId: token.serverId,
        mcpTokenId: token._id,
        actorId: token.createdByUserId,
        work,
        filterMode: token.channelFilterMode ?? "allowlist",
        channelIds: token.channelIds ?? [],
        state: "queued",
        createdAt: now,
        expiresAt,
        cleanupAt,
    })
    await ctx.scheduler.runAt(expiresAt, internal.dashboardMcp.expireReadJob, { id })
    // cleanupMcpTokens sweeps dashboardMcpReadJobs.by_cleanup during retention, avoiding a second scheduled mutation per read
    await ringWork(ctx)
    return { jobId: id }
}

export const requestChannelRead = mutation({
    args: { bearerToken: v.string() },
    handler: async (ctx, { bearerToken }): Promise<{ jobId: string }> => {
        const token = await resolveMcpToken(ctx, bearerToken, "read")
        return enqueueReadJob(ctx, token, {
            type: "channels",
            ...(token.readMessages === true ? {} : { catalogOnly: true }),
        })
    },
})

export const requestRoleRead = mutation({
    args: { bearerToken: v.string() },
    handler: async (ctx, { bearerToken }): Promise<{ jobId: string }> => {
        const token = await resolveMcpToken(ctx, bearerToken, "read")
        return enqueueReadJob(ctx, token, { type: "roles" })
    },
})

export const requestMessageRead = mutation({
    args: {
        bearerToken: v.string(),
        channelId: v.string(),
        limit: v.optional(v.number()),
        before: v.optional(v.string()),
    },
    handler: async (
        ctx,
        { bearerToken, channelId, limit = MCP_DEFAULT_MESSAGE_LIMIT, before },
    ): Promise<{ jobId: string }> => {
        const token = await resolveMcpToken(ctx, bearerToken, "read")
        const targetId = requireId(channelId)
        integer(limit, 1, MCP_MAX_MESSAGE_LIMIT)
        const beforeId = before !== undefined ? requireId(before) : undefined
        return enqueueReadJob(ctx, token, {
            type: "messages",
            channelId: targetId,
            limit,
            ...(beforeId !== undefined ? { before: beforeId } : {}),
        })
    },
})

type JobResult = Exclude<McpReadResult, { type: "manager" }> | { type: "manager"; save: DashboardSaveResult }

export interface McpReadJobView {
    id: string
    state: "queued" | "done" | "failed"
    result?: JobResult
    error?: string
}

export const readReadJob = query({
    args: { bearerToken: v.string(), jobId: v.string() },
    handler: async (ctx, { bearerToken, jobId }): Promise<McpReadJobView | null> => {
        const token = await resolveMcpToken(ctx, bearerToken, "read")
        const id = ctx.db.normalizeId("dashboardMcpReadJobs", jobId)
        const row = id ? await ctx.db.get(id) : null
        if (!row || row.serverId !== token.serverId || row.mcpTokenId !== token._id) return null
        return {
            id: row._id,
            state: row.state,
            ...(row.result !== undefined ? { result: row.result as JobResult } : {}),
            ...(row.error !== undefined ? { error: row.error } : {}),
        }
    },
})

export const expireReadJob = internalMutation({
    args: { id: v.id("dashboardMcpReadJobs") },
    handler: async (ctx, { id }) => {
        const row = await ctx.db.get(id)
        if (row?.state === "queued" && row.expiresAt <= Date.now())
            await ctx.db.patch(id, {
                state: "failed",
                error: "Bot did not answer this live read in time. Check that NeonFlux is online",
            })
    },
})

async function liveReadGrant(ctx: QueryCtx | MutationCtx, job: Doc<"dashboardMcpReadJobs">, now: number) {
    if (job.expiresAt <= now) return null
    const work = job.work as StoredWork
    if (work.type === "manager" && work.change) return liveGrant(ctx, job)
    const token = await ctx.db.get(job.mcpTokenId)
    return token &&
        token.revokedAt === undefined &&
        token.expiresAt > now &&
        (work.type !== "messages" || token.readMessages === true) &&
        token.serverId === job.serverId &&
        token.createdByUserId === job.actorId
        ? { userName: mcpActorName(token) }
        : null
}

export const readJobsReady = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<McpReadReadyResult> => {
        const { serverId } = decode(McpReadReadyRequest, request)
        const now = Date.now()
        const rows = await ctx.db
            .query("dashboardMcpReadJobs")
            .withIndex("by_work", (q) => q.eq("serverId", serverId).eq("state", "queued"))
            .filter((q) => q.gt(q.field("expiresAt"), now))
            .take(4)
        const jobs: McpReadReadyResult["jobs"][number][] = []
        for (const row of rows) {
            if (!(await liveReadGrant(ctx, row, now))) continue
            jobs.push({
                id: row._id,
                actorId: row.actorId,
                work: row.work.type === "manager" ? { type: "manager" } : (row.work as McpReadJobWork),
                filterMode: row.filterMode,
                channelIds: row.channelIds,
                createdAt: row.createdAt,
                expiresAt: row.expiresAt,
            })
        }
        return { jobs }
    },
})

export const answerReadJob = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<McpReadAnswerResult> => {
        const input = decode(McpReadAnswerRequest, request)
        const id = ctx.db.normalizeId("dashboardMcpReadJobs", input.jobId)
        const row = id ? await ctx.db.get(id) : null
        const now = Date.now()
        if (!row || row.serverId !== input.serverId || row.state !== "queued") return { recorded: false }
        const grant = await liveReadGrant(ctx, row, now)
        if (!grant) {
            await ctx.db.patch(row._id, { state: "failed", error: "This AI access key ended or was removed" })
            return { recorded: false }
        }
        // An older bot answers without creatorManages, and its confirmation of a manager says the same
        const manages = input.creatorManages ?? (input.ok && input.result.type === "manager" ? true : undefined)
        if (manages !== undefined) await recordCreatorCheck(ctx, row.mcpTokenId, manages)
        if (!input.ok) {
            await ctx.db.patch(row._id, { state: "failed", error: input.error })
            return { recorded: true }
        }
        const work = row.work as StoredWork
        if (input.result.type !== work.type) fail(400, "MCP answer does not match the requested work")
        if (input.result.type === "manager" && work.type === "manager") {
            if (input.result.originServerId !== row.serverId || input.result.actorId !== row.actorId)
                fail(403, "MCP manager confirmation does not match this server and the creator of the key")
            const actor = { userId: row.actorId, name: grant.userName, source: "mcp" as const }
            const change = work.change
            if (!change) {
                await ctx.db.patch(row._id, { state: "done" })
                return { recorded: true }
            }
            const save =
                change.family === "general"
                    ? await writeGeneral(ctx, row.serverId, actor, change, change.expectedRevision)
                    : await writeAnalyticsEnabled(ctx, row.serverId, actor, change.enabled, change.expectedRevision)
            await ctx.db.patch(row._id, { state: "done", result: { type: "manager", save } })
        } else {
            await ctx.db.patch(row._id, { state: "done", result: input.result })
        }
        return { recorded: true }
    },
})

export async function cleanupMcpTokens(ctx: MutationCtx, now: number) {
    const cutoff = now - MCP_RETENTION_GRACE_MS
    const expired = await ctx.db
        .query("dashboardMcpTokens")
        .withIndex("by_expiry", (q) => q.lte("expiresAt", cutoff))
        .take(MCP_CLEANUP_BATCH)
    const deleted = new Set<string>()
    for (const row of expired) {
        await ctx.db.delete(row._id)
        deleted.add(row._id)
    }
    const revoked = await ctx.db
        .query("dashboardMcpTokens")
        .withIndex("by_revoked", (q) => q.gt("revokedAt", 0).lte("revokedAt", cutoff))
        .take(MCP_CLEANUP_BATCH)
    for (const row of revoked) {
        if (deleted.has(row._id)) continue
        await ctx.db.delete(row._id)
    }
    const staleJobs = await ctx.db
        .query("dashboardMcpReadJobs")
        .withIndex("by_cleanup", (q) => q.lte("cleanupAt", now))
        .take(MCP_CLEANUP_BATCH)
    for (const row of staleJobs) await ctx.db.delete(row._id)
    return {
        more:
            expired.length === MCP_CLEANUP_BATCH ||
            revoked.length === MCP_CLEANUP_BATCH ||
            staleJobs.length === MCP_CLEANUP_BATCH,
    }
}
