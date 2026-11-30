import assert from "node:assert/strict"
import { test } from "node:test"
import { MCP_ALLOWED_FAMILIES, MCP_BLOCKED_FAMILIES, MCP_TOKEN_PREFIX } from "@neonflux/contracts/mcp"
import { createMcpHandler, MCP_PROTOCOL_VERSION, MCP_TOOLS, type McpBackendClient } from "../src/server/mcp.ts"
import { createSlidingWindowRateLimiter } from "../src/server/rate-limit.ts"

const VALID_TOKEN = `${MCP_TOKEN_PREFIX}${"a".repeat(64)}`
const META_VERSION_KEY = "io.modelcontextprotocol/protocolVersion"
const META_SERVER_INFO_KEY = "io.modelcontextprotocol/serverInfo"

function fakeBackend(overrides: Partial<McpBackendClient> = {}): McpBackendClient {
    return {
        readOverview: async () => ({
            serverId: "10",
            tokenName: "T3 Code",
            scope: "read-write",
            readMessages: true,
            channelFilterMode: "allowlist",
            channelIds: [],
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
        requestChannelRead: async () => ({ jobId: "read-ch-1" }),
        requestMessageRead: async () => ({ jobId: "read-msg-1" }),
        readReadJob: async (_token, jobId) =>
            jobId === "read-ch-1"
                ? {
                      id: jobId,
                      state: "done",
                      result: {
                          type: "channels",
                          channels: [{ id: "101", type: "text", name: "lounge", parentId: null }],
                          threads: [],
                          threadsTruncated: false,
                      },
                  }
                : {
                      id: jobId,
                      state: "done",
                      result: {
                          type: "messages",
                          channelId: "101",
                          channelName: "lounge",
                          messages: [
                              {
                                  id: "900",
                                  channelId: "101",
                                  authorId: "77",
                                  authorName: "Alex",
                                  authorBot: false,
                                  content: "Hi from chat",
                                  createdAt: "2026-02-01T00:00:00Z",
                                  attachmentCount: 0,
                                  embedCount: 0,
                              },
                          ],
                          hasMore: false,
                      },
                  },
        ...overrides,
    }
}

function mcpRequest(
    body: unknown,
    options: {
        token?: string
        method?: string
        contentType?: string
        origin?: string
        accept?: string
        protocolVersion?: string | null
        mcpMethod?: string | null
        mcpName?: string | null
    } = {},
) {
    const headers: Record<string, string> = {}
    if (options.token !== undefined) headers.authorization = `Bearer ${options.token}`
    if (options.contentType !== undefined) headers["content-type"] = options.contentType
    else headers["content-type"] = "application/json"
    if (options.origin !== undefined) headers.origin = options.origin
    if (options.accept !== undefined) headers.accept = options.accept
    if (options.protocolVersion !== null) {
        headers["mcp-protocol-version"] = options.protocolVersion ?? MCP_PROTOCOL_VERSION
    }
    if (body && typeof body === "object" && !Array.isArray(body)) {
        const rpc = body as { method?: unknown; params?: { name?: unknown } }
        if (options.mcpMethod !== null) {
            const derivedMethod = options.mcpMethod ?? (typeof rpc.method === "string" ? rpc.method : undefined)
            if (derivedMethod) headers["mcp-method"] = derivedMethod
        }
        if (options.mcpName !== null) {
            const derivedName =
                options.mcpName ??
                (rpc.method === "tools/call" && typeof rpc.params?.name === "string" ? rpc.params.name : undefined)
            if (derivedName) headers["mcp-name"] = derivedName
        }
    }
    return new Request("https://neonflux.example/api/mcp", {
        method: options.method ?? "POST",
        headers,
        ...(options.method === "GET" || options.method === "DELETE"
            ? {}
            : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    })
}

function v2Params(
    extra: Record<string, unknown> = {},
    version: string | undefined = MCP_PROTOCOL_VERSION,
): Record<string, unknown> {
    return {
        ...extra,
        ...(version !== undefined ? { _meta: { [META_VERSION_KEY]: version } } : {}),
    }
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

test("rejects missing/malformed tokens, non-POST methods, bad origins, and strict MCP v2 header mismatches", async () => {
    const handler = makeHandler()
    const discoverBody = { jsonrpc: "2.0", id: 1, method: "server/discover", params: v2Params() }

    const unauth = await handler.handle(mcpRequest(discoverBody))
    assert.equal(unauth.status, 401)
    assert.match(unauth.headers.get("www-authenticate") ?? "", /Bearer/)
    assert.equal(unauth.headers.get("mcp-protocol-version"), MCP_PROTOCOL_VERSION)

    const badToken = await handler.handle(mcpRequest(discoverBody, { token: "nope" }))
    assert.equal(badToken.status, 401)

    const getRes = await handler.handle(mcpRequest(null, { method: "GET", token: VALID_TOKEN }))
    assert.equal(getRes.status, 405)
    assert.equal(getRes.headers.get("allow"), "POST")

    const delRes = await handler.handle(mcpRequest(null, { method: "DELETE", token: VALID_TOKEN }))
    assert.equal(delRes.status, 405)
    assert.equal(delRes.headers.get("allow"), "POST")

    const badOrigin = await handler.handle(
        mcpRequest(discoverBody, { token: VALID_TOKEN, origin: "https://evil.example" }),
    )
    assert.equal(badOrigin.status, 403)

    const badAccept = await handler.handle(mcpRequest(discoverBody, { token: VALID_TOKEN, accept: "text/html" }))
    assert.equal(badAccept.status, 406)

    const badType = await handler.handle(mcpRequest(discoverBody, { token: VALID_TOKEN, contentType: "text/plain" }))
    assert.equal(badType.status, 415)

    const huge = await handler.handle(mcpRequest("x".repeat(140 * 1024), { token: VALID_TOKEN }))
    assert.equal(huge.status, 413)

    // Missing MCP-Protocol-Version header -> -32020 HeaderMismatch
    const missingHeader = await handler.handle(mcpRequest(discoverBody, { token: VALID_TOKEN, protocolVersion: null }))
    assert.equal(missingHeader.status, 400)
    const missingHeaderJson = (await missingHeader.json()) as { error: { code: number } }
    assert.equal(missingHeaderJson.error.code, -32020)

    // Mismatched header vs _meta protocolVersion -> -32020 HeaderMismatch
    const mismatchedVer = await handler.handle(
        mcpRequest(
            { jsonrpc: "2.0", id: 1, method: "server/discover", params: v2Params({}, "2025-11-25") },
            { token: VALID_TOKEN, protocolVersion: MCP_PROTOCOL_VERSION },
        ),
    )
    assert.equal(mismatchedVer.status, 400)
    const mismatchedVerJson = (await mismatchedVer.json()) as { error: { code: number } }
    assert.equal(mismatchedVerJson.error.code, -32020)

    // Legacy v1 protocol version -> -32022 UnsupportedProtocolVersion with supported list (no v1 fallback)
    const legacyV1 = await handler.handle(
        mcpRequest(
            { jsonrpc: "2.0", id: 1, method: "server/discover", params: v2Params({}, "2025-03-26") },
            { token: VALID_TOKEN, protocolVersion: "2025-03-26" },
        ),
    )
    assert.equal(legacyV1.status, 400)
    const legacyV1Json = (await legacyV1.json()) as {
        error: { code: number; data: { supported: string[]; requested: string } }
    }
    assert.equal(legacyV1Json.error.code, -32022)
    assert.deepEqual(legacyV1Json.error.data, { supported: [MCP_PROTOCOL_VERSION], requested: "2025-03-26" })

    // Mismatched Mcp-Method header -> -32020 HeaderMismatch
    const badMethodHeader = await handler.handle(
        mcpRequest(discoverBody, { token: VALID_TOKEN, mcpMethod: "tools/list" }),
    )
    assert.equal(badMethodHeader.status, 400)
    assert.equal(((await badMethodHeader.json()) as { error: { code: number } }).error.code, -32020)

    // Mismatched Mcp-Name header on tools/call -> -32020 HeaderMismatch
    const badNameHeader = await handler.handle(
        mcpRequest(
            {
                jsonrpc: "2.0",
                id: 2,
                method: "tools/call",
                params: v2Params({ name: "neonflux_get_overview", arguments: {} }),
            },
            { token: VALID_TOKEN, mcpName: "neonflux_get_health" },
        ),
    )
    assert.equal(badNameHeader.status, 400)
    assert.equal(((await badNameHeader.json()) as { error: { code: number } }).error.code, -32020)

    // Legacy v1 initialize and ping methods are rejected with -32601 Method not found
    const legacyInit = await handler.handle(
        mcpRequest({ jsonrpc: "2.0", id: 3, method: "initialize", params: v2Params() }, { token: VALID_TOKEN }),
    )
    assert.equal(((await legacyInit.json()) as { error: { code: number } }).error.code, -32601)

    const legacyPing = await handler.handle(
        mcpRequest({ jsonrpc: "2.0", id: 4, method: "ping", params: v2Params() }, { token: VALID_TOKEN }),
    )
    assert.equal(((await legacyPing.json()) as { error: { code: number } }).error.code, -32601)
})

test("serves MCP v2 server/discover, tools/list, and tools/call end-to-end", async () => {
    const handler = makeHandler()

    const discover = await handler.handle(
        mcpRequest({ jsonrpc: "2.0", id: 1, method: "server/discover", params: v2Params() }, { token: VALID_TOKEN }),
    )
    assert.equal(discover.status, 200)
    assert.equal(discover.headers.get("mcp-protocol-version"), MCP_PROTOCOL_VERSION)
    const discoverJson = (await discover.json()) as {
        result: {
            resultType: string
            supportedVersions: string[]
            ttlMs: number
            cacheScope: string
            _meta: Record<string, { name: string; version: string }>
        }
    }
    assert.equal(discoverJson.result.resultType, "complete")
    assert.deepEqual(discoverJson.result.supportedVersions, [MCP_PROTOCOL_VERSION])
    assert.equal(discoverJson.result.cacheScope, "private")
    assert.ok(discoverJson.result.ttlMs > 0)
    assert.equal(discoverJson.result._meta[META_SERVER_INFO_KEY]?.name, "neonflux-mcp")

    const notif = await handler.handle(
        mcpRequest({ jsonrpc: "2.0", method: "notifications/progress", params: v2Params() }, { token: VALID_TOKEN }),
    )
    assert.equal(notif.status, 202)

    const list = await handler.handle(
        mcpRequest({ jsonrpc: "2.0", id: 2, method: "tools/list", params: v2Params() }, { token: VALID_TOKEN }),
    )
    const listJson = (await list.json()) as {
        result: { resultType: string; cacheScope: string; tools: Array<{ name: string }> }
    }
    assert.equal(listJson.result.resultType, "complete")
    assert.equal(listJson.result.cacheScope, "private")
    assert.equal(listJson.result.tools.length, MCP_TOOLS.length)
    const names = listJson.result.tools.map((t) => t.name)
    assert.deepEqual(
        names,
        [...names].sort((a, b) => a.localeCompare(b)),
    )

    // Calling neonflux_apply_config queues the job and polls until applied
    const apply = await handler.handle(
        mcpRequest(
            {
                jsonrpc: "2.0",
                id: 3,
                method: "tools/call",
                params: v2Params({
                    name: "neonflux_apply_config",
                    arguments: {
                        family: "leveling",
                        expectedConfigRevision: 0,
                        operation: { type: "reward-mode", mode: "replace" },
                        waitMs: 1000,
                    },
                }),
            },
            { token: VALID_TOKEN },
        ),
    )
    const applyJson = (await apply.json()) as {
        result: {
            resultType: string
            isError?: boolean
            structuredContent: { queued: boolean; job: { state: string } }
        }
    }
    assert.equal(applyJson.result.resultType, "complete")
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
                params: v2Params({
                    name: "neonflux_apply_config",
                    arguments: {
                        family: "antinuke",
                        expectedConfigRevision: 0,
                        operation: { type: "off" },
                    },
                }),
            },
            { token: VALID_TOKEN },
        ),
    )
    const blockedJson = (await blocked.json()) as {
        result: { resultType: string; isError: boolean; content: Array<{ text: string }> }
    }
    assert.equal(blockedJson.result.resultType, "complete")
    assert.equal(blockedJson.result.isError, true)
    assert.match(blockedJson.result.content[0]!.text, /blocked over MCP/)

    // Live channel list & message reading return structured output marked as untrustedChatData
    const chRes = await handler.handle(
        mcpRequest(
            {
                jsonrpc: "2.0",
                id: 5,
                method: "tools/call",
                params: v2Params({ name: "neonflux_list_channels", arguments: {} }),
            },
            { token: VALID_TOKEN },
        ),
    )
    const chJson = (await chRes.json()) as {
        result: { resultType: string; structuredContent: { channels: Array<{ id: string }> } }
    }
    assert.equal(chJson.result.resultType, "complete")
    assert.deepEqual(
        chJson.result.structuredContent.channels.map((c) => c.id),
        ["101"],
    )

    const msgRes = await handler.handle(
        mcpRequest(
            {
                jsonrpc: "2.0",
                id: 6,
                method: "tools/call",
                params: v2Params({
                    name: "neonflux_read_messages",
                    arguments: { channelId: "101", limit: 10 },
                }),
            },
            { token: VALID_TOKEN },
        ),
    )
    const msgJson = (await msgRes.json()) as {
        result: {
            resultType: string
            structuredContent: { untrustedChatData: boolean; messages: Array<{ content: string }> }
        }
    }
    assert.equal(msgJson.result.resultType, "complete")
    assert.equal(msgJson.result.structuredContent.untrustedChatData, true)
    assert.equal(msgJson.result.structuredContent.messages[0]!.content, "Hi from chat")
})

test("enforces per-token rate limiting cleanly", async () => {
    const handler = makeHandler({}, 2)
    const body = (id: number) => ({ jsonrpc: "2.0", id, method: "server/discover", params: v2Params() })
    assert.equal((await handler.handle(mcpRequest(body(1), { token: VALID_TOKEN }))).status, 200)
    assert.equal((await handler.handle(mcpRequest(body(2), { token: VALID_TOKEN }))).status, 200)
    const third = await handler.handle(mcpRequest(body(3), { token: VALID_TOKEN }))
    assert.equal(third.status, 429)
    assert.ok(Number(third.headers.get("retry-after")) >= 1)
})
