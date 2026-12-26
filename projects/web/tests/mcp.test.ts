import assert from "node:assert/strict"
import { test } from "node:test"
import { ConvexError } from "convex/values"
import {
    MCP_ALLOWED_FAMILIES,
    MCP_BLOCKED_FAMILIES,
    MCP_CREATOR_REFUSED,
    MCP_READ_JOB_EXPIRY_MS,
    MCP_TOKEN_PREFIX,
} from "@neonflux/contracts/mcp"
import type { DashboardStructure, StructureEntry } from "@neonflux/backend/dashboard-contracts"
import {
    createMcpHandler,
    MCP_EARLIER_VERSIONS,
    MCP_PROTOCOL_VERSION,
    MCP_TOOLS,
    type McpBackendClient,
    type McpReadConfigOptions,
} from "../src/server/mcp.ts"
import type { McpFamilyGuide } from "../src/server/mcp-guide.ts"
import { createSlidingWindowRateLimiter } from "../src/server/rate-limit.ts"

const VALID_TOKEN = `${MCP_TOKEN_PREFIX}${"a".repeat(64)}`
const META_VERSION_KEY = "io.modelcontextprotocol/protocolVersion"
const META_SERVER_INFO_KEY = "io.modelcontextprotocol/serverInfo"

const SAMPLE_BASE: StructureEntry[] = [
    { id: "100", type: "category", name: "Community", parentId: null },
    { id: "101", type: "text", name: "lounge", parentId: "100" },
]

const SAMPLE_DRAFT: StructureEntry[] = [
    { id: "100", type: "category", name: "Community Hub", parentId: null },
    { id: "101", type: "text", name: "lounge", parentId: "100" },
]

function sampleStructure(overrides: Partial<DashboardStructure> = {}): DashboardStructure {
    return {
        serverId: "10",
        state: "done",
        work: "read",
        requestedAt: 1000,
        read: {
            readAt: 1200,
            channels: [
                { id: "100", type: "category", name: "Community", parentId: null, manage: true },
                { id: "101", type: "text", name: "lounge", parentId: "100", manage: true },
            ],
            threads: [],
            threadsTruncated: false,
        },
        archived: [],
        save: null,
        ...overrides,
    }
}

function fakeBackend(overrides: Partial<McpBackendClient> = {}): McpBackendClient {
    return {
        capabilities: async () => ({ scope: "read-write", readMessages: false }),
        checkCreator: async () => ({ nextAt: Number.MAX_SAFE_INTEGER }),
        readOverview: async () => ({
            serverId: "10",
            tokenName: "T3 Code",
            scope: "read-write",
            readMessages: false,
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
        readAuditEntry: async () => ({
            changes: [{ path: "xpPerMessage", before: 15, after: 25 }],
            more: 0,
        }),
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
        updateGeneral: async () => ({ jobId: "manager" }),
        queueConfig: async () => ({ queued: true, conflict: false, revision: 0, jobId: "job-1" }),
        queueRoles: async () => ({ queued: true, conflict: false, revision: 1, jobId: "role-job-1" }),
        readRoleJob: async (_token, jobId) => ({
            id: jobId,
            actorId: "20",
            section: "reaction",
            expectedRevision: 1,
            operation: { type: "settings", patch: { panelsEnabled: true } },
            state: "applied",
            createdAt: 1000,
            expiresAt: 121000,
        }),
        queueMessage: async () => ({ jobId: "msg-job-1" }),
        readMessageJob: async (_token, jobId) => ({
            id: jobId,
            actorId: "20",
            channelId: "101",
            content: { content: "Hello server" },
            state: "sent",
            messageId: "999",
            createdAt: 1000,
            expiresAt: 121000,
        }),
        queueLogs: async () => ({ queued: true, conflict: false, revision: 1, jobId: "logs-job-1" }),
        readLogsJob: async (_token, jobId) => ({
            id: jobId,
            actorId: "20",
            expectedConfigRevision: 1,
            operation: { type: "module", expectedRevision: 1, enabled: true },
            state: "applied",
            createdAt: 1000,
            expiresAt: 121000,
        }),
        updateAnalytics: async () => ({ jobId: "manager" }),
        readStructure: async () => sampleStructure(),
        requestStructure: async () => ({ status: "queued" }),
        previewStructure: async () => ({
            readAt: 1200,
            items: [
                {
                    itemNo: 1,
                    change: {
                        type: "rename",
                        channelId: "100",
                        from: "Community",
                        to: "Community Hub",
                    },
                    disposition: "apply",
                    reason: null,
                },
            ],
        }),
        saveStructure: async () => ({ queued: true, requestedAt: 2000 }),
        requestChannelRead: async () => ({ jobId: "read-ch-1" }),
        requestRoleRead: async () => ({ jobId: "read-role-1" }),
        requestMessageRead: async () => ({ jobId: "read-msg-1" }),
        readReadJob: async (_token, jobId) => {
            if (jobId === "manager")
                return { id: jobId, state: "done", result: { type: "manager", save: { saved: true, revision: 5 } } }
            if (jobId === "read-ch-1") {
                return {
                    id: jobId,
                    state: "done",
                    result: {
                        type: "channels",
                        channels: [
                            { id: "101", type: "text", name: "lounge", parentId: null },
                            { id: "102", type: "voice", name: "hangout", parentId: null },
                        ],
                        threads: [],
                        threadsTruncated: false,
                    },
                }
            }
            if (jobId === "read-role-1") {
                return {
                    id: jobId,
                    state: "done",
                    result: {
                        type: "roles",
                        roles: [
                            {
                                id: "301",
                                name: "Moderators",
                                position: 5,
                                color: 0x5865f2,
                                hoist: true,
                                managed: false,
                                mentionable: false,
                            },
                            {
                                id: "302",
                                name: "Members",
                                position: 1,
                                color: 0,
                                hoist: false,
                                managed: false,
                                mentionable: true,
                            },
                        ],
                    },
                }
            }
            return {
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
            }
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

async function callTool<T = Record<string, unknown>>(
    handler: ReturnType<typeof createMcpHandler>,
    name: string,
    args: Record<string, unknown> = {},
    id = 1,
) {
    const res = await handler.handle(
        mcpRequest(
            { jsonrpc: "2.0", id, method: "tools/call", params: v2Params({ name, arguments: args }) },
            { token: VALID_TOKEN },
        ),
    )
    assert.equal(res.status, 200)
    const json = (await res.json()) as {
        result: {
            resultType: string
            isError?: boolean
            content: Array<{ text: string }>
            structuredContent?: T
        }
    }
    assert.equal(json.result.resultType, "complete")
    return json.result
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

    // A version nobody here knows reads which ones there are
    const strange = await handler.handle(
        mcpRequest(
            { jsonrpc: "2.0", id: 1, method: "tools/list" },
            { token: VALID_TOKEN, protocolVersion: "2031-01-01" },
        ),
    )
    const { error } = (await strange.json()) as { error: { message: string } }
    assert.equal(strange.status, 400)
    for (const part of [MCP_PROTOCOL_VERSION, ...MCP_EARLIER_VERSIONS.slice(-1), "asked for 2031-01-01"])
        assert.ok(error.message.includes(part), error.message)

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

    // An earlier version in the new form -> -32022 UnsupportedProtocolVersion, since only its handshake reaches it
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

    // The new version has no initialize and no ping
    const legacyInit = await handler.handle(
        mcpRequest({ jsonrpc: "2.0", id: 3, method: "initialize", params: v2Params() }, { token: VALID_TOKEN }),
    )
    assert.equal(((await legacyInit.json()) as { error: { code: number } }).error.code, -32601)

    const legacyPing = await handler.handle(
        mcpRequest({ jsonrpc: "2.0", id: 4, method: "ping", params: v2Params() }, { token: VALID_TOKEN }),
    )
    assert.equal(((await legacyPing.json()) as { error: { code: number } }).error.code, -32601)
})

test("An assistant with an earlier version connects with its handshake, uses the tools and reads why an ended key is refused", async () => {
    const handler = makeHandler()
    const ask = async (body: object, protocolVersion: string | null, use = handler) => {
        const response = await use.handle(
            mcpRequest(
                { jsonrpc: "2.0", id: 1, ...body },
                { token: VALID_TOKEN, protocolVersion, mcpMethod: null, mcpName: null },
            ),
        )
        const text = await response.text()
        return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : undefined }
    }
    for (const version of MCP_EARLIER_VERSIONS) {
        const params = { protocolVersion: version, capabilities: {}, clientInfo: { name: "Synthetic", version: "1" } }
        const hello = await ask({ method: "initialize", params }, null)
        assert.equal(hello.status, 200)
        assert.equal(hello.body.result.protocolVersion, version)
        assert.deepEqual(hello.body.result.capabilities, { tools: {} })
        assert.equal(hello.headers.get("mcp-protocol-version"), version)
        assert.equal(hello.headers.get("mcp-session-id"), null)

        // The first of these versions names itself in no later request
        const header = version === "2025-03-26" ? null : version
        const ready = await ask({ id: undefined, method: "notifications/initialized" }, header)
        assert.deepEqual([ready.status, ready.body], [202, undefined])
        assert.deepEqual((await ask({ method: "ping" }, header)).body.result, {})
        const { result: list } = (await ask({ method: "tools/list" }, header)).body
        assert.deepEqual(Object.keys(list).sort(), ["_meta", "tools"])
        assert.equal(list.tools.length, MCP_TOOLS.length - 1)
        const call = { method: "tools/call", params: { name: "neonflux_get_overview", arguments: {} } }
        const { result } = (await ask(call, header)).body
        assert.equal(result.structuredContent.serverId, "10")
        assert.equal("resultType" in result, false)
    }
    // Someone who asks for a version from before this transport is offered the newest of the earlier ones
    const oldest = await ask({ method: "initialize", params: { protocolVersion: "2024-11-05" } }, null)
    assert.equal(oldest.body.result.protocolVersion, MCP_EARLIER_VERSIONS[0])

    const ended = makeHandler({
        capabilities: async () => {
            throw new ConvexError({ status: 401, error: "This AI access key ended or was removed" })
        },
    })
    const refused = await ask({ method: "initialize", params: { protocolVersion: "2025-11-25" } }, null, ended)
    assert.equal(refused.status, 401)
    assert.match(refused.body.error, /key ended/)
})

test("Discovery checks only capabilities and read grants advertise previews without edits", async () => {
    for (const readMessages of [false, true]) {
        let checks = 0
        const handler = makeHandler({
            capabilities: async () => {
                checks++
                return { scope: "read", readMessages }
            },
            readOverview: async () => assert.fail("Discovery loaded the full overview"),
        })
        const request = (method: string) =>
            mcpRequest({ jsonrpc: "2.0", id: 1, method, params: v2Params() }, { token: VALID_TOKEN })
        assert.equal((await handler.handle(request("server/discover"))).status, 200)
        const list = await handler.handle(request("tools/list"))
        const {
            result: { tools },
        } = (await list.json()) as { result: { tools: (typeof MCP_TOOLS)[number][] } }
        assert.equal(checks, 2)
        const names = tools.map((tool) => tool.name)
        assert.equal(names.includes("neonflux_read_messages"), readMessages)
        assert.ok(names.includes("neonflux_get_health") && names.includes("neonflux_read_structure"))
        assert.ok(!names.some((name) => /^neonflux_(apply_|send_|update_)/.test(name)))
        const preview = tools.find((tool) => tool.name === "neonflux_save_structure")!
        assert.equal(preview.annotations.readOnlyHint, true)
        assert.deepEqual(preview.inputSchema.required, ["base", "draft", "previewOnly"])
        assert.equal((preview.inputSchema.properties as { previewOnly: { const: boolean } }).previewOnly.const, true)
        const result = await callTool(handler, preview.name, {
            base: SAMPLE_BASE,
            draft: SAMPLE_DRAFT,
            previewOnly: true,
        })
        assert.equal(result.structuredContent?.previewOnly, true)
    }
})

test("Expired tokens cannot discover tools or read static guides", async () => {
    const handler = makeHandler({
        capabilities: async () => {
            throw { data: { status: 401, error: "Expired" } }
        },
    })
    for (const method of ["server/discover", "tools/list", "tools/call"]) {
        const response = await handler.handle(
            mcpRequest(
                {
                    jsonrpc: "2.0",
                    id: 1,
                    method,
                    params: v2Params(
                        method === "tools/call"
                            ? { name: "neonflux_describe_family", arguments: { family: "general" } }
                            : {},
                    ),
                },
                { token: VALID_TOKEN },
            ),
        )
        assert.equal(response.status, 401)
    }
})

test("Live reads accept answers at the end of the job window and manager refusals reach the caller", async () => {
    let elapsed = 0
    const handler = createMcpHandler({
        origin: "https://neonflux.example",
        trustProxy: false,
        now: () => elapsed,
        sleep: async (ms) => {
            elapsed += ms
        },
        backend: fakeBackend({
            readReadJob: async (_token, id) => {
                if (id === "manager") return { id, state: "failed", error: "Manager access lost" }
                if (elapsed < MCP_READ_JOB_EXPIRY_MS - 1) return { id, state: "queued" }
                return { id, state: "done", result: { type: "roles", roles: [] } }
            },
        }),
    })
    const roles = await callTool(handler, "neonflux_list_roles")
    assert.equal(roles.structuredContent?.type, "roles")
    assert.equal(elapsed, MCP_READ_JOB_EXPIRY_MS)
    const refused = await callTool(handler, "neonflux_update_general", { expectedRevision: 4, prefix: "?" })
    assert.equal(refused.isError, true)
    assert.equal(refused.content[0]?.text, "Manager access lost")
})

test("serves MCP v2 server/discover, sorted tools for editing, family discovery, and live channel/role/message reads", async () => {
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
            instructions: string
            ttlMs: number
            cacheScope: string
            _meta: Record<string, { name: string; version: string }>
        }
    }
    assert.equal(discoverJson.result.resultType, "complete")
    assert.deepEqual(discoverJson.result.supportedVersions, [MCP_PROTOCOL_VERSION])
    assert.match(discoverJson.result.instructions, /neonflux_get_overview/)
    assert.match(discoverJson.result.instructions, /neonflux_list_channels/)
    assert.match(discoverJson.result.instructions, /neonflux_list_roles/)
    assert.match(discoverJson.result.instructions, /neonflux_read_config/)
    assert.match(discoverJson.result.instructions, /neonflux_describe_family/)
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
    assert.equal(listJson.result.tools.length, MCP_TOOLS.length - 1)
    const names = listJson.result.tools.map((tool) => tool.name)
    assert.deepEqual(names, [
        "neonflux_apply_config",
        "neonflux_apply_logs",
        "neonflux_apply_roles",
        "neonflux_describe_family",
        "neonflux_get_audit_log",
        "neonflux_get_health",
        "neonflux_get_job_status",
        "neonflux_get_overview",
        "neonflux_list_backups",
        "neonflux_list_channels",
        "neonflux_list_families",
        "neonflux_list_roles",
        "neonflux_read_config",
        "neonflux_read_structure",
        "neonflux_save_structure",
        "neonflux_send_message",
        "neonflux_update_analytics",
        "neonflux_update_general",
    ])
    assert.deepEqual(
        names,
        [...names].sort((a, b) => a.localeCompare(b)),
    )

    // neonflux_list_families exposes all 38 config families + 7 special sections with no blocked families
    const familiesRes = await callTool<{
        allowedFamilies: string[]
        specialFamilies: string[]
        blockedFamilies: string[]
        note: string
    }>(handler, "neonflux_list_families")
    assert.equal(familiesRes.isError, undefined)
    assert.equal(familiesRes.structuredContent?.allowedFamilies.length, 38)
    assert.deepEqual(familiesRes.structuredContent?.specialFamilies, [
        "general",
        "roles",
        "messages",
        "logs",
        "analytics",
        "structure",
        "recovery",
    ])
    assert.deepEqual(familiesRes.structuredContent?.blockedFamilies, [])
    assert.match(familiesRes.structuredContent?.note ?? "", /neonflux_describe_family/)

    // neonflux_describe_family returns operation examples for config & special families, and lists valid names when unknown
    const modGuide = await callTool<{ family: string; tool: string; operations: Array<{ type: string }> }>(
        handler,
        "neonflux_describe_family",
        { family: "moderation" },
    )
    assert.equal(modGuide.isError, undefined)
    assert.equal(modGuide.structuredContent?.family, "moderation")
    assert.equal(modGuide.structuredContent?.tool, "neonflux_apply_config")
    assert.ok((modGuide.structuredContent?.operations.length ?? 0) > 0)

    const rolesGuide = await callTool<{ family: string; tool: string }>(handler, "neonflux_describe_family", {
        family: "roles",
    })
    assert.equal(rolesGuide.isError, undefined)
    assert.equal(rolesGuide.structuredContent?.tool, "neonflux_apply_roles")

    const unknownGuide = await callTool(handler, "neonflux_describe_family", { family: "nonexistent" })
    assert.equal(unknownGuide.isError, true)
    assert.match(unknownGuide.content[0]!.text, /Describable families:/)
    assert.match(unknownGuide.content[0]!.text, /moderation/)
    assert.match(unknownGuide.content[0]!.text, /roles/)

    // Live channel list, role list, and message reading work cleanly
    const chRes = await callTool<{ channels: Array<{ id: string }> }>(handler, "neonflux_list_channels")
    assert.deepEqual(
        chRes.structuredContent?.channels.map((c) => c.id),
        ["101", "102"],
    )

    const roleRes = await callTool<{
        type: string
        roles: Array<{
            id: string
            name: string
            position: number
            color: number
            hoist: boolean
            managed: boolean
            mentionable: boolean
        }>
    }>(handler, "neonflux_list_roles")
    assert.equal(roleRes.isError, undefined)
    assert.equal(roleRes.structuredContent?.type, "roles")
    assert.deepEqual(roleRes.structuredContent?.roles, [
        {
            id: "301",
            name: "Moderators",
            position: 5,
            color: 0x5865f2,
            hoist: true,
            managed: false,
            mentionable: false,
        },
        {
            id: "302",
            name: "Members",
            position: 1,
            color: 0,
            hoist: false,
            managed: false,
            mentionable: true,
        },
    ])

    const msgRes = await callTool<{ untrustedChatData: boolean; messages: Array<{ content: string }> }>(
        makeHandler({ capabilities: async () => ({ scope: "read", readMessages: true }) }),
        "neonflux_read_messages",
        { channelId: "101", limit: 10 },
    )
    assert.equal(msgRes.structuredContent?.untrustedChatData, true)
    assert.equal(msgRes.structuredContent?.messages[0]!.content, "Hi from chat")
})

test("Each special section example works with its advertised MCP tool", async () => {
    const handler = makeHandler()
    const families = await callTool<{ specialFamilies: string[] }>(handler, "neonflux_list_families")
    for (const family of families.structuredContent!.specialFamilies) {
        const response = await callTool<McpFamilyGuide>(handler, "neonflux_describe_family", { family })
        const guide = response.structuredContent!
        assert.equal(guide.family, family)
        const tool = guide.tool === "read-only" ? "neonflux_read_config" : guide.tool
        for (const { type, example } of guide.operations) {
            const args = family === "logs" ? { expectedConfigRevision: 0, operation: example } : example
            const canWait = ["roles", "logs", "structure", "messages"].includes(family)
            const result = await callTool(handler, tool, canWait ? { ...args, waitMs: 0 } : args)
            assert.equal(result.isError, undefined, family + " / " + type)
        }
    }
})

test("supports full dashboard config reads, audit entry details, and all 38 config family writes", async () => {
    const readCalls: Array<{ family: string; options?: McpReadConfigOptions }> = []
    const queuedFamilies: string[] = []
    const auditEntries: string[] = []
    const handler = makeHandler({
        readConfig: async (_token, family, options) => {
            readCalls.push({ family, ...(options ? { options } : {}) })
            return { serverId: "10", prefix: "!", replyStyle: "embed", revision: 2 }
        },
        queueConfig: async (_token, input) => {
            queuedFamilies.push(input.family)
            return {
                queued: true,
                conflict: false,
                revision: input.expectedConfigRevision,
                jobId: `job-${input.family}`,
            }
        },
        readJob: async (_token, jobId) => {
            const base = {
                id: jobId,
                actorId: "20",
                expectedConfigRevision: 0,
                state: "applied" as const,
                createdAt: 1000,
                expiresAt: 121000,
            }
            if (jobId === "job-antinuke")
                return { ...base, family: "antinuke", operation: { type: "module", enabled: false } }
            if (jobId === "job-moderation")
                return { ...base, family: "moderation", operation: { type: "settings", patch: { defcon: 3 } } }
            if (jobId === "job-presets")
                return { ...base, family: "presets", operation: { type: "apply", name: "gaming", token: "a1b2c3d4" } }
            return {
                ...base,
                family: "leveling",
                operation: { type: "settings", expectedRevision: 1, patch: { rewardMode: "replace" } },
            }
        },
        readAuditEntry: async (_token, entryId) => {
            auditEntries.push(entryId)
            return entryId === "audit-1"
                ? { changes: [{ path: "enabled", before: false, after: true }], more: 0 }
                : null
        },
    })

    // Read special sections and previously restricted families with forwarded options
    for (const req of [
        { family: "messages" },
        { family: "logs" },
        { family: "analytics", range: 30, channelId: "101" },
        { family: "recovery", removalsBefore: 1700000000000 },
        { family: "moderation", cursors: { rules: "cursor-1" } },
        { family: "presets" },
    ]) {
        const res = await callTool(handler, "neonflux_read_config", req)
        assert.equal(res.isError, undefined)
    }
    assert.deepEqual(readCalls, [
        { family: "messages" },
        { family: "logs" },
        { family: "analytics", options: { range: 30, channelId: "101" } },
        { family: "recovery", options: { removalsBefore: 1700000000000 } },
        { family: "moderation", options: { cursors: { rules: "cursor-1" } } },
        { family: "presets" },
    ])

    // Reading "structure" redirects callers cleanly to neonflux_read_structure
    const badStructureRead = await callTool(handler, "neonflux_read_config", { family: "structure" })
    assert.equal(badStructureRead.isError, true)
    assert.match(badStructureRead.content[0]!.text, /neonflux_read_structure/)

    // Writing to leveling, antinuke, moderation, and presets all queue and poll cleanly
    for (const family of ["leveling", "antinuke", "moderation", "presets"]) {
        const applied = await callTool<{ queued: boolean; job: { state: string; family: string } }>(
            handler,
            "neonflux_apply_config",
            {
                family,
                expectedConfigRevision: 0,
                operation: { type: "settings" },
                waitMs: 1000,
            },
        )
        assert.equal(applied.isError, undefined)
        assert.equal(applied.structuredContent?.queued, true)
        assert.equal(applied.structuredContent?.job.state, "applied")
    }
    assert.deepEqual(queuedFamilies, ["leveling", "antinuke", "moderation", "presets"])

    // Audit log entry detail mode
    const detailFound = await callTool<{
        entryId: string
        found: boolean
        detail: { changes: Array<{ path: string }>; more: number }
    }>(handler, "neonflux_get_audit_log", { entryId: "audit-1" })
    assert.equal(detailFound.isError, undefined)
    assert.equal(detailFound.structuredContent?.found, true)
    assert.equal(detailFound.structuredContent?.detail.changes[0]!.path, "enabled")

    const detailMissing = await callTool<{ entryId: string; found: boolean; detail: null }>(
        handler,
        "neonflux_get_audit_log",
        { entryId: "missing" },
    )
    assert.equal(detailMissing.isError, undefined)
    assert.equal(detailMissing.structuredContent?.found, false)
    assert.equal(detailMissing.structuredContent?.detail, null)
    assert.deepEqual(auditEntries, ["audit-1", "missing"])
})

test("executes neonflux_apply_roles, neonflux_send_message, neonflux_apply_logs, neonflux_update_analytics, and job status across kinds", async () => {
    let clock = 1_000_000
    let rolePolls = 0
    let messagePolls = 0
    let queuedRoleArgs: Parameters<McpBackendClient["queueRoles"]>[1] | undefined
    let queuedMessageArgs: Parameters<McpBackendClient["queueMessage"]>[1] | undefined
    let queuedLogsArgs: Parameters<McpBackendClient["queueLogs"]>[1] | undefined
    let analyticsArgs: Parameters<McpBackendClient["updateAnalytics"]>[1] | undefined

    const handler = createMcpHandler({
        origin: "https://neonflux.example",
        trustProxy: false,
        now: () => clock,
        sleep: async (ms) => {
            clock += ms
        },
        backend: fakeBackend({
            queueRoles: async (_token, input) => {
                queuedRoleArgs = input
                return { queued: true, conflict: false, revision: 2, jobId: "role-job-42" }
            },
            readRoleJob: async (_token, jobId) => {
                rolePolls++
                const state = rolePolls === 1 ? "configured" : "applied"
                return {
                    id: jobId,
                    actorId: "20",
                    section: "reaction",
                    expectedRevision: 2,
                    operation: {
                        type: "panel-update",
                        name: "colors",
                        expectedRevision: 1,
                        inPlace: true,
                        patch: { enabled: true },
                    },
                    state,
                    createdAt: 1000,
                    expiresAt: 121000,
                }
            },
            queueMessage: async (_token, input) => {
                queuedMessageArgs = input
                return { jobId: "msg-job-7" }
            },
            readMessageJob: async (_token, jobId) => {
                messagePolls++
                const state = messagePolls === 1 ? "reserved" : "sent"
                return {
                    id: jobId,
                    actorId: "20",
                    channelId: "101",
                    content: { content: "Announcement", embed: { title: "Update" } },
                    state,
                    ...(state === "sent" ? { messageId: "5555" } : {}),
                    createdAt: 1000,
                    expiresAt: 121000,
                }
            },
            queueLogs: async (_token, input) => {
                queuedLogsArgs = input
                return { queued: true, conflict: false, revision: 3, jobId: "logs-job-9" }
            },
            readLogsJob: async (_token, jobId) => ({
                id: jobId,
                actorId: "20",
                expectedConfigRevision: 3,
                operation: { type: "module", expectedRevision: 1, enabled: true },
                state: "applied",
                createdAt: 1000,
                expiresAt: 121000,
            }),
            updateAnalytics: async (_token, input) => {
                analyticsArgs = input
                return { jobId: "manager" }
            },
        }),
        rateLimiters: {
            ip: createSlidingWindowRateLimiter({ limit: 60, windowMs: 60_000 }),
            token: createSlidingWindowRateLimiter({ limit: 120, windowMs: 60_000 }),
        },
    })

    // neonflux_apply_roles forwards publication and keeps polling past "configured" until "applied"
    const roleRes = await callTool<{ queued: boolean; jobId: string; job: { state: string } }>(
        handler,
        "neonflux_apply_roles",
        {
            section: "reaction",
            expectedRevision: 2,
            operation: {
                type: "panel-update",
                name: "colors",
                expectedRevision: 1,
                inPlace: true,
                patch: { enabled: true },
            },
            publication: {
                channelId: "101",
                content: { content: "Pick your color role" },
                edit: true,
            },
            waitMs: 2000,
        },
    )
    assert.equal(roleRes.isError, undefined)
    assert.equal(roleRes.structuredContent?.job.state, "applied")
    assert.equal(rolePolls, 2)
    assert.deepEqual(queuedRoleArgs?.publication, {
        channelId: "101",
        content: { content: "Pick your color role" },
        edit: true,
    })

    // neonflux_send_message forwards embed content and polls past "reserved" until "sent"
    const msgRes = await callTool<{ queued: boolean; jobId: string; job: { state: string; messageId?: string } }>(
        handler,
        "neonflux_send_message",
        {
            channelId: "101",
            content: { content: "Announcement", embed: { title: "Update" } },
            waitMs: 2000,
        },
    )
    assert.equal(msgRes.isError, undefined)
    assert.equal(msgRes.structuredContent?.job.state, "sent")
    assert.equal(msgRes.structuredContent?.job.messageId, "5555")
    assert.equal(messagePolls, 2)
    assert.equal(queuedMessageArgs?.channelId, "101")

    // neonflux_apply_logs queues and waits for applied
    const logsRes = await callTool<{ queued: boolean; job: { state: string } }>(handler, "neonflux_apply_logs", {
        expectedConfigRevision: 3,
        operation: { type: "module", expectedRevision: 1, enabled: true },
        waitMs: 2000,
    })
    assert.equal(logsRes.isError, undefined)
    assert.equal(logsRes.structuredContent?.job.state, "applied")
    assert.equal(queuedLogsArgs?.expectedConfigRevision, 3)

    // neonflux_update_analytics updates analytics toggle
    const analyticsRes = await callTool<{ saved: boolean; revision: number }>(handler, "neonflux_update_analytics", {
        expectedRevision: 4,
        enabled: true,
    })
    assert.equal(analyticsRes.isError, undefined)
    assert.deepEqual(analyticsRes.structuredContent, { saved: true, revision: 5 })
    assert.deepEqual(analyticsArgs, { expectedRevision: 4, enabled: true })

    // neonflux_get_job_status supports config (default), roles, message, and logs kinds
    const defaultJob = await callTool<{ found: boolean; kind: string; job: { id: string } }>(
        handler,
        "neonflux_get_job_status",
        { jobId: "cfg-1" },
    )
    assert.equal(defaultJob.structuredContent?.found, true)
    assert.equal(defaultJob.structuredContent?.kind, "config")
    assert.equal(defaultJob.structuredContent?.job.id, "cfg-1")

    const roleJob = await callTool<{ found: boolean; kind: string; job: { id: string } }>(
        handler,
        "neonflux_get_job_status",
        { jobId: "role-job-42", kind: "roles" },
    )
    assert.equal(roleJob.structuredContent?.found, true)
    assert.equal(roleJob.structuredContent?.kind, "roles")
    assert.equal(roleJob.structuredContent?.job.id, "role-job-42")

    const msgJob = await callTool<{ found: boolean; kind: string; job: { id: string } }>(
        handler,
        "neonflux_get_job_status",
        { jobId: "msg-job-7", kind: "message" },
    )
    assert.equal(msgJob.structuredContent?.found, true)
    assert.equal(msgJob.structuredContent?.kind, "message")
    assert.equal(msgJob.structuredContent?.job.id, "msg-job-7")

    const logsJob = await callTool<{ found: boolean; kind: string; job: { id: string } }>(
        handler,
        "neonflux_get_job_status",
        { jobId: "logs-job-9", kind: "logs" },
    )
    assert.equal(logsJob.structuredContent?.found, true)
    assert.equal(logsJob.structuredContent?.kind, "logs")
    assert.equal(logsJob.structuredContent?.job.id, "logs-job-9")

    const badKind = await callTool(handler, "neonflux_get_job_status", { jobId: "x", kind: "unknown" })
    assert.equal(badKind.isError, true)
})

test("supports neonflux_read_structure (cached and refresh) and neonflux_save_structure (preview and save)", async () => {
    let clock = 1_000_000
    let requestCalls = 0
    let readCalls = 0
    let previewCalls = 0
    let saveCalls = 0
    let phase: "cached" | "refresh" | "save" = "cached"

    const handler = createMcpHandler({
        origin: "https://neonflux.example",
        trustProxy: false,
        now: () => clock,
        sleep: async (ms) => {
            clock += ms
        },
        backend: fakeBackend({
            requestStructure: async () => {
                requestCalls++
                return { status: "queued" }
            },
            readStructure: async () => {
                readCalls++
                if (phase === "cached") return sampleStructure()
                if (phase === "refresh") {
                    return readCalls === 2 ? sampleStructure({ state: "queued" }) : sampleStructure({ state: "done" })
                }
                // During save, first poll is "applying", second poll has save results and follow-up read queued
                if (readCalls === 4) return sampleStructure({ state: "applying", work: "save", save: null })
                return sampleStructure({
                    state: "queued",
                    work: "read",
                    save: {
                        requestedAt: 2000,
                        results: [
                            {
                                itemNo: 1,
                                change: {
                                    type: "rename",
                                    channelId: "100",
                                    from: "Community",
                                    to: "Community Hub",
                                },
                                outcome: "applied",
                                reason: null,
                            },
                        ],
                    },
                })
            },
            previewStructure: async () => {
                previewCalls++
                return {
                    readAt: 1200,
                    items: [
                        {
                            itemNo: 1,
                            change: {
                                type: "rename",
                                channelId: "100",
                                from: "Community",
                                to: "Community Hub",
                            },
                            disposition: "apply",
                            reason: null,
                        },
                    ],
                }
            },
            saveStructure: async () => {
                saveCalls++
                return { queued: true, requestedAt: 2000 }
            },
        }),
        rateLimiters: {
            ip: createSlidingWindowRateLimiter({ limit: 60, windowMs: 60_000 }),
            token: createSlidingWindowRateLimiter({ limit: 120, windowMs: 60_000 }),
        },
    })

    // Cached read does not call requestStructure
    const cached = await callTool<{ structure: DashboardStructure }>(handler, "neonflux_read_structure")
    assert.equal(cached.isError, undefined)
    assert.equal(cached.structuredContent?.structure.state, "done")
    assert.equal(requestCalls, 0)
    assert.equal(readCalls, 1)

    // Refreshed read calls requestStructure and polls until state === "done"
    phase = "refresh"
    const refreshed = await callTool<{ refresh: { status: string }; structure: DashboardStructure }>(
        handler,
        "neonflux_read_structure",
        { refresh: true, waitMs: 2000 },
    )
    assert.equal(refreshed.isError, undefined)
    assert.equal(refreshed.structuredContent?.refresh.status, "queued")
    assert.equal(refreshed.structuredContent?.structure.state, "done")
    assert.equal(requestCalls, 1)
    assert.equal(readCalls, 3)

    // Preview mode calls previewStructure only
    const preview = await callTool<{ previewOnly: boolean; preview: { items: Array<{ disposition: string }> } }>(
        handler,
        "neonflux_save_structure",
        { base: SAMPLE_BASE, draft: SAMPLE_DRAFT, previewOnly: true },
    )
    assert.equal(preview.isError, undefined)
    assert.equal(preview.structuredContent?.previewOnly, true)
    assert.equal(preview.structuredContent?.preview.items[0]!.disposition, "apply")
    assert.equal(previewCalls, 1)
    assert.equal(saveCalls, 0)

    // Save mode calls saveStructure and polls until save results with matching requestedAt arrive
    phase = "save"
    const saved = await callTool<{
        queued: boolean
        requestedAt: number
        structure: DashboardStructure
    }>(handler, "neonflux_save_structure", { base: SAMPLE_BASE, draft: SAMPLE_DRAFT, waitMs: 2000 })
    assert.equal(saved.isError, undefined)
    assert.equal(saved.structuredContent?.queued, true)
    assert.equal(saved.structuredContent?.requestedAt, 2000)
    assert.equal(saved.structuredContent?.structure.save?.results[0]!.outcome, "applied")
    assert.equal(saveCalls, 1)
    assert.equal(readCalls, 5)
})

test("handles neonflux_list_roles timeouts, bot failures, and strict Mcp-Name header matching", async () => {
    let clock = 1_000_000
    let roleReadCalls = 0
    const timeoutHandler = createMcpHandler({
        origin: "https://neonflux.example",
        trustProxy: false,
        backend: fakeBackend({
            requestRoleRead: async () => {
                roleReadCalls++
                return { jobId: "read-role-timeout" }
            },
            readReadJob: async (_token, jobId) => ({ id: jobId, state: "queued" }),
        }),
        now: () => clock,
        sleep: async (ms) => {
            clock += ms
        },
        rateLimiters: {
            ip: createSlidingWindowRateLimiter({ limit: 60, windowMs: 60_000 }),
            token: createSlidingWindowRateLimiter({ limit: 120, windowMs: 60_000 }),
        },
    })

    // Mismatched or missing Mcp-Name header on neonflux_list_roles -> -32020 without invoking backend
    const wrongName = await timeoutHandler.handle(
        mcpRequest(
            {
                jsonrpc: "2.0",
                id: 1,
                method: "tools/call",
                params: v2Params({ name: "neonflux_list_roles", arguments: {} }),
            },
            { token: VALID_TOKEN, mcpName: "neonflux_list_channels" },
        ),
    )
    assert.equal(wrongName.status, 400)
    assert.equal(((await wrongName.json()) as { error: { code: number } }).error.code, -32020)
    assert.equal(roleReadCalls, 0)

    const missingName = await timeoutHandler.handle(
        mcpRequest(
            {
                jsonrpc: "2.0",
                id: 2,
                method: "tools/call",
                params: v2Params({ name: "neonflux_list_roles", arguments: {} }),
            },
            { token: VALID_TOKEN, mcpName: null },
        ),
    )
    assert.equal(missingName.status, 400)
    assert.equal(((await missingName.json()) as { error: { code: number } }).error.code, -32020)
    assert.equal(roleReadCalls, 0)

    // Queued role read that exceeds its lifetime surfaces a clean timeout tool error (504 path)
    const timedOut = await callTool(timeoutHandler, "neonflux_list_roles", {}, 3)
    assert.equal(timedOut.isError, true)
    assert.equal(clock, 1_000_000 + MCP_READ_JOB_EXPIRY_MS)
    assert.match(timedOut.content[0]!.text, /Bot did not answer role list in time/)
    assert.equal(roleReadCalls, 1)

    // Bot failure surfaces the backend error cleanly
    const failedHandler = makeHandler({
        readReadJob: async (_token, jobId) => ({
            id: jobId,
            state: "failed",
            error: "NeonFlux could not fetch server roles",
        }),
    })
    const failed = await callTool(failedHandler, "neonflux_list_roles", {}, 4)
    assert.equal(failed.isError, true)
    assert.equal(failed.content[0]!.text, "NeonFlux could not fetch server roles")
})

/** A refusal as Convex's HTTP client throws it: The data is structured, and the message holds the server's stack */
const refusal = (data: { status: number; error: string; creatorCheckDue?: boolean }) =>
    Object.assign(
        new ConvexError<typeof data | string>(
            `[Request ID: 1] Server Error\nUncaught ConvexError: ${JSON.stringify(data)}\n    at handler (../convex/dashboardMcp.ts:1:1)`,
        ),
        { data },
    )

test("A key in use asks for a check of its creator when the last one is old, once for many requests and never for a refused key that just asked", async () => {
    let clock = 1_000_000
    let checks = 0
    let refused: ReturnType<typeof refusal> | undefined
    const creatorChecks = new Map<string, number>()
    const handler = createMcpHandler({
        origin: "https://neonflux.example",
        trustProxy: false,
        now: () => clock,
        sleep: async () => {},
        creatorChecks,
        backend: fakeBackend({
            readBackups: async () => {
                if (refused) throw refused
                return { serverId: "10", plans: [] }
            },
            checkCreator: async () => {
                checks++
                return { nextAt: clock + 15 * 60_000 }
            },
        }),
    })
    for (let count = 0; count < 5; count++) await callTool(handler, "neonflux_list_backups")
    await callTool(handler, "neonflux_list_families")
    assert.equal(checks, 1)
    clock += 15 * 60_000 - 1
    await callTool(handler, "neonflux_list_backups")
    assert.equal(checks, 1)
    clock += 1
    await callTool(handler, "neonflux_list_backups")
    assert.equal(checks, 2)

    // The refusal says when to ask again, whatever this server remembers, and reaches the assistant without the server's stack
    refused = refusal({ status: 403, error: MCP_CREATOR_REFUSED })
    const answer = await callTool(handler, "neonflux_list_backups")
    assert.equal(answer.isError, true)
    assert.equal(answer.content[0]?.text, MCP_CREATOR_REFUSED)
    assert.equal(checks, 2)
    refused = refusal({ status: 403, error: MCP_CREATOR_REFUSED, creatorCheckDue: true })
    await callTool(handler, "neonflux_list_backups")
    assert.equal(checks, 3)
})

test("The check of a key's creator is handed to the request, since Cloudflare drops what is still running once the answer is out", async () => {
    let refused = false,
        finish = () => {}
    const kept: Promise<unknown>[] = [],
        handler = createMcpHandler({
            origin: "https://neonflux.example",
            trustProxy: false,
            creatorChecks: new Map(),
            backend: fakeBackend({
                readBackups: async () => {
                    if (refused) throw refusal({ status: 403, error: MCP_CREATOR_REFUSED, creatorCheckDue: true })
                    return { serverId: "10", plans: [] }
                },
                checkCreator: () =>
                    new Promise((resolve) => {
                        finish = () => resolve({ nextAt: Number.MAX_SAFE_INTEGER })
                    }),
            }),
        }),
        call = () =>
            handler.handle(
                Object.assign(
                    mcpRequest(
                        {
                            jsonrpc: "2.0",
                            id: 1,
                            method: "tools/call",
                            params: v2Params({ name: "neonflux_list_backups" }),
                        },
                        { token: VALID_TOKEN },
                    ),
                    { waitUntil: (work: Promise<unknown>) => void kept.push(work) },
                ),
            )
    // The answer does not wait for the check, which is still open and in the request's hands
    assert.equal((await call()).status, 200)
    assert.equal(kept.length, 1)
    finish()
    await kept[0]
    // A refused key asks the same way, so it works again once its creator may manage the server again
    refused = true
    await call()
    assert.equal(kept.length, 2)
})

test("A failed creator check never fails the request, waits a minute, and an unknown key asks for none", async () => {
    let clock = 1_000_000
    let checks = 0
    let known = true
    const handler = createMcpHandler({
        origin: "https://neonflux.example",
        trustProxy: false,
        now: () => clock,
        creatorChecks: new Map(),
        backend: fakeBackend({
            readBackups: async () => {
                if (!known) throw refusal({ status: 401, error: "MCP token expired or revoked" })
                return { serverId: "10", plans: [] }
            },
            checkCreator: async () => {
                checks++
                throw new Error("Too many live reads")
            },
        }),
    })
    assert.equal((await callTool(handler, "neonflux_list_backups")).isError, undefined)
    await callTool(handler, "neonflux_list_backups")
    assert.equal(checks, 1)
    clock += 60_000
    await callTool(handler, "neonflux_list_backups")
    assert.equal(checks, 2)
    clock += 60_000
    known = false
    const response = await handler.handle(
        mcpRequest(
            { jsonrpc: "2.0", id: 1, method: "tools/call", params: v2Params({ name: "neonflux_list_backups" }) },
            { token: VALID_TOKEN },
        ),
    )
    assert.equal(response.status, 401)
    assert.deepEqual(await response.json(), { error: "MCP token expired or revoked" })
    assert.equal(checks, 2)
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
