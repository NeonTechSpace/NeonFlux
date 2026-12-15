import {
    MCP_DEFAULT_TTL_DAYS,
    MCP_MAX_FILTER_CHANNELS,
    MCP_MAX_TOKENS_PER_SERVER,
    MCP_NAME_MAX_LENGTH,
    type McpChannelFilterMode,
    type McpTokenScope,
    type McpTokenSummary,
} from "@neonflux/contracts/mcp-constants"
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
    readonly description: string
    readonly submitLabel: string
}

const TOKEN_MODES: readonly TokenModeOption[] = [
    {
        id: "read",
        title: "Read only",
        description: "Inspect settings, channels, roles and reports. No edits or chat history",
        submitLabel: "Create read-only token",
    },
    {
        id: "read-messages",
        title: "Read settings and chat",
        description: "Also read messages in allowed channels and threads. No edits or sending messages",
        submitLabel: "Create message-reading token",
    },
    {
        id: "read-write",
        title: "Read and edit",
        description: "Change settings, send messages and reorganize channels. No chat history",
        submitLabel: "Create read-and-edit token",
    },
]

interface RevealedToken {
    id: string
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

function tokenModeLabel(token: Pick<RevealedToken, "scope" | "readMessages">): string {
    const mode = token.readMessages ? "read-messages" : token.scope
    return TOKEN_MODES.find((option) => option.id === mode)!.title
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
    if (row.channelIds.length === 0) return "All readable channels"
    const label = row.channelFilterMode === "denylist" ? "Except selected" : "Only selected"
    return `${label} (${row.channelIds.length})`
}

function TokenActions({
    row,
    client,
    sessionToken,
    serverId,
    connected,
}: Pick<SectionProps, "client" | "sessionToken" | "serverId" | "connected"> & { row: McpTokenSummary }) {
    const [draft, setDraft] = useState<string | null>(null)
    const [confirming, setConfirming] = useState(false)
    const revoke = useRef<HTMLButtonElement>(null)
    const cancelRevoke = useRef<HTMLButtonElement>(null)
    const [pending, setPending] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const input = useRef<HTMLInputElement>(null)
    const rename = useRef<HTMLButtonElement>(null)
    const editing = draft !== null
    const name = draft?.trim() ?? ""
    const canSave = connected && !pending && !!name && name !== row.name

    const restoreFocus = useRef<"rename" | "revoke" | null>(null)
    const close = () => {
        restoreFocus.current = confirming ? "revoke" : "rename"
        setConfirming(false)
        setDraft(null)
        setError(null)
    }

    useEffect(() => {
        if (editing) {
            input.current?.focus()
            input.current?.select()
        } else if (confirming) {
            cancelRevoke.current?.focus()
        } else if (restoreFocus.current) {
            const target = restoreFocus.current === "revoke" ? revoke : rename
            restoreFocus.current = null
            target.current?.focus()
        }
    }, [editing, confirming])

    const submit = async (action: "rename" | "revoke") => {
        if (pending || !connected || (action === "rename" ? !canSave : !confirming)) return
        setPending(true)
        setError(null)
        const args = { sessionToken, serverId, tokenId: row.id }
        try {
            if (action === "rename") await client.action(dashboardApi.mcpRename, { ...args, name })
            else await client.action(dashboardApi.mcpRevoke, args)
            close()
        } catch (err) {
            setError(requestError(err, editing ? "Could not rename MCP token" : "Could not revoke MCP token"))
        } finally {
            setPending(false)
        }
    }

    return (
        <>
            {!editing && !confirming && (
                <span className="mcp-token-actions">
                    <button
                        type="button"
                        ref={rename}
                        className="secondary"
                        disabled={!connected || pending}
                        onClick={() => {
                            setError(null)
                            setDraft(row.name)
                        }}
                    >
                        Rename
                    </button>
                    <button
                        type="button"
                        className="secondary danger-secondary"
                        ref={revoke}
                        disabled={!connected || pending}
                        onClick={() => setConfirming(true)}
                    >
                        Revoke
                    </button>
                </span>
            )}
            {confirming && (
                <div
                    className="notice"
                    role="group"
                    aria-label={`Revoke ${row.name}`}
                    onKeyDown={(event) => {
                        if (event.key === "Escape" && !pending) {
                            event.preventDefault()
                            close()
                        }
                    }}
                >
                    <p>
                        Revoke <strong>{row.name}</strong>? Clients using this token will lose access immediately
                    </p>
                    <div className="mcp-token-actions">
                        <button
                            ref={cancelRevoke}
                            type="button"
                            className="secondary"
                            disabled={pending}
                            onClick={close}
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            className="secondary danger-secondary"
                            disabled={!connected || pending}
                            data-saving={pending ? "true" : undefined}
                            onClick={() => void submit("revoke")}
                        >
                            {pending ? "Revoking…" : "Confirm revoke"}
                        </button>
                    </div>
                </div>
            )}
            {editing && (
                <form
                    className="mcp-token-rename"
                    onSubmit={(event) => {
                        event.preventDefault()
                        void submit("rename")
                    }}
                    onKeyDown={(event) => {
                        if (event.key === "Escape" && !pending && !event.nativeEvent.isComposing) {
                            event.preventDefault()
                            close()
                        }
                    }}
                >
                    <label>
                        Token label
                        <input
                            ref={input}
                            value={draft}
                            required
                            maxLength={MCP_NAME_MAX_LENGTH}
                            disabled={pending}
                            onChange={(event) => {
                                setDraft(event.target.value)
                                setError(null)
                            }}
                        />
                    </label>
                    <span className="mcp-token-actions">
                        <button type="submit" disabled={!canSave} data-saving={pending ? "true" : undefined}>
                            {pending ? "Saving…" : "Save"}
                        </button>
                        <button type="button" className="secondary" disabled={pending} onClick={close}>
                            Cancel
                        </button>
                    </span>
                </form>
            )}
            {error && (
                <p className="notice error" role="alert">
                    {error}
                </p>
            )}
        </>
    )
}

/** Dashboard section for creating, copying, renaming and revoking scoped per-server MCP bearer tokens */
export function McpSection(props: SectionProps) {
    return <ServerTokens key={props.serverId} {...props} />
}

function ServerTokens({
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
    const [allReadable, setAllReadable] = useState(false)
    const [channelIds, setChannelIds] = useState<string[]>([])
    const [creating, setCreating] = useState(false)
    const [formError, setFormError] = useState<string | null>(null)
    const tokenInput = useRef<HTMLInputElement>(null)
    const [revealedToken, setRevealedToken] = useState<RevealedToken | null>(null)
    const [copied, setCopied] = useState<"endpoint" | "card-endpoint" | "token" | "snippet" | null>(null)
    const modeRefs = useRef<Partial<Record<TokenMode, HTMLButtonElement | null>>>({})
    const copyTimerRef = useRef<number | null>(null)
    const mountedRef = useRef(true)
    const creatingRef = useRef(false)

    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
            creatingRef.current = false
            if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
        }
    }, [])

    const tokenPresence = useAnimatedMount(Boolean(revealedToken), 220)
    useEffect(() => {
        if (revealedToken && tokenPresence.mounted) tokenInput.current?.focus()
    }, [revealedToken, tokenPresence.mounted])
    const lastTokenRef = useRef<RevealedToken | null>(null)
    if (revealedToken) lastTokenRef.current = revealedToken
    else if (!tokenPresence.mounted) lastTokenRef.current = null

    const readMessages = mode === "read-messages"
    const effectiveScope: McpTokenScope = mode === "read-write" ? "read-write" : "read"
    const activeMode = TOKEN_MODES.find((option) => option.id === mode) ?? TOKEN_MODES[0]!
    const needsConfirmation = readMessages && channelIds.length === 0 && !allReadable
    const filterPresence = useAnimatedMount(readMessages, 260)
    const shownToken = revealedToken ?? lastTokenRef.current

    const filterOptions = useMemo(() => channelFilterOptions(catalog), [catalog])
    const endpoint = mcpEndpointUrl()
    const now = Date.now()
    const tokens = view?.tokens ?? []
    const active = tokens.filter((row) => tokenStatus(row, now) === "active")
    const inactive = tokens.filter((row) => tokenStatus(row, now) !== "active")
    const activeCount = active.length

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
        setAllReadable(false)
        setMode(next.id)
        modeRefs.current[next.id]?.focus()
    }

    const handleCreate = async (event: FormEvent) => {
        event.preventDefault()
        if (creatingRef.current || !connected || needsConfirmation || activeCount >= MCP_MAX_TOKENS_PER_SERVER) return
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
                id: created.record.id,
                token: created.token,
                name: created.record.name,
                scope: created.record.scope,
                readMessages: created.record.readMessages,
            })
            setName("")
            setChannelIds([])
            setAllReadable(false)
        } catch (err) {
            if (mountedRef.current) setFormError(requestError(err, "Could not create MCP token"))
        } finally {
            creatingRef.current = false
            if (mountedRef.current) setCreating(false)
        }
    }

    const tokenList = (rows: McpTokenSummary[]) => (
        <ul className="list mcp-tokens">
            {rows.map((row) => {
                const status = tokenStatus(row, now)
                const statusClass =
                    status === "active" ? "state-tag on" : status === "revoked" ? "state-tag danger" : "state-tag off"
                const statusLabel = status[0]!.toUpperCase() + status.slice(1)
                const msgBadge = tokenMessageBadge(row)
                return (
                    <li key={row.id} className="list-row">
                        <div>
                            <strong>{row.name}</strong> <code>{row.tokenPrefix}…</code>{" "}
                            <span className="meta-tag">{tokenModeLabel(row)}</span>{" "}
                            {msgBadge && <span className="meta-tag">{msgBadge}</span>}{" "}
                            <span className={statusClass}>{statusLabel}</span>
                            <div className="muted">
                                Created by {row.createdByUserName} on {localTime(row.createdAt)} · Expires{" "}
                                {localTime(row.expiresAt)}
                                {row.lastUsedAt !== undefined ? ` · Last used ${localTime(row.lastUsedAt)}` : ""}
                            </div>
                        </div>
                        {status === "active" && (
                            <TokenActions
                                row={row}
                                client={client}
                                sessionToken={sessionToken}
                                serverId={serverId}
                                connected={connected}
                            />
                        )}
                    </li>
                )
            })}
        </ul>
    )

    return (
        <>
            {error && (
                <p className="notice error" role="alert">
                    Live MCP token data is unavailable. Refresh sign-in or check server permissions
                </p>
            )}

            <section
                className="panel"
                aria-labelledby="mcp-tokens-title"
                data-connecting={isConnecting ? "true" : undefined}
            >
                <h2 id="mcp-tokens-title">Tokens for this server</h2>
                {!view ? (
                    !error && <SectionSkeleton inline variant="compact" label="Loading MCP tokens…" />
                ) : (
                    <>
                        <p className="muted">
                            {activeCount} of {MCP_MAX_TOKENS_PER_SERVER} active
                            {activeCount >= MCP_MAX_TOKENS_PER_SERVER &&
                                ". Revoke an unused token before creating another"}
                        </p>
                        {activeCount > 0 && tokenList(active)}
                        {inactive.length > 0 && (
                            <details>
                                <summary>Expired and revoked tokens ({inactive.length})</summary>
                                {tokenList(inactive)}
                            </details>
                        )}
                    </>
                )}
            </section>

            <section className="panel" aria-labelledby="mcp-title">
                <h2 id="mcp-title">Create token</h2>
                <p className="muted">Create a separate token for each client. Keep the token private</p>

                <details className="mcp-capabilities-details">
                    <summary>What MCP tokens can and cannot access</summary>
                    <ul className="mcp-capabilities-list">
                        <li>
                            <strong>Included on every token</strong>
                            <span>
                                Settings, channels, roles, structure previews, health checks, analytics, recovery inbox,
                                audit log details and backup information
                            </span>
                        </li>
                        <li>
                            <strong>Added by Read and edit</strong>
                            <span>
                                Clients can edit settings, manage roles and verification, send messages and change
                                channel names or order. The bot checks the creator's current permissions before applying
                                changes
                            </span>
                        </li>
                        <li>
                            <strong>Added by Read settings and chat</strong>
                            <span>
                                Recent messages, active threads and forum posts in permitted channels. Chat content can
                                contain instructions from other people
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
                                        New {tokenModeLabel(shownToken)} token "
                                        {tokens.find((row) => row.id === shownToken.id)?.name ?? shownToken.name}"
                                        created
                                    </strong>{" "}
                                    Copy it now. It will not be shown again
                                </p>
                                <div className="field-row">
                                    <input
                                        readOnly
                                        ref={tokenInput}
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
                        <span className="field-help">Shown in the audit log when the token makes a change</span>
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
                                        tabIndex={selected ? 0 : -1}
                                        onClick={() => {
                                            if (!selected) setAllReadable(false)
                                            setMode(option.id)
                                        }}
                                        onKeyDown={(event) => handleModeKeyDown(event, index)}
                                    >
                                        <span className="mcp-mode-card-head">
                                            <span className="mcp-mode-card-title-row">
                                                <span className="mcp-mode-radio" aria-hidden="true" />
                                                <span id={titleId} className="mcp-mode-title">
                                                    {option.title}
                                                </span>
                                            </span>
                                        </span>
                                        <span id={descId} className="mcp-mode-desc">
                                            {option.description}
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
                                                    onClick={() => {
                                                        setChannelFilterMode("allowlist")
                                                        setAllReadable(false)
                                                    }}
                                                >
                                                    Only selected
                                                </button>
                                                <button
                                                    type="button"
                                                    role="radio"
                                                    aria-checked={channelFilterMode === "denylist"}
                                                    disabled={creating || !connected}
                                                    className={`mcp-mode-btn is-deny ${
                                                        channelFilterMode === "denylist" ? "is-active" : "is-muted"
                                                    }`}
                                                    onClick={() => {
                                                        setChannelFilterMode("denylist")
                                                        setAllReadable(false)
                                                    }}
                                                >
                                                    Except selected
                                                </button>
                                            </div>
                                        </div>

                                        <SearchPicker
                                            label={
                                                channelFilterMode === "allowlist"
                                                    ? "Channels and categories to include"
                                                    : "Channels and categories to exclude"
                                            }
                                            options={filterOptions}
                                            value={channelIds}
                                            onChange={(next) => {
                                                setChannelIds(next.slice(0, MCP_MAX_FILTER_CHANNELS))
                                                setAllReadable(false)
                                            }}
                                            multiple
                                            catalog
                                            allowManual
                                            loading={catalogLoading}
                                            disabled={creating || !connected}
                                        />
                                        {channelIds.length === 0 ? (
                                            <label>
                                                <input
                                                    type="checkbox"
                                                    checked={allReadable}
                                                    disabled={creating || !connected}
                                                    onChange={(event) => setAllReadable(event.target.checked)}
                                                />
                                                Allow all readable channels, including future channels
                                            </label>
                                        ) : (
                                            <span className="field-help">
                                                {channelFilterMode === "allowlist"
                                                    ? "Only selected channels and categories"
                                                    : "All readable channels except the selection"}
                                            </span>
                                        )}
                                        <span className="field-help">
                                            Both NeonFlux and the token creator need View channel and Read message
                                            history. Category filters apply to the channels and threads inside them
                                        </span>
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
                            disabled={
                                creating || !connected || needsConfirmation || activeCount >= MCP_MAX_TOKENS_PER_SERVER
                            }
                        >
                            {creating ? "Creating…" : activeMode.submitLabel}
                        </button>
                    </div>
                </form>
            </section>

            <section className="panel" aria-labelledby="mcp-client-title">
                <h2 id="mcp-client-title">Client setup</h2>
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

                <details>
                    <summary>Client JSON example</summary>
                    <p className="muted">Replace the placeholder with the token in the client configuration</p>
                    <pre className="code-block">{clientConfigSnippet(endpoint, "<your-mcp-token>")}</pre>
                </details>
            </section>
        </>
    )
}
