import { EmbedLimits, MessageLimits } from "@neontechspace/fluxerly/core"
import { Schema } from "effect"
import { Id, Ids, Int, List, Millis, Str } from "./common.ts"
import { MCP_MAX_FILTER_CHANNELS, MCP_MAX_MESSAGE_LIMIT } from "./mcp-constants.ts"

export {
    MCP_ALLOWED_FAMILIES,
    MCP_BLOCKED_FAMILIES,
    MCP_CHANNEL_FILTER_MODES,
    MCP_CREATOR_REFUSED,
    MCP_DEFAULT_MESSAGE_LIMIT,
    MCP_DEFAULT_TTL_DAYS,
    MCP_MAX_FILTER_CHANNELS,
    MCP_MAX_MESSAGE_LIMIT,
    MCP_MAX_TOKENS_PER_SERVER,
    MCP_MAX_TTL_DAYS,
    MCP_MIN_TTL_DAYS,
    MCP_NAME_MAX_LENGTH,
    MCP_NO_EXPIRY,
    MCP_READ_JOB_EXPIRY_MS,
    MCP_TOKEN_PREFIX,
    MCP_TOKEN_SCOPES,
    isMcpAllowedFamily,
    isMcpBlockedFamily,
    mcpChannelAllowed,
    type DashboardMcpView,
    type McpAllowedFamily,
    type McpBlockedFamily,
    type McpChannelFilterMode,
    type McpTokenCreateResult,
    type McpTokenScope,
    type McpTokenSummary,
} from "./mcp-constants.ts"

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

// Every job reads the key's creator first. creatorManages is whether they still manage the server, left out when Fluxer did not say
export const McpReadAnswerRequest = Schema.Union([
    Schema.Struct({
        serverId: Id,
        jobId: Str(128),
        ok: Schema.Literal(true),
        creatorManages: Schema.optionalKey(Schema.Literal(true)),
        result: McpReadResult,
    }),
    Schema.Struct({
        serverId: Id,
        jobId: Str(128),
        ok: Schema.Literal(false),
        creatorManages: Schema.optionalKey(Schema.Boolean),
        error: Str(500),
    }),
])
export type McpReadAnswerRequest = typeof McpReadAnswerRequest.Type

export const McpReadAnswerResult = Schema.Struct({ recorded: Schema.Boolean })
export type McpReadAnswerResult = typeof McpReadAnswerResult.Type
