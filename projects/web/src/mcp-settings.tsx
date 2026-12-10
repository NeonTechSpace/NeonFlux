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
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react"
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

type TokenMode = "read-write" | "read" | "read-messages"

interface TokenModeOption {
    readonly id: TokenMode
    readonly title: string
    readonly tag: string
    readonly description: string
    readonly chips: readonly string[]
    readonly submitLabel: string
}

const TOKEN_MODES: readonly TokenModeOption[] = [
    {
        id: "read-write",
        title: "Read and edit",
        tag: "Full dashboard parity",
        description:
            "Manage all server settings, reaction roles, autorole, verification, sending messages and embeds, channel logs, analytics, and server structure. Chat reading stays off for prompt-injection safety",
        chips: ["All 37 config families", "Roles, messages & logs", "Analytics & structure"],
        submitLabel: "Create read-and-edit token",
    },
    {
        id: "read",
        title: "Read only",
        tag: "Inspect safely",
        description:
            "View all server settings, channels, roles, structure, analytics, recovery inbox, health checks, and audit log details without changing anything",
        chips: ["Inspect all settings", "Channels, roles & structure", "Analytics, recovery & audit"],
        submitLabel: "Create read-only token",
    },
    {
        id: "read-messages",
        title: "Read + chat messages",
        tag: "Read-only + chat",
        description:
            "Read-only access plus reading Fluxer messages and active forum posts. Stays read-only for prompt-injection safety",
        chips: ["Inspect all settings", "Read chat & threads", "Channel filter"],
        submitLabel: "Create message-reading token",
    },
]

interface RevealedToken {
    token: string
    name: string
    scope: McpTokenScope
    readMessages: boolean
}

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

function tokenScopeLabel(scope: McpTokenScope): string {
    return scope === "read-write" ? "Read & edit" : "Read only"
}

function revealedTokenLabel(token: Pick<RevealedToken, "scope" | "readMessages">): string {
    if (token.readMessages) return "Read + chat messages"
    return tokenScopeLabel(token.scope)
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
    const [mode, setMode] = useState<TokenMode>("read")
    const [ttlDays, setTtlDays] = useState<number>(MCP_DEFAULT_TTL_DAYS)
    const [channelFilterMode, setChannelFilterMode] = useState<McpChannelFilterMode>("allowlist")
    const [channelIds, setChannelIds] = useState<string[]>([])
    const [creating, setCreating] = useState(false)
    const [revokingIds, setRevokingIds] = useState<ReadonlySet<string>>(() => new Set())
    const [formError, setFormError] = useState<string | null>(null)
    const [revealedToken, setRevealedToken] = useState<RevealedToken | null>(null)
    const [copied, setCopied] = useState<"endpoint" | "card-endpoint" | "token" | "snippet" | null>(null)
    const modeRefs = useRef<Partial<Record<TokenMode, HTMLButtonElement | null>>>({})
    const copyTimerRef = useRef<number | null>(null)
    const mountedRef = useRef(true)
    const creatingRef = useRef(false)
    const revokingIdsRef = useRef(new Set<string>())

    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
            creatingRef.current = false
            revokingIdsRef.current.clear()
            if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
        }
    }, [])

    const tokenPresence = useAnimatedMount(Boolean(revealedToken), 220)
    const lastTokenRef = useRef<RevealedToken | null>(null)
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

    const readMessages = mode === "read-messages"
    const effectiveScope: McpTokenScope = mode === "read-write" ? "read-write" : "read"
    const activeMode = TOKEN_MODES.find((option) => option.id === mode) ?? TOKEN_MODES[1]!
    const filterPresence = useAnimatedMount(readMessages, 260)
    const shownToken = serverChanged ? null : (revealedToken ?? lastTokenRef.current)

    const filterOptions = useMemo(() => channelFilterOptions(catalog), [catalog])
    const endpoint = mcpEndpointUrl()
    const now = Date.now()
    const tokens = view?.tokens ?? []
    const activeCount = tokens.filter((row) => tokenStatus(row, now) === "active").length

    const copyText = async (kind: "endpoint" | "card-endpoint" | "token" | "snippet", value: string) => {
        try {
            await navigator.clipboard.writeText(value)
            if (!mountedRef.current) return
            setCopied(kind)
            if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
            copyTimerRef.current = window.setTimeout(() => {
                copyTimerRef.current = null
                if (mountedRef.current) setCopied((current) => (current === kind ? null : current))
            }, 2000)
        } catch {
            if (mountedRef.current) setFormError("Copy failed. Select the text and copy it manually")
        }
    }

    const handleModeKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
        if (
            event.key !== "ArrowRight" &&
            event.key !== "ArrowDown" &&
            event.key !== "ArrowLeft" &&
            event.key !== "ArrowUp"
        )
            return
        event.preventDefault()
        const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : -1
        const next = TOKEN_MODES[(index + step + TOKEN_MODES.length) % TOKEN_MODES.length]!
        setMode(next.id)
        modeRefs.current[next.id]?.focus()
    }

    const handleCreate = async (event: FormEvent) => {
        event.preventDefault()
        if (creatingRef.current || !connected) return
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
        creatingRef.current = true
        setCreating(true)
        try {
            const created = await client.action(dashboardApi.mcpCreate, {
                sessionToken,
                serverId,
                name: trimmed,
                scope: effectiveScope,
                ttlDays,
                ...(readMessages ? { readMessages: true, channelFilterMode, channelIds } : { readMessages: false }),
            })
            if (!mountedRef.current) return
            setRevealedToken({
                token: created.token,
                name: created.record.name,
                scope: created.record.scope,
                readMessages: created.record.readMessages,
            })
            setName("")
            setChannelIds([])
        } catch (err) {
            if (mountedRef.current) setFormError(requestError(err, "Could not create MCP token"))
        } finally {
            creatingRef.current = false
            if (mountedRef.current) setCreating(false)
        }
    }

    const handleRevoke = async (row: McpTokenSummary) => {
        if (!connected || revokingIdsRef.current.has(row.id)) return
        revokingIdsRef.current.add(row.id)
        setFormError(null)
        setRevokingIds((prev) => {
            const next = new Set(prev)
            next.add(row.id)
            return next
        })
        try {
            await client.action(dashboardApi.mcpRevoke, {
                sessionToken,
                serverId,
                tokenId: row.id,
            })
        } catch (err) {
            if (mountedRef.current) setFormError(requestError(err, "Could not revoke MCP token"))
        } finally {
            revokingIdsRef.current.delete(row.id)
            if (mountedRef.current) {
                setRevokingIds((prev) => {
                    if (!prev.has(row.id)) return prev
                    const next = new Set(prev)
                    next.delete(row.id)
                    return next
                })
            }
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
                    Connect AI clients to this server's NeonFlux dashboard over MCP. Each token only works for this
                    server, checks the token creator's live Fluxer permissions, logs every change to the audit log, and
                    stops working when revoked or expired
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

                <details className="mcp-capabilities-details">
                    <summary>What MCP tokens can and cannot access</summary>
                    <ul className="mcp-capabilities-list">
                        <li>
                            <strong>Included on every token</strong>
                            <span>
                                Overview, health checks, server channels and roles, all 37 config families, roles,
                                channel logs, analytics, structure, recovery inbox, audit log details, and backup
                                metadata
                            </span>
                        </li>
                        <li>
                            <strong>Added by Read and edit</strong>
                            <span>
                                Full dashboard parity across all server settings, reaction roles, autorole,
                                verification, sending messages and embeds, channel logs, analytics, and server
                                structure. Every change checks the token creator's live Fluxer permissions and writes to
                                the audit log
                            </span>
                        </li>
                        <li>
                            <strong>Added by Read + chat messages</strong>
                            <span>
                                Reading recent messages and active threads or forum posts, filtered by whitelist or
                                blacklist. Stays read-only for prompt-injection safety (create a separate Read and edit
                                token for edits)
                            </span>
                        </li>
                        <li>
                            <strong>Always dashboard or chat only</strong>
                            <span>
                                Private moderation cases, appeals, member history, anti-nuke incidents, member personal
                                data, server exports, and backup restore confirmation
                            </span>
                        </li>
                    </ul>
                </details>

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
                                        New {revealedTokenLabel(shownToken)} token "{shownToken.name}" created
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
                                <div className="mcp-revealed-actions">
                                    <button
                                        type="button"
                                        className={`secondary copy-button${copied === "snippet" ? " is-copied" : ""}`}
                                        onClick={() =>
                                            void copyText("snippet", clientConfigSnippet(endpoint, shownToken.token))
                                        }
                                    >
                                        {copied === "snippet" ? "Copied config" : "Copy client JSON"}
                                    </button>
                                    <button
                                        type="button"
                                        className={`secondary copy-button${copied === "card-endpoint" ? " is-copied" : ""}`}
                                        onClick={() => void copyText("card-endpoint", endpoint)}
                                    >
                                        {copied === "card-endpoint" ? "Copied" : "Copy URL"}
                                    </button>
                                </div>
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

                    <div className="mcp-mode-fieldset">
                        <span className="mcp-mode-label" id="mcp-mode-label">
                            Token access mode
                        </span>
                        <div className="mcp-mode-grid" role="radiogroup" aria-label="Token access mode">
                            {TOKEN_MODES.map((option, index) => {
                                const selected = mode === option.id
                                const titleId = `mcp-mode-${option.id}-title`
                                const descId = `mcp-mode-${option.id}-desc`
                                return (
                                    <button
                                        key={option.id}
                                        ref={(node) => {
                                            modeRefs.current[option.id] = node
                                        }}
                                        type="button"
                                        role="radio"
                                        aria-checked={selected}
                                        aria-labelledby={titleId}
                                        aria-describedby={descId}
                                        data-mode={option.id}
                                        disabled={creating || !connected}
                                        className={`mcp-mode-card${selected ? " is-selected" : ""}`}
                                        onClick={() => setMode(option.id)}
                                        onKeyDown={(event) => handleModeKeyDown(event, index)}
                                    >
                                        <span className="mcp-mode-card-head">
                                            <span className="mcp-mode-card-title-row">
                                                <span className="mcp-mode-radio" aria-hidden="true" />
                                                <span id={titleId} className="mcp-mode-title">
                                                    {option.title}
                                                </span>
                                            </span>
                                            <span className="mcp-mode-tag">{option.tag}</span>
                                        </span>
                                        <span id={descId} className="mcp-mode-desc">
                                            {option.description}
                                        </span>
                                        <span className="mcp-mode-chips">
                                            {option.chips.map((chip) => (
                                                <span key={chip} className="mcp-mode-chip">
                                                    {chip}
                                                </span>
                                            ))}
                                        </span>
                                    </button>
                                )
                            })}
                        </div>
                    </div>

                    {filterPresence.mounted && (
                        <div
                            className="disclosure-collapse"
                            data-state={filterPresence.state}
                            aria-hidden={filterPresence.isClosing || undefined}
                            inert={filterPresence.isClosing ? true : undefined}
                            onTransitionEnd={filterPresence.onTransitionEnd}
                        >
                            <div className="disclosure-collapse-inner">
                                <div className="mcp-message-box">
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
                                        <span className="field-help">
                                            Both NeonFlux and the manager who creates this token must have View channel
                                            and Read message history on a channel
                                        </span>
                                        <p className="mcp-mode-tip">
                                            Want both chat reading and config editing? Create one Read + chat messages
                                            token and one Read and edit token
                                        </p>
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}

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
                            {creating ? "Creating…" : activeMode.submitLabel}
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
                            const isRevoking = revokingIds.has(row.id)
                            return (
                                <li key={row.id} className="list-row">
                                    <div>
                                        <strong>{row.name}</strong> <code>{row.tokenPrefix}…</code>{" "}
                                        <span className="meta-tag">{tokenScopeLabel(row.scope)}</span>{" "}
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
                                            data-saving={isRevoking ? "true" : undefined}
                                            disabled={!connected || isRevoking}
                                            onClick={() => void handleRevoke(row)}
                                        >
                                            {isRevoking ? "Revoking…" : "Revoke"}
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
