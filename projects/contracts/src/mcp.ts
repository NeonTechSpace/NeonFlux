import { EmbedLimits, MessageLimits } from "@neontechspace/fluxerly/core"
import { Schema } from "effect"
import { Id, Ids, Int, List, Millis, Str } from "./common.ts"
import { DashboardConfigurationFamily } from "./dashboard.ts"

/** Prefix for every scoped per-server NeonFlux MCP bearer token */
export const MCP_TOKEN_PREFIX = "nf_mcp_"
export const MCP_TOKEN_SCOPES = ["read", "read-write"] as const
export type McpTokenScope = (typeof MCP_TOKEN_SCOPES)[number]

export const MCP_CHANNEL_FILTER_MODES = ["allowlist", "denylist"] as const
export type McpChannelFilterMode = (typeof MCP_CHANNEL_FILTER_MODES)[number]

export const MCP_MAX_TOKENS_PER_SERVER = 10
export const MCP_DEFAULT_TTL_DAYS = 30
export const MCP_MIN_TTL_DAYS = 1
export const MCP_MAX_TTL_DAYS = 90
export const MCP_NAME_MAX_LENGTH = 64
export const MCP_MAX_FILTER_CHANNELS = 100
export const MCP_MAX_MESSAGE_LIMIT = 50
export const MCP_DEFAULT_MESSAGE_LIMIT = 20
export const MCP_READ_JOB_EXPIRY_MS = 30_000

/**
 * Configuration families blocked over MCP. Currently empty so every dashboard configuration family
 * can be managed over MCP while live Fluxer permission checks, revision fencing and DEFCON guards still apply
 */
export const MCP_BLOCKED_FAMILIES = [] as const satisfies readonly DashboardConfigurationFamily[]

export type McpBlockedFamily = (typeof MCP_BLOCKED_FAMILIES)[number]
export type McpAllowedFamily = DashboardConfigurationFamily

export const MCP_ALLOWED_FAMILIES: readonly McpAllowedFamily[] = [...DashboardConfigurationFamily.literals]

const blockedFamilySet = new Set<string>(MCP_BLOCKED_FAMILIES)
const allowedFamilySet = new Set<string>(MCP_ALLOWED_FAMILIES)

export function isMcpBlockedFamily(family: string): family is McpBlockedFamily {
    return blockedFamilySet.has(family)
}

export function isMcpAllowedFamily(family: string): family is McpAllowedFamily {
    return allowedFamilySet.has(family)
}

/**
 * Evaluates a token's channel filter against a channel and its optional parent channel or category IDs.
 * An empty filter list allows every channel both the bot and the token creator can read
 */
export function mcpChannelAllowed(
    mode: McpChannelFilterMode,
    filterIds: readonly string[],
    candidateIds: readonly (string | null | undefined)[],
): boolean {
    if (filterIds.length === 0) return true
    const matched = candidateIds.some((id) => typeof id === "string" && filterIds.includes(id))
    return mode === "allowlist" ? matched : !matched
}

export interface McpTokenSummary {
    readonly id: string
    readonly name: string
    readonly tokenPrefix: string
    readonly scope: McpTokenScope
    readonly readMessages: boolean
    readonly channelFilterMode: McpChannelFilterMode
    readonly channelIds: readonly string[]
    readonly createdByUserId: string
    readonly createdByUserName: string
    readonly createdAt: number
    readonly expiresAt: number
    readonly lastUsedAt?: number
    readonly revokedAt?: number
}

export interface McpTokenCreateResult {
    readonly token: string
    readonly record: McpTokenSummary
}

export interface DashboardMcpView {
    readonly serverId: string
    readonly tokens: McpTokenSummary[]
    readonly allowedFamilies: readonly McpAllowedFamily[]
    readonly blockedFamilies: readonly McpBlockedFamily[]
}

// --- Bot-backed live channel, role & message reading contracts ---

export const McpChannelFilterModeSchema = Schema.Literals(["allowlist", "denylist"])

export const McpReadJobWork = Schema.Union([
    Schema.Struct({ type: Schema.Literal("manager") }),
    Schema.Struct({
        type: Schema.Literal("channels"),
        catalogOnly: Schema.optionalKey(Schema.Boolean),
    }),
    Schema.Struct({ type: Schema.Literal("roles") }),
    Schema.Struct({
        type: Schema.Literal("messages"),
        channelId: Id,
        limit: Int(1, MCP_MAX_MESSAGE_LIMIT),
        before: Schema.optionalKey(Id),
    }),
])
export type McpReadJobWork = typeof McpReadJobWork.Type

export const McpReadChannel = Schema.Struct({
    id: Id,
    type: Schema.Literals(["category", "text", "voice", "stage", "announcement", "forum", "media", "link"]),
    name: Str(100),
    parentId: Schema.NullOr(Id),
    topic: Schema.optionalKey(Str(300)),
})
export type McpReadChannel = typeof McpReadChannel.Type

export const McpReadRole = Schema.Struct({
    id: Id,
    name: Str(100),
    position: Int(0, 10000),
    color: Int(0, EmbedLimits.colorMax),
    hoist: Schema.Boolean,
    managed: Schema.Boolean,
    mentionable: Schema.Boolean,
})
export type McpReadRole = typeof McpReadRole.Type

export const McpReadThread = Schema.Struct({
    id: Id,
    parentId: Id,
    name: Str(100),
    archived: Schema.Boolean,
    private: Schema.Boolean,
})
export type McpReadThread = typeof McpReadThread.Type

export const McpReadEmbedSummary = Schema.Struct({
    title: Schema.optionalKey(Str(EmbedLimits.title)),
    description: Schema.optionalKey(Str(500)),
})

export const McpReadMessage = Schema.Struct({
    id: Id,
    channelId: Id,
    authorId: Id,
    authorName: Str(100),
    authorBot: Schema.Boolean,
    content: Str(MessageLimits.content),
    createdAt: Str(64),
    editedAt: Schema.optionalKey(Str(64)),
    replyToId: Schema.optionalKey(Id),
    attachmentCount: Int(0, 100),
    embedCount: Int(0, 50),
    embeds: Schema.optionalKey(List(McpReadEmbedSummary, 5)),
})
export type McpReadMessage = typeof McpReadMessage.Type

export const McpReadResult = Schema.Union([
    Schema.Struct({
        type: Schema.Literal("manager"),
        originServerId: Id,
        actorId: Id,
        managerAuthorized: Schema.Literal(true),
    }),
    Schema.Struct({
        type: Schema.Literal("channels"),
        channels: List(McpReadChannel, 500),
        threads: List(McpReadThread, 200),
        threadsTruncated: Schema.Boolean,
    }),
    Schema.Struct({
        type: Schema.Literal("roles"),
        roles: List(McpReadRole, 500),
    }),
    Schema.Struct({
        type: Schema.Literal("messages"),
        channelId: Id,
        channelName: Str(100),
        messages: List(McpReadMessage, MCP_MAX_MESSAGE_LIMIT),
        hasMore: Schema.Boolean,
    }),
])
export type McpReadResult = typeof McpReadResult.Type

export const McpReadReadyRequest = Schema.Struct({ serverId: Id })

export const McpReadReadyJob = Schema.Struct({
    id: Str(128),
    actorId: Id,
    work: McpReadJobWork,
    filterMode: McpChannelFilterModeSchema,
    channelIds: Ids(MCP_MAX_FILTER_CHANNELS),
    createdAt: Millis,
    expiresAt: Millis,
})
export type McpReadReadyJob = typeof McpReadReadyJob.Type

export const McpReadReadyResult = Schema.Struct({ jobs: List(McpReadReadyJob, 4) })
export type McpReadReadyResult = typeof McpReadReadyResult.Type

export const McpReadAnswerRequest = Schema.Union([
    Schema.Struct({
        serverId: Id,
        jobId: Str(128),
        ok: Schema.Literal(true),
        result: McpReadResult,
    }),
    Schema.Struct({
        serverId: Id,
        jobId: Str(128),
        ok: Schema.Literal(false),
        error: Str(500),
    }),
])
export type McpReadAnswerRequest = typeof McpReadAnswerRequest.Type

export const McpReadAnswerResult = Schema.Struct({ recorded: Schema.Boolean })
export type McpReadAnswerResult = typeof McpReadAnswerResult.Type
