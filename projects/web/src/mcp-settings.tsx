import {
    MCP_DEFAULT_TTL_DAYS,
    MCP_MAX_FILTER_CHANNELS,
    MCP_MAX_TOKENS_PER_SERVER,
    MCP_NAME_MAX_LENGTH,
    type McpChannelFilterMode,
    type McpTokenScope,
    type McpTokenSummary,
} from "@neonflux/contracts/mcp"
import type { DashboardCatalog } from "@neonflux/backend/dashboard-contracts"
import { useMemo, useState, type FormEvent } from "react"
import { dashboardApi } from "./dashboard-api"
import type { SectionProps } from "./dashboard-sections"
import type { PickerOption } from "./fuzzy"
import { useLiveQuery } from "./live-query"
import { requestError } from "./request-error"
import { SearchPicker } from "./search-picker"
import { localTime } from "./time"

const TTL_CHOICES = [7, 30, 60, 90] as const
const READABLE_CHANNEL_TYPES = new Set([0, 5, 15, 16])

function mcpEndpointUrl(): string {
    if (typeof window !== "undefined" && window.location?.origin) return `${window.location.origin}/api/mcp`
    return "/api/mcp"
}

function clientConfigSnippet(endpoint: string, token: string): string {
    return JSON.stringify(
        {
            mcpServers: {
                neonflux: {
                    type: "http",
                    url: endpoint,
                    headers: {
                        Authorization: `Bearer ${token}`,
                    },
                },
            },
        },
        null,
        2,
    )
}

function tokenStatus(row: McpTokenSummary, now: number): "active" | "revoked" | "expired" {
    if (row.revokedAt !== undefined) return "revoked"
    if (row.expiresAt <= now) return "expired"
    return "active"
}

function channelFilterOptions(catalog?: DashboardCatalog): PickerOption[] {
    if (!catalog) return []
    const categories = catalog.channels
        .filter((channel) => channel.type === 4)
        .map((channel) => ({ id: channel.id, name: `Category: ${channel.name}` }))
    const channels = catalog.channels
        .filter((channel) => READABLE_CHANNEL_TYPES.has(channel.type))
        .map((channel) => ({ id: channel.id, name: `#${channel.name}` }))
    return [...categories, ...channels]
}

function tokenMessageBadge(row: McpTokenSummary): string | null {
    if (!row.readMessages) return null
    if (row.channelIds.length === 0) return "messages: all readable"
    const label = row.channelFilterMode === "denylist" ? "blacklist" : "whitelist"
    return `messages: ${label} (${row.channelIds.length})`
}

/** Dashboard section for creating, copying and revoking scoped per-server MCP bearer tokens */
export function McpSection({ client, sessionToken, serverId, connected, catalog, catalogLoading }: SectionProps) {
    const { data: view, error } = useLiveQuery(client, dashboardApi.mcpList, { sessionToken, serverId })
    const [name, setName] = useState("")
    const [scope, setScope] = useState<McpTokenScope>("read")
    const [ttlDays, setTtlDays] = useState<number>(MCP_DEFAULT_TTL_DAYS)
    const [readMessages, setReadMessages] = useState(false)
    const [channelFilterMode, setChannelFilterMode] = useState<McpChannelFilterMode>("allowlist")
    const [channelIds, setChannelIds] = useState<string[]>([])
    const [creating, setCreating] = useState(false)
    const [revokingId, setRevokingId] = useState<string | null>(null)
    const [formError, setFormError] = useState<string | null>(null)
    const [revealedToken, setRevealedToken] = useState<{ token: string; name: string; scope: McpTokenScope } | null>(
        null,
    )
    const [copied, setCopied] = useState<"endpoint" | "token" | "snippet" | null>(null)

    const filterOptions = useMemo(() => channelFilterOptions(catalog), [catalog])
    const endpoint = mcpEndpointUrl()
    const now = Date.now()
    const tokens = view?.tokens ?? []
    const activeCount = tokens.filter((row) => tokenStatus(row, now) === "active").length

    const toggleReadMessages = (next: boolean) => {
        setReadMessages(next)
        // Message-reading tokens stay strictly read-only so untrusted chat messages cannot hijack setting writes
        if (next && scope === "read-write") setScope("read")
    }

    const copyText = async (kind: "endpoint" | "token" | "snippet", value: string) => {
        try {
            await navigator.clipboard.writeText(value)
            setCopied(kind)
            window.setTimeout(() => setCopied((current) => (current === kind ? null : current)), 2000)
        } catch {
            setFormError("Copy failed. Select the text and copy it manually")
        }
    }

    const handleCreate = async (event: FormEvent) => {
        event.preventDefault()
        setFormError(null)
        const trimmed = name.trim()
        if (!trimmed) {
            setFormError("Enter a token label first")
            return
        }
        if (readMessages && channelIds.length > MCP_MAX_FILTER_CHANNELS) {
            setFormError(`Select at most ${MCP_MAX_FILTER_CHANNELS} channels or categories`)
            return
        }
        setCreating(true)
        try {
            const effectiveScope: McpTokenScope = readMessages ? "read" : scope
            const created = await client.action(dashboardApi.mcpCreate, {
                sessionToken,
                serverId,
                name: trimmed,
                scope: effectiveScope,
                ttlDays,
                ...(readMessages ? { readMessages: true, channelFilterMode, channelIds } : { readMessages: false }),
            })
            setRevealedToken({ token: created.token, name: created.record.name, scope: created.record.scope })
            setName("")
            setChannelIds([])
        } catch (err) {
            setFormError(requestError(err, "Could not create MCP token"))
        } finally {
            setCreating(false)
        }
    }

    const handleRevoke = async (row: McpTokenSummary) => {
        setFormError(null)
        setRevokingId(row.id)
        try {
            await client.action(dashboardApi.mcpRevoke, {
                sessionToken,
                serverId,
                tokenId: row.id,
            })
        } catch (err) {
            setFormError(requestError(err, "Could not revoke MCP token"))
        } finally {
            setRevokingId(null)
        }
    }

    const filterHelp =
        channelIds.length === 0
            ? `Empty ${channelFilterMode === "allowlist" ? "whitelist" : "blacklist"}: AI can read every channel both NeonFlux and the token creator can read`
            : channelFilterMode === "allowlist"
              ? `Whitelist active: AI can only read messages in the ${channelIds.length} selected channel${channelIds.length === 1 ? "" : "s"} or categor${channelIds.length === 1 ? "y" : "ies"}`
              : `Blacklist active: AI can read every readable channel except the ${channelIds.length} excluded channel${channelIds.length === 1 ? "" : "s"} or categor${channelIds.length === 1 ? "y" : "ies"}`

    return (
        <>
            {error && (
                <p className="notice error" role="alert">
                    Live MCP token data is unavailable. Refresh sign-in or check server permissions
                </p>
            )}

            <section className="panel" aria-labelledby="mcp-title">
                <h2 id="mcp-title">MCP access</h2>
                <p className="muted">
                    Connect MCP v2 (2026-07-28) AI clients directly to this server's NeonFlux dashboard over stateless
                    Streamable HTTP. Each token stays bound to this server, records every change in the audit log and
                    stops working immediately when revoked or expired
                </p>
                <p className="muted">
                    Security-sensitive controls stay blocked over MCP regardless of token scope: Anti-nuke, bot-only
                    staff rights, server lockdown, jail, moderation rules, security alerts, setup presets and private
                    moderation cases still require the dashboard or chat
                </p>

                <div className="field-row">
                    <label>
                        MCP endpoint
                        <input readOnly value={endpoint} aria-label="MCP endpoint URL" />
                    </label>
                    <button type="button" className="secondary" onClick={() => void copyText("endpoint", endpoint)}>
                        {copied === "endpoint" ? "Copied" : "Copy URL"}
                    </button>
                </div>

                {revealedToken && (
                    <div className="notice" role="status" aria-live="polite">
                        <p>
                            <strong>
                                New {revealedToken.scope} token "{revealedToken.name}" created
                            </strong>{" "}
                            Copy it now because NeonFlux stores only its hash and never displays it again
                        </p>
                        <div className="field-row">
                            <input
                                readOnly
                                value={revealedToken.token}
                                aria-label="New MCP bearer token"
                                className="mono"
                            />
                            <button type="button" onClick={() => void copyText("token", revealedToken.token)}>
                                {copied === "token" ? "Copied" : "Copy token"}
                            </button>
                            <button type="button" className="secondary" onClick={() => setRevealedToken(null)}>
                                Dismiss
                            </button>
                        </div>
                        <pre className="code-block">{clientConfigSnippet(endpoint, revealedToken.token)}</pre>
                        <button
                            type="button"
                            className="secondary"
                            onClick={() => void copyText("snippet", clientConfigSnippet(endpoint, revealedToken.token))}
                        >
                            {copied === "snippet" ? "Copied config" : "Copy client JSON"}
                        </button>
                    </div>
                )}

                {formError && (
                    <p className="notice error" role="alert">
                        {formError}
                    </p>
                )}

                <form onSubmit={(event) => void handleCreate(event)}>
                    <h3>Create token</h3>
                    <label>
                        Label
                        <input
                            required
                            maxLength={MCP_NAME_MAX_LENGTH}
                            placeholder="Claude Desktop or T3 Code"
                            value={name}
                            disabled={creating || !connected || activeCount >= MCP_MAX_TOKENS_PER_SERVER}
                            onChange={(event) => setName(event.target.value)}
                        />
                        <span className="field-help">
                            Shown beside every audit log entry made with this token ({activeCount} of{" "}
                            {MCP_MAX_TOKENS_PER_SERVER} active)
                        </span>
                    </label>
                    <label>
                        Access level
                        <select
                            value={readMessages ? "read" : scope}
                            disabled={creating || !connected || readMessages}
                            onChange={(event) => setScope(event.target.value === "read-write" ? "read-write" : "read")}
                        >
                            <option value="read">Read only (overview, health checks, settings, audit log)</option>
                            <option value="read-write">
                                Read and configure (also edits allowed bot features through revision-checked jobs)
                            </option>
                        </select>
                        {readMessages && (
                            <span className="field-help">
                                Locked to Read only while message reading is enabled so untrusted chat messages cannot
                                change bot settings
                            </span>
                        )}
                    </label>

                    <div className="mcp-message-box">
                        <label className="checkbox-row">
                            <input
                                type="checkbox"
                                checked={readMessages}
                                disabled={creating || !connected}
                                onChange={(event) => toggleReadMessages(event.target.checked)}
                            />
                            <span>Allow reading Fluxer channel messages and active forum/thread posts</span>
                        </label>
                        <span className="field-help">
                            Both NeonFlux and the manager who creates this token must have View channel and Read message
                            history on a channel
                        </span>

                        {readMessages && (
                            <div className="mcp-filter-controls">
                                <div className="mcp-filter-header">
                                    <span className="mcp-filter-label" id="mcp-filter-mode-label">
                                        Channel filter mode
                                    </span>
                                    <div
                                        className="mcp-filter-switch"
                                        role="radiogroup"
                                        aria-labelledby="mcp-filter-mode-label"
                                    >
                                        <button
                                            type="button"
                                            role="radio"
                                            aria-checked={channelFilterMode === "allowlist"}
                                            disabled={creating || !connected}
                                            className={`mcp-mode-btn is-allow ${
                                                channelFilterMode === "allowlist" ? "is-active" : "is-muted"
                                            }`}
                                            onClick={() => setChannelFilterMode("allowlist")}
                                        >
                                            <span className="mcp-mode-dot" aria-hidden="true" />
                                            Whitelist
                                        </button>
                                        <button
                                            type="button"
                                            role="radio"
                                            aria-checked={channelFilterMode === "denylist"}
                                            disabled={creating || !connected}
                                            className={`mcp-mode-btn is-deny ${
                                                channelFilterMode === "denylist" ? "is-active" : "is-muted"
                                            }`}
                                            onClick={() => setChannelFilterMode("denylist")}
                                        >
                                            <span className="mcp-mode-dot" aria-hidden="true" />
                                            Blacklist
                                        </button>
                                    </div>
                                </div>

                                <SearchPicker
                                    label={
                                        channelFilterMode === "allowlist"
                                            ? "Whitelisted channels and categories (leave empty for all readable)"
                                            : "Blacklisted channels and categories (leave empty for none)"
                                    }
                                    options={filterOptions}
                                    value={channelIds}
                                    onChange={(next) => setChannelIds(next.slice(0, MCP_MAX_FILTER_CHANNELS))}
                                    multiple
                                    catalog
                                    allowManual
                                    loading={catalogLoading}
                                    disabled={creating || !connected}
                                />
                                <span className="field-help">{filterHelp}</span>
                            </div>
                        )}
                    </div>

                    <label>
                        Expires after
                        <select
                            value={ttlDays}
                            disabled={creating || !connected}
                            onChange={(event) => setTtlDays(Number(event.target.value))}
                        >
                            {TTL_CHOICES.map((days) => (
                                <option key={days} value={days}>
                                    {days} days
                                </option>
                            ))}
                        </select>
                    </label>
                    <div className="actions">
                        <button
                            type="submit"
                            disabled={creating || !connected || activeCount >= MCP_MAX_TOKENS_PER_SERVER}
                        >
                            {creating ? "Creating…" : "Create MCP token"}
                        </button>
                    </div>
                </form>
            </section>

            <section className="panel" aria-labelledby="mcp-tokens-title">
                <h3 id="mcp-tokens-title">Tokens for this server</h3>
                {!view ? (
                    <p role="status">Loading MCP tokens…</p>
                ) : tokens.length === 0 ? (
                    <p className="muted">No MCP tokens created for this server yet</p>
                ) : (
                    <ul className="list">
                        {tokens.map((row) => {
                            const status = tokenStatus(row, now)
                            const msgBadge = tokenMessageBadge(row)
                            return (
                                <li key={row.id} className="list-row">
                                    <div>
                                        <strong>{row.name}</strong> <code>{row.tokenPrefix}…</code>{" "}
                                        <span className="pill">{row.scope}</span>{" "}
                                        {msgBadge && <span className="pill">{msgBadge}</span>}{" "}
                                        <span className="pill">{status}</span>
                                        <div className="muted">
                                            Created by {row.createdByUserName} on {localTime(row.createdAt)} · Expires{" "}
                                            {localTime(row.expiresAt)}
                                            {row.lastUsedAt !== undefined
                                                ? ` · Last used ${localTime(row.lastUsedAt)}`
                                                : ""}
                                        </div>
                                    </div>
                                    {status === "active" && (
                                        <button
                                            type="button"
                                            className="secondary danger"
                                            disabled={!connected || revokingId === row.id}
                                            onClick={() => void handleRevoke(row)}
                                        >
                                            {revokingId === row.id ? "Revoking…" : "Revoke"}
                                        </button>
                                    )}
                                </li>
                            )
                        })}
                    </ul>
                )}
            </section>

            <section className="panel" aria-labelledby="mcp-client-title">
                <h3 id="mcp-client-title">Client setup example</h3>
                <p className="muted">
                    Use this configuration with MCP v2 (2026-07-28) clients that support stateless Streamable HTTP
                    servers, replacing the placeholder with a token created above
                </p>
                <pre className="code-block">{clientConfigSnippet(endpoint, "<your-mcp-token>")}</pre>
            </section>
        </>
    )
}
