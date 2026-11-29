import {
    MCP_ALLOWED_FAMILIES,
    MCP_BLOCKED_FAMILIES,
    MCP_TOKEN_PREFIX,
    isMcpBlockedFamily,
} from "@neonflux/contracts/mcp"
import type { DashboardConfigurationJob } from "@neonflux/contracts/dashboard"
import type {
    DashboardAuditEntry,
    DashboardConfigurationQueueResult,
    DashboardConfigurationSnapshot,
    DashboardGeneralView,
    DashboardRolesView,
    DashboardSaveResult,
    DashboardSetupCheck,
    McpBackupPlanSummary,
    McpOverviewResult,
} from "@neonflux/backend/dashboard-contracts"
import { dashboardApi } from "../dashboard-api.ts"
import { securityHeaderContext, webRuntime } from "./auth-runtime.ts"
import {
    clientIpKey,
    createSlidingWindowRateLimiter,
    hashRateLimitKey,
    type RateLimiter,
    type TrustProxyMode,
} from "./rate-limit.ts"
import { apiSecurityHeaders } from "./security-headers.ts"

const MCP_PROTOCOL_VERSION = "2025-03-26"
const MAX_BODY_BYTES = 128 * 1024
const MAX_WAIT_MS = 8000
const DEFAULT_WAIT_MS = 5000
const POLL_INTERVAL_MS = 500
const TOKEN_FORMAT = new RegExp(`^${MCP_TOKEN_PREFIX}[a-f0-9]{64}$`)

const ipLimiter = createSlidingWindowRateLimiter({ limit: 60, windowMs: 60_000 })
const tokenLimiter = createSlidingWindowRateLimiter({ limit: 120, windowMs: 60_000 })

export interface McpBackendClient {
    readOverview(bearerToken: string): Promise<McpOverviewResult>
    readHealth(bearerToken: string): Promise<DashboardSetupCheck | null>
    requestHealth(bearerToken: string): Promise<{ requested: boolean; state: string }>
    readConfig(
        bearerToken: string,
        family: string,
        cursors?: Record<string, string>,
    ): Promise<DashboardConfigurationSnapshot | DashboardGeneralView | DashboardRolesView>
    readAuditLog(
        bearerToken: string,
        options: { feature?: string; limit?: number },
    ): Promise<{ serverId: string; entries: DashboardAuditEntry[] }>
    readBackups(bearerToken: string): Promise<{ serverId: string; plans: McpBackupPlanSummary[] }>
    readJob(bearerToken: string, jobId: string): Promise<DashboardConfigurationJob | null>
    updateGeneral(
        bearerToken: string,
        input: { expectedRevision: number; prefix: string; replyStyle?: "embed" | "text" },
    ): Promise<DashboardSaveResult>
    queueConfig(
        bearerToken: string,
        input: { family: string; requestId: string; expectedConfigRevision: number; operation: unknown },
    ): Promise<DashboardConfigurationQueueResult>
}

interface McpToolDefinition {
    name: string
    description: string
    inputSchema: Record<string, unknown>
    annotations: {
        readOnlyHint: boolean
        destructiveHint: boolean
        idempotentHint: boolean
        openWorldHint: boolean
    }
}

export const MCP_TOOLS: readonly McpToolDefinition[] = [
    {
        name: "neonflux_get_overview",
        description:
            "Read the server overview: feature setup states (on, setup, off), general settings, token scope, and the lists of allowed and blocked configuration families",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
        name: "neonflux_get_health",
        description:
            "Read the latest NeonFlux permission and safety check (!health). Set refresh to true to ask the bot for a fresh check (rate-limited to once every 10 seconds)",
        inputSchema: {
            type: "object",
            properties: {
                refresh: { type: "boolean", description: "Ask the bot to run a fresh Fluxer permission check" },
            },
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
        name: "neonflux_list_families",
        description:
            "List every configuration family accessible over MCP and every security-sensitive family blocked over MCP",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
        name: "neonflux_read_config",
        description:
            "Read the live configuration snapshot, revision number, and recent jobs for general, roles, or any MCP-allowed configuration family. Always read before writing to obtain the current revision",
        inputSchema: {
            type: "object",
            properties: {
                family: {
                    type: "string",
                    description: `One of "general", "roles", or an allowed family: ${MCP_ALLOWED_FAMILIES.join(", ")}`,
                },
                cursors: {
                    type: "object",
                    description: "Optional pagination cursors returned by a previous read",
                    additionalProperties: { type: "string" },
                },
            },
            required: ["family"],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
        name: "neonflux_get_audit_log",
        description:
            "Read recent dashboard and bot audit log entries for this server (newest first, up to 25 entries). Private moderation case views are excluded",
        inputSchema: {
            type: "object",
            properties: {
                feature: { type: "string", description: "Optional feature filter, such as leveling or suggestions" },
                limit: {
                    type: "integer",
                    minimum: 1,
                    maximum: 25,
                    description: "Number of entries to return (1 to 25)",
                },
            },
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
        name: "neonflux_list_backups",
        description: "List recent backup restore plan metadata for this server (read-only)",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
        name: "neonflux_get_job_status",
        description: "Check the state (queued, applied, failed, conflict) of a queued configuration job by its jobId",
        inputSchema: {
            type: "object",
            properties: {
                jobId: { type: "string", description: "Job ID returned by neonflux_apply_config" },
            },
            required: ["jobId"],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
        name: "neonflux_update_general",
        description:
            "Update the server command prefix and optional reply style (embed or text). Requires a read-write MCP token and the current revision from neonflux_read_config",
        inputSchema: {
            type: "object",
            properties: {
                expectedRevision: { type: "integer", minimum: 0, description: "Current general settings revision" },
                prefix: { type: "string", description: "Command prefix, such as !" },
                replyStyle: { type: "string", enum: ["embed", "text"], description: "Optional reply format" },
            },
            required: ["expectedRevision", "prefix"],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
        name: "neonflux_apply_config",
        description:
            "Queue a validated, revision-checked configuration operation for any MCP-allowed family. Security families (antinuke, rights, lockdown, jail, moderation, alerts) are always blocked. Requires a read-write MCP token",
        inputSchema: {
            type: "object",
            properties: {
                family: {
                    type: "string",
                    description: `Target configuration family (${MCP_ALLOWED_FAMILIES.join(", ")})`,
                },
                expectedConfigRevision: {
                    type: "integer",
                    minimum: 0,
                    description: "Current configRevision read from neonflux_read_config",
                },
                operation: {
                    type: "object",
                    description: "Typed operation payload for the target configuration family",
                },
                requestId: {
                    type: "string",
                    description: "Optional lowercase UUID v4 for idempotent retries",
                },
                waitMs: {
                    type: "integer",
                    minimum: 0,
                    maximum: MAX_WAIT_MS,
                    description:
                        "Milliseconds to wait for the bot to apply the queued change (0 to 8000, default 5000)",
                },
            },
            required: ["family", "expectedConfigRevision", "operation"],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
]

interface JsonRpcRequest {
    jsonrpc: "2.0"
    id?: string | number | null
    method: string
    params?: unknown
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return value !== null && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined
}

function extractConvexError(error: unknown): { status?: number; message: string } {
    const data = asRecord(asRecord(error)?.data)
    if (data && typeof data.error === "string") {
        const status = typeof data.status === "number" ? data.status : undefined
        return { ...(status !== undefined ? { status } : {}), message: data.error }
    }
    if (error instanceof Error && error.message) {
        // Avoid leaking raw Convex stack frames to external MCP clients
        const line = error.message.split("\n")[0] ?? "Request failed"
        const match = /Uncaught ConvexError: (\{.*\})/.exec(line)
        if (match?.[1]) {
            try {
                const parsed = asRecord(JSON.parse(match[1]))
                if (parsed && typeof parsed.error === "string") {
                    const status = typeof parsed.status === "number" ? parsed.status : undefined
                    return { ...(status !== undefined ? { status } : {}), message: parsed.error }
                }
            } catch {
                // Fall through to generic error
            }
        }
        return { message: "Backend request failed" }
    }
    return { message: "Request failed" }
}

function jsonRpcSuccess(id: string | number | null, result: unknown, headers: Record<string, string>): Response {
    return Response.json({ jsonrpc: "2.0", id, result }, { status: 200, headers })
}

function jsonRpcError(
    id: string | number | null,
    code: number,
    message: string,
    status: number,
    headers: Record<string, string>,
): Response {
    return Response.json({ jsonrpc: "2.0", id, error: { code, message } }, { status, headers })
}

function toolResult(data: unknown, isError = false) {
    return {
        content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }],
        ...(typeof data === "object" && data !== null && !isError ? { structuredContent: data } : {}),
        ...(isError ? { isError: true } : {}),
    }
}

async function readBoundedText(request: Request, maxBytes: number): Promise<string | null> {
    const declared = Number(request.headers.get("content-length") ?? "0")
    if (Number.isFinite(declared) && declared > maxBytes) return null
    if (!request.body) return ""
    const reader = request.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > maxBytes) {
            await reader.cancel().catch(() => {})
            return null
        }
        chunks.push(value)
    }
    const merged = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
        merged.set(chunk, offset)
        offset += chunk.byteLength
    }
    return new TextDecoder().decode(merged)
}

function parseBearerToken(request: Request): string | undefined {
    const header = request.headers.get("authorization")
    if (!header) return undefined
    const match = /^Bearer\s+(\S+)$/i.exec(header.trim())
    const token = match?.[1]
    return token && TOKEN_FORMAT.test(token) ? token : undefined
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function invokeTool(
    backend: McpBackendClient,
    bearerToken: string,
    name: string,
    rawArgs: unknown,
    sleep: (ms: number) => Promise<void>,
): Promise<unknown> {
    const args = rawArgs === undefined ? {} : asRecord(rawArgs)
    if (!args) throw { status: 400, message: "Tool arguments must be a JSON object" }

    switch (name) {
        case "neonflux_get_overview":
            return backend.readOverview(bearerToken)

        case "neonflux_get_health": {
            const refresh = args.refresh === true
            const trigger = refresh ? await backend.requestHealth(bearerToken) : undefined
            const health = await backend.readHealth(bearerToken)
            return { ...(trigger ? { refresh: trigger } : {}), health }
        }

        case "neonflux_list_families":
            return {
                allowedFamilies: MCP_ALLOWED_FAMILIES,
                readOnlySpecialFamilies: ["general", "roles"],
                blockedFamilies: MCP_BLOCKED_FAMILIES,
                note: "Blocked families manage security boundaries and require the web dashboard or chat commands",
            }

        case "neonflux_read_config": {
            if (typeof args.family !== "string" || !args.family.trim())
                throw { status: 400, message: "family must be a non-empty string" }
            const family = args.family.trim()
            if (isMcpBlockedFamily(family))
                throw {
                    status: 403,
                    message: `The ${family} family is blocked over MCP (${MCP_BLOCKED_FAMILIES.join(", ")} require the dashboard or chat)`,
                }
            const cursors = asRecord(args.cursors) as Record<string, string> | undefined
            return backend.readConfig(bearerToken, family, cursors)
        }

        case "neonflux_get_audit_log": {
            const feature = typeof args.feature === "string" ? args.feature.trim() : undefined
            const limit = typeof args.limit === "number" ? args.limit : undefined
            return backend.readAuditLog(bearerToken, {
                ...(feature ? { feature } : {}),
                ...(limit !== undefined ? { limit } : {}),
            })
        }

        case "neonflux_list_backups":
            return backend.readBackups(bearerToken)

        case "neonflux_get_job_status": {
            if (typeof args.jobId !== "string" || !args.jobId.trim())
                throw { status: 400, message: "jobId must be a non-empty string" }
            const job = await backend.readJob(bearerToken, args.jobId.trim())
            return { found: job !== null, job }
        }

        case "neonflux_update_general": {
            if (typeof args.expectedRevision !== "number" || !Number.isSafeInteger(args.expectedRevision))
                throw { status: 400, message: "expectedRevision must be an integer" }
            if (typeof args.prefix !== "string") throw { status: 400, message: "prefix must be a string" }
            const replyStyle = args.replyStyle === "embed" || args.replyStyle === "text" ? args.replyStyle : undefined
            if (args.replyStyle !== undefined && !replyStyle)
                throw { status: 400, message: 'replyStyle must be "embed" or "text"' }
            return backend.updateGeneral(bearerToken, {
                expectedRevision: args.expectedRevision,
                prefix: args.prefix,
                ...(replyStyle ? { replyStyle } : {}),
            })
        }

        case "neonflux_apply_config": {
            if (typeof args.family !== "string" || !args.family.trim())
                throw { status: 400, message: "family must be a non-empty string" }
            const family = args.family.trim()
            if (isMcpBlockedFamily(family))
                throw {
                    status: 403,
                    message: `The ${family} family is blocked over MCP (${MCP_BLOCKED_FAMILIES.join(", ")} require the dashboard or chat)`,
                }
            if (typeof args.expectedConfigRevision !== "number" || !Number.isSafeInteger(args.expectedConfigRevision))
                throw { status: 400, message: "expectedConfigRevision must be an integer" }
            if (!asRecord(args.operation)) throw { status: 400, message: "operation must be a JSON object" }
            const requestId =
                typeof args.requestId === "string" && args.requestId.trim()
                    ? args.requestId.trim()
                    : crypto.randomUUID()
            const waitMs =
                typeof args.waitMs === "number" && Number.isFinite(args.waitMs)
                    ? Math.max(0, Math.min(MAX_WAIT_MS, Math.floor(args.waitMs)))
                    : DEFAULT_WAIT_MS
            const queued = await backend.queueConfig(bearerToken, {
                family,
                requestId,
                expectedConfigRevision: args.expectedConfigRevision,
                operation: args.operation,
            })
            if (!queued.queued || !queued.jobId || waitMs === 0) return queued
            const deadline = Date.now() + waitMs
            let latest: DashboardConfigurationJob | null = null
            while (Date.now() < deadline) {
                await sleep(Math.min(POLL_INTERVAL_MS, Math.max(50, deadline - Date.now())))
                latest = await backend.readJob(bearerToken, queued.jobId)
                if (latest && latest.state !== "queued") break
            }
            return { ...queued, ...(latest ? { job: latest } : {}) }
        }

        default:
            return undefined
    }
}

export interface McpHandlerDeps {
    origin: string
    trustProxy: TrustProxyMode
    backend: McpBackendClient
    now?: () => number
    sleep?: (ms: number) => Promise<void>
    rateLimiters?: { ip: RateLimiter; token: RateLimiter }
}

/** Creates a stateless Streamable HTTP MCP handler for POST, GET, and DELETE on /api/mcp */
export function createMcpHandler(deps: McpHandlerDeps) {
    const now = deps.now ?? Date.now
    const sleep = deps.sleep ?? delay
    const limiters = deps.rateLimiters ?? { ip: ipLimiter, token: tokenLimiter }
    const baseHeaders = () => apiSecurityHeaders(deps.origin)

    return {
        async handle(request: Request): Promise<Response> {
            const headers = baseHeaders()
            if (request.method === "GET") {
                return new Response(null, { status: 405, headers: { ...headers, Allow: "POST, DELETE" } })
            }
            if (request.method === "DELETE") {
                return new Response(null, { status: 204, headers })
            }
            if (request.method !== "POST") {
                return new Response(null, { status: 405, headers: { ...headers, Allow: "POST, DELETE" } })
            }

            const ip = clientIpKey(request, deps.trustProxy)
            if (ip) {
                const check = limiters.ip.check(ip, now())
                if (!check.allowed) {
                    return Response.json(
                        { error: "Too many MCP requests" },
                        { status: 429, headers: { ...headers, "Retry-After": String(check.retryAfterSeconds) } },
                    )
                }
            }

            const bearerToken = parseBearerToken(request)
            if (!bearerToken) {
                return Response.json(
                    { error: "Missing or invalid Bearer MCP token" },
                    { status: 401, headers: { ...headers, "WWW-Authenticate": 'Bearer realm="NeonFlux MCP"' } },
                )
            }

            const tokenKey = await hashRateLimitKey(bearerToken)
            const tokenCheck = limiters.token.check(tokenKey, now())
            if (!tokenCheck.allowed) {
                return Response.json(
                    { error: "MCP token rate limit exceeded" },
                    { status: 429, headers: { ...headers, "Retry-After": String(tokenCheck.retryAfterSeconds) } },
                )
            }

            const contentType = request.headers.get("content-type")?.toLowerCase() ?? ""
            if (!contentType.includes("application/json")) {
                return jsonRpcError(null, -32600, "Content-Type must be application/json", 415, headers)
            }

            const rawBody = await readBoundedText(request, MAX_BODY_BYTES)
            if (rawBody === null) {
                return jsonRpcError(null, -32600, "Request body exceeds 128 KiB limit", 413, headers)
            }

            let parsed: unknown
            try {
                parsed = JSON.parse(rawBody)
            } catch {
                return jsonRpcError(null, -32700, "Invalid JSON payload", 400, headers)
            }

            const rpc = asRecord(parsed) as JsonRpcRequest | undefined
            if (!rpc || rpc.jsonrpc !== "2.0" || typeof rpc.method !== "string") {
                return jsonRpcError(null, -32600, "Invalid JSON-RPC 2.0 request", 400, headers)
            }

            // Notifications carry no id and receive 202 Accepted with no body
            if (rpc.id === undefined) {
                return new Response(null, { status: 202, headers })
            }
            const id = typeof rpc.id === "string" || typeof rpc.id === "number" || rpc.id === null ? rpc.id : null

            if (rpc.method === "initialize") {
                // Validate the token up front so invalid or revoked tokens fail immediately on connect
                try {
                    await deps.backend.readOverview(bearerToken)
                } catch (error) {
                    const detail = extractConvexError(error)
                    if (detail.status === 401 || detail.status === 403) {
                        return Response.json(
                            { error: detail.message },
                            {
                                status: detail.status,
                                headers: { ...headers, "WWW-Authenticate": 'Bearer realm="NeonFlux MCP"' },
                            },
                        )
                    }
                    return jsonRpcError(id, -32603, detail.message, 500, headers)
                }
                return jsonRpcSuccess(
                    id,
                    {
                        protocolVersion: MCP_PROTOCOL_VERSION,
                        capabilities: { tools: {} },
                        serverInfo: { name: "neonflux-mcp", version: "1.0.0" },
                        instructions:
                            "Always call neonflux_get_overview or neonflux_read_config before writing so you pass the latest revision. Security-sensitive families (antinuke, rights, lockdown, jail, moderation, alerts) are blocked over MCP",
                    },
                    headers,
                )
            }

            if (rpc.method === "ping") {
                return jsonRpcSuccess(id, {}, headers)
            }

            if (rpc.method === "tools/list") {
                return jsonRpcSuccess(id, { tools: MCP_TOOLS }, headers)
            }

            if (rpc.method === "tools/call") {
                const params = asRecord(rpc.params)
                const toolName = typeof params?.name === "string" ? params.name : ""
                if (!toolName || !MCP_TOOLS.some((tool) => tool.name === toolName)) {
                    return jsonRpcError(id, -32602, `Unknown tool: ${toolName || "(empty)"}`, 200, headers)
                }
                try {
                    const data = await invokeTool(deps.backend, bearerToken, toolName, params?.arguments, sleep)
                    return jsonRpcSuccess(id, toolResult(data), headers)
                } catch (error) {
                    const detail =
                        asRecord(error)?.message && typeof asRecord(error)?.message === "string"
                            ? {
                                  status:
                                      typeof asRecord(error)?.status === "number"
                                          ? (asRecord(error)!.status as number)
                                          : undefined,
                                  message: asRecord(error)!.message as string,
                              }
                            : extractConvexError(error)
                    if (detail.status === 401) {
                        return Response.json(
                            { error: detail.message },
                            { status: 401, headers: { ...headers, "WWW-Authenticate": 'Bearer realm="NeonFlux MCP"' } },
                        )
                    }
                    return jsonRpcSuccess(id, toolResult(detail.message, true), headers)
                }
            }

            return jsonRpcError(id, -32601, `Method not found: ${rpc.method}`, 200, headers)
        },
    }
}

export async function mcpRoute(request: Request): Promise<Response> {
    let current: Awaited<ReturnType<typeof webRuntime>>
    try {
        current = await webRuntime()
    } catch {
        const origin = securityHeaderContext().websiteUrl ?? request.url
        return Response.json(
            { error: "NeonFlux MCP endpoint is not configured" },
            { status: 503, headers: apiSecurityHeaders(origin) },
        )
    }
    const { client, settings, deployment } = current
    const backend: McpBackendClient = {
        readOverview: (bearerToken) => client.query(dashboardApi.mcpReadOverview, { bearerToken }),
        readHealth: (bearerToken) => client.query(dashboardApi.mcpReadHealth, { bearerToken }),
        requestHealth: (bearerToken) => client.mutation(dashboardApi.mcpRequestHealth, { bearerToken }),
        readConfig: (bearerToken, family, cursors) =>
            client.query(dashboardApi.mcpReadConfig, {
                bearerToken,
                family,
                ...(cursors ? { cursors } : {}),
            }),
        readAuditLog: (bearerToken, options) => client.query(dashboardApi.mcpReadAuditLog, { bearerToken, ...options }),
        readBackups: (bearerToken) => client.query(dashboardApi.mcpReadBackups, { bearerToken }),
        readJob: (bearerToken, jobId) => client.query(dashboardApi.mcpReadJob, { bearerToken, jobId }),
        updateGeneral: (bearerToken, input) =>
            client.mutation(dashboardApi.mcpUpdateGeneral, { bearerToken, ...input }),
        queueConfig: (bearerToken, input) => client.mutation(dashboardApi.mcpQueueConfig, { bearerToken, ...input }),
    }
    return createMcpHandler({
        origin: deployment.websiteUrl,
        trustProxy: settings.trustProxy,
        backend,
    }).handle(request)
}
