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
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react"
import { dashboardApi } from "./dashboard-api"
import type { SectionProps } from "./dashboard-sections"
import type { PickerOption } from "./fuzzy"
import type { ConnectionStatus } from "./live-client"
import { useLiveQuery } from "./live-query"
import { useAnimatedMount } from "./neonflux-art"
import { requestError } from "./request-error"
import { SearchPicker } from "./search-picker"
import { SectionSkeleton } from "./section-skeleton"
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
export function McpSection({
    client,
    sessionToken,
    serverId,
    connected,
    connectionStatus,
    catalog,
    catalogLoading,
}: SectionProps) {
    const { data: view, error } = useLiveQuery(client, dashboardApi.mcpList, { sessionToken, serverId })
    const status: ConnectionStatus = connectionStatus ?? (connected ? "live" : "offline")
    const isConnecting = !connected && (status === "connecting" || status === "reconnecting")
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

    const tokenPresence = useAnimatedMount(Boolean(revealedToken), 220)
    const lastTokenRef = useRef<{ token: string; name: string; scope: McpTokenScope } | null>(null)
    const prevServerIdRef = useRef(serverId)
    const serverChanged = prevServerIdRef.current !== serverId
    if (serverChanged) lastTokenRef.current = null
    else if (revealedToken) lastTokenRef.current = revealedToken
    else if (!tokenPresence.mounted) lastTokenRef.current = null

    useEffect(() => {
        if (prevServerIdRef.current === serverId) return
        prevServerIdRef.current = serverId
        lastTokenRef.current = null
        tokenPresence.closeNow()
        setRevealedToken(null)
    }, [serverId, tokenPresence.closeNow])

    const lockNotePresence = useAnimatedMount(readMessages, 260)
    const filterPresence = useAnimatedMount(readMessages, 260)
    const shownToken = serverChanged ? null : (revealedToken ?? lastTokenRef.current)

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
                    Connect AI clients to this server's settings. Each token only works for this server, logs changes to
                    the audit log, and stops working when revoked or expired
                </p>
                <p className="muted">
                    Security controls stay blocked over MCP regardless of access level: Anti-nuke, staff rights,
                    lockdown, jail, moderation rules, security alerts, setup presets, and private cases still require
                    the dashboard or chat
                </p>

                <div className="field-row">
                    <label>
                        MCP endpoint
                        <input readOnly value={endpoint} aria-label="MCP endpoint URL" />
                    </label>
                    <button
                        type="button"
                        className={`secondary copy-button${copied === "endpoint" ? " is-copied" : ""}`}
                        onClick={() => void copyText("endpoint", endpoint)}
                    >
                        {copied === "endpoint" ? "Copied" : "Copy URL"}
                    </button>
                </div>

                {tokenPresence.mounted && shownToken && (
                    <div
                        className="disclosure-collapse"
                        data-state={tokenPresence.state}
                        aria-hidden={tokenPresence.isClosing || undefined}
                        inert={tokenPresence.isClosing ? true : undefined}
                        onTransitionEnd={tokenPresence.onTransitionEnd}
                    >
                        <div className="disclosure-collapse-inner">
                            <div className="notice" role="status" aria-live="polite">
                                <p>
                                    <strong>
                                        New {shownToken.scope} token "{shownToken.name}" created
                                    </strong>{" "}
                                    Copy it now. It will not be shown again
                                </p>
                                <div className="field-row">
                                    <input
                                        readOnly
                                        value={shownToken.token}
                                        aria-label="New MCP bearer token"
                                        className="mono"
                                    />
                                    <button
                                        type="button"
                                        className={`copy-button${copied === "token" ? " is-copied" : ""}`}
                                        onClick={() => void copyText("token", shownToken.token)}
                                    >
                                        {copied === "token" ? "Copied" : "Copy token"}
                                    </button>
                                    <button type="button" className="secondary" onClick={() => setRevealedToken(null)}>
                                        Dismiss
                                    </button>
                                </div>
                                <pre className="code-block">{clientConfigSnippet(endpoint, shownToken.token)}</pre>
                                <button
                                    type="button"
                                    className={`secondary copy-button${copied === "snippet" ? " is-copied" : ""}`}
                                    onClick={() =>
                                        void copyText("snippet", clientConfigSnippet(endpoint, shownToken.token))
                                    }
                                >
                                    {copied === "snippet" ? "Copied config" : "Copy client JSON"}
                                </button>
                            </div>
                        </div>
                    </div>
                )}

                {formError && (
                    <p className="notice error" role="alert">
                        {formError}
                    </p>
                )}

                <form
                    data-connecting={isConnecting ? "true" : undefined}
                    onSubmit={(event) => void handleCreate(event)}
                >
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
                            <option value="read-write">Read and edit (can change allowed bot settings)</option>
                        </select>
                        {lockNotePresence.mounted && (
                            <span
                                className="disclosure-collapse"
                                data-state={lockNotePresence.state}
                                aria-hidden={lockNotePresence.isClosing || undefined}
                                inert={lockNotePresence.isClosing ? true : undefined}
                                onTransitionEnd={lockNotePresence.onTransitionEnd}
                            >
                                <span className="disclosure-collapse-inner">
                                    <span className="field-help">
                                        Locked to Read only while message reading is enabled so untrusted chat messages
                                        cannot change bot settings
                                    </span>
                                </span>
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

                        {filterPresence.mounted && (
                            <div
                                className="disclosure-collapse"
                                data-state={filterPresence.state}
                                aria-hidden={filterPresence.isClosing || undefined}
                                inert={filterPresence.isClosing ? true : undefined}
                                onTransitionEnd={filterPresence.onTransitionEnd}
                            >
                                <div className="disclosure-collapse-inner">
                                    <div className="mcp-filter-controls">
                                        <div className="mcp-filter-header">
                                            <span className="mcp-filter-label" id="mcp-filter-mode-label">
                                                Channel filter mode
                                            </span>
                                            <div
                                                className="mcp-filter-switch"
                                                data-active={channelFilterMode}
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
                                </div>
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
                            data-saving={creating ? "true" : undefined}
                            disabled={creating || !connected || activeCount >= MCP_MAX_TOKENS_PER_SERVER}
                        >
                            {creating ? "Creating…" : "Create MCP token"}
                        </button>
                    </div>
                </form>
            </section>

            <section
                className="panel"
                aria-labelledby="mcp-tokens-title"
                data-connecting={isConnecting ? "true" : undefined}
            >
                <h2 id="mcp-tokens-title">Tokens for this server</h2>
                {!view ? (
                    !error && <SectionSkeleton inline variant="compact" label="Loading MCP tokens…" />
                ) : tokens.length === 0 ? (
                    <p className="muted">No MCP tokens created for this server yet</p>
                ) : (
                    <ul className="list">
                        {tokens.map((row) => {
                            const status = tokenStatus(row, now)
                            const statusClass =
                                status === "active"
                                    ? "state-tag on"
                                    : status === "revoked"
                                      ? "state-tag danger"
                                      : "state-tag off"
                            const statusLabel = status[0]!.toUpperCase() + status.slice(1)
                            const msgBadge = tokenMessageBadge(row)
                            return (
                                <li key={row.id} className="list-row">
                                    <div>
                                        <strong>{row.name}</strong> <code>{row.tokenPrefix}…</code>{" "}
                                        <span className="meta-tag">{row.scope}</span>{" "}
                                        {msgBadge && <span className="meta-tag">{msgBadge}</span>}{" "}
                                        <span className={statusClass}>{statusLabel}</span>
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
                                            className="secondary danger-secondary"
                                            data-saving={revokingId === row.id ? "true" : undefined}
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
                <h2 id="mcp-client-title">Client setup example</h2>
                <p className="muted">Add this to your MCP client config and replace the placeholder with your token</p>
                <pre className="code-block">{clientConfigSnippet(endpoint, "<your-mcp-token>")}</pre>
            </section>
        </>
    )
}
