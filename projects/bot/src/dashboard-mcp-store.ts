import { McpReadAnswerResult, McpReadReadyResult, type McpReadResult } from "@neonflux/contracts/mcp"
import { Effect, Schema } from "effect"
import { createBackendRequest } from "./backend-http.ts"
import type { BackendConfig } from "./config.ts"

export type DashboardMcpAnswer =
    { ok: true; creatorManages: true; result: McpReadResult } | { ok: false; creatorManages?: boolean; error: string }

/** Backend client for live MCP channel and message read jobs */
export function createDashboardMcpStore(backend: BackendConfig) {
    const request = createBackendRequest(backend)
    return {
        ready: (serverId: string) =>
            request("/dashboard-mcp/read-ready", { serverId }).pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(McpReadReadyResult)),
            ),
        answer: (serverId: string, jobId: string, answer: DashboardMcpAnswer) =>
            request("/dashboard-mcp/read-answer", { serverId, jobId, ...answer }).pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(McpReadAnswerResult)),
            ),
    }
}

export type DashboardMcpStore = ReturnType<typeof createDashboardMcpStore>
