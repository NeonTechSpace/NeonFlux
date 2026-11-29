import assert from "node:assert/strict"
import { test } from "node:test"
import { MCP_ALLOWED_FAMILIES, MCP_BLOCKED_FAMILIES, MCP_TOKEN_PREFIX } from "@neonflux/contracts/mcp"
import { createMcpHandler, MCP_TOOLS, type McpBackendClient } from "../src/server/mcp.ts"
import { createSlidingWindowRateLimiter } from "../src/server/rate-limit.ts"

const VALID_TOKEN = `${MCP_TOKEN_PREFIX}${"a".repeat(64)}`

function fakeBackend(overrides: Partial<McpBackendClient> = {}): McpBackendClient {
    return {
        readOverview: async () => ({
            serverId: "10",
            tokenName: "T3 Code",
            scope: "read-write",
            general: { serverId: "10", prefix: "!", replyStyle: "embed", revision: 2 },
            sections: [{ id: "leveling", state: "on" }],
            allowedFamilies: MCP_ALLOWED_FAMILIES,
            blockedFamilies: MCP_BLOCKED_FAMILIES,
        }),
        readHealth: async () => ({
            serverId: "10",
            state: "done",
            requestedAt: 1000,
            checkedAt: 1200,
            problems: [],
        }),
        requestHealth: async () => ({ requested: true, state: "queued" }),
        readConfig: async (_token, family) => ({
            serverId: "10",
            prefix: "!",
            replyStyle: "embed",
            revision: family === "general" ? 2 : 0,
        }),
        readAuditLog: async () => ({ serverId: "10", entries: [] }),
        readBackups: async () => ({ serverId: "10", plans: [] }),
        readJob: async (_token, jobId) => ({
            id: jobId,
            family: "leveling",
            actorId: "20",
            expectedConfigRevision: 0,
            operation: { type: "settings", expectedRevision: 1, patch: { rewardMode: "replace" } },
            state: "applied",
            createdAt: 1000,
            expiresAt: 121000,
        }),
        updateGeneral: async (_token, input) => ({
            saved: true,
            conflict: false,
            revision: input.expectedRevision + 1,
            prefix: input.prefix,
            replyStyle: input.replyStyle ?? "embed",
        }),
        queueConfig: async () => ({ queued: true, conflict: false, revision: 0, jobId: "job-1" }),
        ...overrides,
    }
}

function mcpRequest(body: unknown, options: { token?: string; method?: string; contentType?: string } = {}) {
    const headers: Record<string, string> = {}
    if (options.token !== undefined) headers.authorization = `Bearer ${options.token}`
    if (options.contentType !== undefined) headers["content-type"] = options.contentType
    else headers["content-type"] = "application/json"
    return new Request("https://neonflux.example/api/mcp", {
        method: options.method ?? "POST",
        headers,
        ...(options.method === "GET" || options.method === "DELETE"
            ? {}
            : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    })
}

function makeHandler(overrides: Partial<McpBackendClient> = {}, tokenLimit = 120) {
    return createMcpHandler({
        origin: "https://neonflux.example",
        trustProxy: false,
        backend: fakeBackend(overrides),
        sleep: async () => {},
        rateLimiters: {
            ip: createSlidingWindowRateLimiter({ limit: 60, windowMs: 60_000 }),
            token: createSlidingWindowRateLimiter({ limit: tokenLimit, windowMs: 60_000 }),
        },
    })
}

test("rejects missing/malformed tokens and handles HTTP methods cleanly", async () => {
    const handler = makeHandler()
    const unauth = await handler.handle(mcpRequest({ jsonrpc: "2.0", id: 1, method: "ping" }))
    assert.equal(unauth.status, 401)
    assert.match(unauth.headers.get("www-authenticate") ?? "", /Bearer/)

    const badToken = await handler.handle(mcpRequest({ jsonrpc: "2.0", id: 1, method: "ping" }, { token: "nope" }))
    assert.equal(badToken.status, 401)

    const getRes = await handler.handle(mcpRequest(null, { method: "GET", token: VALID_TOKEN }))
    assert.equal(getRes.status, 405)

    const delRes = await handler.handle(mcpRequest(null, { method: "DELETE", token: VALID_TOKEN }))
    assert.equal(delRes.status, 204)

    const badType = await handler.handle(
        mcpRequest({ jsonrpc: "2.0", id: 1, method: "ping" }, { token: VALID_TOKEN, contentType: "text/plain" }),
    )
    assert.equal(badType.status, 415)

    const huge = await handler.handle(mcpRequest("x".repeat(140 * 1024), { token: VALID_TOKEN }))
    assert.equal(huge.status, 413)
})

test("serves initialize, notifications, ping, tools/list, and tools/call end-to-end", async () => {
    const handler = makeHandler()

    const init = await handler.handle(
        mcpRequest({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, { token: VALID_TOKEN }),
    )
    assert.equal(init.status, 200)
    const initJson = (await init.json()) as { result: { protocolVersion: string; serverInfo: { name: string } } }
    assert.equal(initJson.result.protocolVersion, "2025-03-26")
    assert.equal(initJson.result.serverInfo.name, "neonflux-mcp")

    const notif = await handler.handle(
        mcpRequest({ jsonrpc: "2.0", method: "notifications/initialized" }, { token: VALID_TOKEN }),
    )
    assert.equal(notif.status, 202)

    const list = await handler.handle(
        mcpRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" }, { token: VALID_TOKEN }),
    )
    const listJson = (await list.json()) as { result: { tools: Array<{ name: string }> } }
    assert.equal(listJson.result.tools.length, MCP_TOOLS.length)

    // Calling neonflux_apply_config queues the job and polls until applied
    const apply = await handler.handle(
        mcpRequest(
            {
                jsonrpc: "2.0",
                id: 3,
                method: "tools/call",
                params: {
                    name: "neonflux_apply_config",
                    arguments: {
                        family: "leveling",
                        expectedConfigRevision: 0,
                        operation: { type: "reward-mode", mode: "replace" },
                        waitMs: 1000,
                    },
                },
            },
            { token: VALID_TOKEN },
        ),
    )
    const applyJson = (await apply.json()) as {
        result: { isError?: boolean; structuredContent: { queued: boolean; job: { state: string } } }
    }
    assert.equal(applyJson.result.isError, undefined)
    assert.equal(applyJson.result.structuredContent.queued, true)
    assert.equal(applyJson.result.structuredContent.job.state, "applied")

    // Blocked security families fail safely with isError: true without touching backend
    const blocked = await handler.handle(
        mcpRequest(
            {
                jsonrpc: "2.0",
                id: 4,
                method: "tools/call",
                params: {
                    name: "neonflux_apply_config",
                    arguments: {
                        family: "antinuke",
                        expectedConfigRevision: 0,
                        operation: { type: "off" },
                    },
                },
            },
            { token: VALID_TOKEN },
        ),
    )
    const blockedJson = (await blocked.json()) as { result: { isError: boolean; content: Array<{ text: string }> } }
    assert.equal(blockedJson.result.isError, true)
    assert.match(blockedJson.result.content[0]!.text, /blocked over MCP/)
})

test("enforces per-token rate limiting cleanly", async () => {
    const handler = makeHandler({}, 2)
    assert.equal(
        (await handler.handle(mcpRequest({ jsonrpc: "2.0", id: 1, method: "ping" }, { token: VALID_TOKEN }))).status,
        200,
    )
    assert.equal(
        (await handler.handle(mcpRequest({ jsonrpc: "2.0", id: 2, method: "ping" }, { token: VALID_TOKEN }))).status,
        200,
    )
    const third = await handler.handle(mcpRequest({ jsonrpc: "2.0", id: 3, method: "ping" }, { token: VALID_TOKEN }))
    assert.equal(third.status, 429)
    assert.ok(Number(third.headers.get("retry-after")) >= 1)
})
