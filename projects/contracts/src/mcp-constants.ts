import { DASHBOARD_CONFIGURATION_FAMILIES, type DashboardConfigurationFamily } from "./dashboard-families.ts"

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
/** When a key without an expiry ends: The last moment a date can hold */
export const MCP_NO_EXPIRY = 8_640_000_000_000_000
export const MCP_NAME_MAX_LENGTH = 64
export const MCP_MAX_FILTER_CHANNELS = 100
export const MCP_MAX_MESSAGE_LIMIT = 50
export const MCP_DEFAULT_MESSAGE_LIMIT = 20
export const MCP_READ_JOB_EXPIRY_MS = 30_000
/** What a client reads once the bot found that a key's creator no longer manages the server */
export const MCP_CREATOR_REFUSED =
    "The creator of this AI access key no longer manages this server. Someone who manages it has to create a new key under AI access in the Dashboard"

/**
 * Configuration families blocked over MCP. Currently empty so every dashboard configuration family
 * can be managed over MCP while live Fluxer permission checks, revision fencing and DEFCON guards still apply
 */
export const MCP_BLOCKED_FAMILIES = [] as const satisfies readonly DashboardConfigurationFamily[]

export type McpBlockedFamily = (typeof MCP_BLOCKED_FAMILIES)[number]
export type McpAllowedFamily = DashboardConfigurationFamily

export const MCP_ALLOWED_FAMILIES: readonly McpAllowedFamily[] = [...DASHBOARD_CONFIGURATION_FAMILIES]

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
    /** MCP_NO_EXPIRY for a key without an expiry */
    readonly expiresAt: number
    readonly lastUsedAt?: number
    readonly revokedAt?: number
    /** Present while every request with the key is refused, because its creator no longer manages the server */
    readonly creatorManages?: false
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
