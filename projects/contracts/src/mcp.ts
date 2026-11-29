import { DashboardConfigurationFamily } from "./dashboard.ts"

/** Prefix for every scoped per-server NeonFlux MCP bearer token */
export const MCP_TOKEN_PREFIX = "nf_mcp_"
export const MCP_TOKEN_SCOPES = ["read", "read-write"] as const
export type McpTokenScope = (typeof MCP_TOKEN_SCOPES)[number]

export const MCP_MAX_TOKENS_PER_SERVER = 10
export const MCP_DEFAULT_TTL_DAYS = 30
export const MCP_MIN_TTL_DAYS = 1
export const MCP_MAX_TTL_DAYS = 90
export const MCP_NAME_MAX_LENGTH = 64

/**
 * Security-sensitive configuration families that MCP tokens can never read or modify,
 * preventing untrusted chat input or prompt injection from disabling anti-nuke, staff rights,
 * lockdowns, jail controls, moderation policies or security alerts
 */
export const MCP_BLOCKED_FAMILIES = [
    "antinuke",
    "rights",
    "lockdown",
    "jail",
    "moderation",
    "alerts",
] as const satisfies readonly DashboardConfigurationFamily[]

export type McpBlockedFamily = (typeof MCP_BLOCKED_FAMILIES)[number]
export type McpAllowedFamily = Exclude<DashboardConfigurationFamily, McpBlockedFamily>

const blockedFamilySet = new Set<string>(MCP_BLOCKED_FAMILIES)

export const MCP_ALLOWED_FAMILIES: readonly McpAllowedFamily[] = DashboardConfigurationFamily.literals.filter(
    (family): family is McpAllowedFamily => !blockedFamilySet.has(family),
)

const allowedFamilySet = new Set<string>(MCP_ALLOWED_FAMILIES)

export function isMcpBlockedFamily(family: string): family is McpBlockedFamily {
    return blockedFamilySet.has(family)
}

export function isMcpAllowedFamily(family: string): family is McpAllowedFamily {
    return allowedFamilySet.has(family)
}

export interface McpTokenSummary {
    readonly id: string
    readonly name: string
    readonly tokenPrefix: string
    readonly scope: McpTokenScope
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
