import {
    MCP_DEFAULT_TTL_DAYS,
    MCP_MAX_FILTER_CHANNELS,
    MCP_MAX_TOKENS_PER_SERVER,
    MCP_NAME_MAX_LENGTH,
    MCP_NO_EXPIRY,
    type McpChannelFilterMode,
    type McpTokenCreateResult,
    type McpTokenScope,
    type McpTokenSummary,
} from "@neonflux/contracts/mcp-constants"
import type { DashboardCatalog } from "@neonflux/backend/dashboard-contracts"
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react"
import type { ConvexReactClient } from "convex/react"
import { dashboardApi, sessionIdentity } from "./dashboard-api"
import type { SectionProps } from "./dashboard-sections"
import type { PickerOption } from "./fuzzy"
import type { ConnectionStatus } from "./live-client"
import { registerLiveCacheCleaner, useLiveQuery } from "./live-query"
import { LoadProblem } from "./load-problem"
import { useAnimatedMount } from "./neonflux-art"
import { NewItem } from "./page-parts"
import { requestError } from "./request-error"
import { SearchPicker } from "./search-picker"

/** How many days a key works, or null for one without an expiry */
type Lifetime = number | null
const TTL_CHOICES: readonly Lifetime[] = [7, 30, 60, 90, null]
const DAY_MS = 86400000
const READABLE_CHANNEL_TYPES = new Set([0, 5, 15, 16])

type TokenMode = "read-write" | "read" | "read-messages"

interface TokenModeOption {
    readonly id: TokenMode
    readonly title: string
}

const TOKEN_MODES: readonly TokenModeOption[] = [
    {
        id: "read",
        title: "See settings",
    },
    {
        id: "read-messages",
        title: "See settings and read chat",
    },
    {
        id: "read-write",
        title: "Change settings and send messages",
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

const day = (at: number) => new Date(at).toLocaleDateString(undefined, { dateStyle: "medium" })

function tokenModeLabel(token: Pick<RevealedToken, "scope" | "readMessages">): string {
    const mode = token.readMessages ? "read-messages" : token.scope
    return TOKEN_MODES.find((option) => option.id === mode)!.title
}

/** How long a key was made to work, as far as the choices still offer that */
function lifetimeOf(row: McpTokenSummary): Lifetime {
    if (row.expiresAt === MCP_NO_EXPIRY) return null
    const days = Math.round((row.expiresAt - row.createdAt) / DAY_MS)
    return TTL_CHOICES.includes(days) ? days : MCP_DEFAULT_TTL_DAYS
}

function LifetimeField({
    value,
    disabled,
    onChange,
}: {
    value: Lifetime
    disabled: boolean
    onChange: (value: Lifetime) => void
}) {
    return (
        <label>
            Works for
            <select
                value={value ?? "none"}
                disabled={disabled}
                onChange={(event) => onChange(event.target.value === "none" ? null : Number(event.target.value))}
            >
                {TTL_CHOICES.map((days) => (
                    <option key={days ?? "none"} value={days ?? "none"}>
                        {days === null ? "No expiry" : `${days} days`}
                    </option>
                ))}
            </select>
        </label>
    )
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
    if (row.channelIds.length === 0) return "in every channel"
    const count = `${row.channelIds.length} ${row.channelIds.length === 1 ? "channel" : "channels"}`
    return row.channelFilterMode === "denylist" ? `except in ${count}` : `in ${count}`
}

function TokenActions({
    row,
    client,
    sessionToken,
    serverId,
    connected,
    onRolled,
}: Pick<SectionProps, "client" | "sessionToken" | "serverId" | "connected"> & {
    row: McpTokenSummary
    onRolled: (created: McpTokenCreateResult) => void
}) {
    const [draft, setDraft] = useState<string | null>(null)
    const [confirming, setConfirming] = useState<"roll" | "revoke" | null>(null)
    const [lifetime, setLifetime] = useState<Lifetime>(MCP_DEFAULT_TTL_DAYS)
    const roll = useRef<HTMLButtonElement>(null)
    const revoke = useRef<HTMLButtonElement>(null)
    const cancelConfirm = useRef<HTMLButtonElement>(null)
    const [pending, setPending] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const input = useRef<HTMLInputElement>(null)
    const rename = useRef<HTMLButtonElement>(null)
    const editing = draft !== null
    const name = draft?.trim() ?? ""
    const canSave = connected && !pending && !!name && name !== row.name

    const restoreFocus = useRef<"rename" | "roll" | "revoke" | null>(null)
    const close = () => {
        restoreFocus.current = confirming ?? "rename"
        setConfirming(null)
        setDraft(null)
        setError(null)
    }

    useEffect(() => {
        if (editing) {
            input.current?.focus()
            input.current?.select()
        } else if (confirming) {
            cancelConfirm.current?.focus()
        } else if (restoreFocus.current) {
            const target = { rename, roll, revoke }[restoreFocus.current]
            restoreFocus.current = null
            target.current?.focus()
        }
    }, [editing, confirming])

    const submit = async (action: "rename" | "roll" | "revoke") => {
        if (pending || !connected || (action === "rename" ? !canSave : confirming !== action)) return
        setPending(true)
        setError(null)
        const args = { sessionToken, serverId, tokenId: row.id }
        try {
            if (action === "rename") await client.action(dashboardApi.mcpRename, { ...args, name })
            else if (action === "roll")
                onRolled(await client.action(dashboardApi.mcpRoll, { ...args, ttlDays: lifetime }))
            else await client.action(dashboardApi.mcpRevoke, args)
            close()
        } catch (err) {
            const done = { rename: "renamed", roll: "rolled", revoke: "removed" }[action]
            setError(requestError(err, `The key could not be ${done}`))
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
                        className="secondary"
                        ref={roll}
                        disabled={!connected || pending}
                        onClick={() => {
                            setLifetime(lifetimeOf(row))
                            setConfirming("roll")
                        }}
                    >
                        Roll
                    </button>
                    <button
                        type="button"
                        className="danger-secondary"
                        ref={revoke}
                        disabled={!connected || pending}
                        onClick={() => setConfirming("revoke")}
                    >
                        Remove
                    </button>
                </span>
            )}
            {confirming && (
                <div
                    className="notice"
                    role="group"
                    aria-label={`${confirming === "roll" ? "Roll" : "Remove"} ${row.name}`}
                    onKeyDown={(event) => {
                        if (event.key === "Escape" && !pending) {
                            event.preventDefault()
                            close()
                        }
                    }}
                >
                    {confirming === "roll" ? (
                        <>
                            <p>
                                Roll <strong>{row.name}</strong>? You get a new key that may do the same. Whatever uses{" "}
                                <code>{row.tokenPrefix}…</code> stops working until it has the new one
                            </p>
                            <LifetimeField value={lifetime} disabled={pending} onChange={setLifetime} />
                        </>
                    ) : (
                        <p>
                            Remove <strong>{row.name}</strong>? Whatever uses <code>{row.tokenPrefix}…</code> stops
                            working right away
                        </p>
                    )}
                    <div className="mcp-token-actions">
                        <button
                            ref={cancelConfirm}
                            type="button"
                            className="secondary"
                            disabled={pending}
                            onClick={close}
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            className="danger-button"
                            disabled={!connected || pending}
                            data-saving={pending ? "true" : undefined}
                            onClick={() => void submit(confirming)}
                        >
                            {confirming === "roll"
                                ? pending
                                    ? "Rolling…"
                                    : "Roll the key"
                                : pending
                                  ? "Removing…"
                                  : "Remove the key"}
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
                        Name of the key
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

/** The keys that let an assistant use this server over MCP. A key is shown once, when it is created */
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
    const [ttlDays, setTtlDays] = useState<Lifetime>(MCP_DEFAULT_TTL_DAYS)
    const [channelFilterMode, setChannelFilterMode] = useState<McpChannelFilterMode>("allowlist")
    const [allReadable, setAllReadable] = useState(false)
    const [channelIds, setChannelIds] = useState<string[]>([])
    const [creating, setCreating] = useState(false)
    const [formError, setFormError] = useState<string | null>(null)
    const tokenInput = useRef<HTMLInputElement>(null)
    const keyScope = `${sessionIdentity(sessionToken)}:${serverId}`
    const [revealedToken, setRevealedToken] = useState<RevealedToken | null>(() => {
        const found = shownKeys.get(client)
        return found?.scope === keyScope ? found.token : null
    })
    const [copyFailed, setCopyFailed] = useState<"endpoint" | "card-endpoint" | "token" | "snippet" | null>(null)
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

    useEffect(() => {
        if (!revealedToken) {
            shownKeys.delete(client)
            return
        }
        shownKeys.set(client, { scope: keyScope, token: revealedToken })
        // Nothing can show the key again once this tab is gone
        const listener = (event: BeforeUnloadEvent) => {
            event.preventDefault()
            event.returnValue = ""
        }
        window.addEventListener("beforeunload", listener)
        return () => window.removeEventListener("beforeunload", listener)
    }, [client, keyScope, revealedToken])
    const tokenPresence = useAnimatedMount(Boolean(revealedToken), 220)
    useEffect(() => {
        if (revealedToken && tokenPresence.mounted) tokenInput.current?.focus()
    }, [revealedToken, tokenPresence.mounted])
    const lastTokenRef = useRef<RevealedToken | null>(null)
    if (revealedToken) lastTokenRef.current = revealedToken
    else if (!tokenPresence.mounted) lastTokenRef.current = null

    const readMessages = mode === "read-messages"
    const effectiveScope: McpTokenScope = mode === "read-write" ? "read-write" : "read"
    const needsConfirmation = readMessages && channelIds.length === 0 && !allReadable
    const filterPresence = useAnimatedMount(readMessages, 260)
    const shownToken = revealedToken ?? lastTokenRef.current

    const filterOptions = useMemo(() => channelFilterOptions(catalog), [catalog])
    const endpoint = mcpEndpointUrl()
    const now = Date.now()
    const loading = !view && !error
    const tokens = view?.tokens ?? []
    const active = tokens.filter((row) => tokenStatus(row, now) === "active")
    const inactive = tokens.filter((row) => tokenStatus(row, now) !== "active")
    const activeCount = active.length

    const copyText = async (kind: "endpoint" | "card-endpoint" | "token" | "snippet", value: string) => {
        setCopyFailed(null)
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
            if (!mountedRef.current) return
            setCopyFailed(kind)
            if (kind === "token") {
                tokenInput.current?.focus()
                tokenInput.current?.select()
            }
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

    const reveal = ({ token, record }: McpTokenCreateResult) => {
        if (!mountedRef.current) return
        const { id, name, scope, readMessages } = record
        setRevealedToken({ id, token, name, scope, readMessages })
    }

    const handleCreate = async (event: FormEvent) => {
        event.preventDefault()
        if (creatingRef.current || !connected || needsConfirmation || activeCount >= MCP_MAX_TOKENS_PER_SERVER) return
        setFormError(null)
        const trimmed = name.trim()
        if (!trimmed) {
            setFormError("Give the key a name first")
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
            reveal(created)
            setName("")
            setChannelIds([])
            setAllReadable(false)
        } catch (err) {
            if (mountedRef.current) setFormError(requestError(err, "The key could not be created"))
        } finally {
            creatingRef.current = false
            if (mountedRef.current) setCreating(false)
        }
    }

    const tokenList = (rows: McpTokenSummary[]) => (
        <ul className="keys">
            {rows.map((row) => {
                const status = tokenStatus(row, now),
                    channels = tokenMessageBadge(row)
                return (
                    <li key={row.id} data-ended={status === "active" ? undefined : "true"}>
                        <div className="key-text">
                            <strong>{row.name}</strong>
                            <span>
                                {[
                                    tokenModeLabel(row) + (channels ? ` ${channels}` : ""),
                                    `made by ${row.createdByUserName}`,
                                    status === "revoked"
                                        ? "removed"
                                        : row.expiresAt === MCP_NO_EXPIRY
                                          ? "no expiry"
                                          : `${status === "expired" ? "ended" : "ends"} ${day(row.expiresAt)}`,
                                    row.lastUsedAt === undefined ? "never used" : `used ${day(row.lastUsedAt)}`,
                                ].join(", ")}
                            </span>
                            {status === "active" && row.creatorManages === false && (
                                <span className="key-refused">Its creator no longer manages this server</span>
                            )}
                        </div>
                        {status === "active" && (
                            <TokenActions
                                row={row}
                                client={client}
                                sessionToken={sessionToken}
                                serverId={serverId}
                                connected={connected}
                                onRolled={reveal}
                            />
                        )}
                    </li>
                )
            })}
        </ul>
    )
    const full = activeCount >= MCP_MAX_TOKENS_PER_SERVER
    const copyButton = (kind: "endpoint" | "card-endpoint" | "token" | "snippet", value: string, label: string) => (
        <>
            <button
                type="button"
                className={kind === "token" ? "button" : "secondary"}
                onClick={() => void copyText(kind, value)}
            >
                {copied === kind ? "Copied" : label}
            </button>
            {copyFailed === kind && (
                <span className="error-text" role="alert">
                    {kind === "token"
                        ? "The browser did not copy it. The key is selected, so copy it by hand"
                        : "The browser did not copy it. Select the text and copy it by hand"}
                </span>
            )}
        </>
    )

    return (
        <>
            {error && <LoadProblem>The keys could not be loaded</LoadProblem>}
            {tokenPresence.mounted && shownToken && (
                <div
                    className="disclosure-collapse"
                    data-state={tokenPresence.state}
                    aria-hidden={tokenPresence.isClosing || undefined}
                    inert={tokenPresence.isClosing ? true : undefined}
                    onTransitionEnd={tokenPresence.onTransitionEnd}
                >
                    <div className="disclosure-collapse-inner">
                        <div className="panel sheet-stack new-key" role="status" aria-live="polite">
                            <h2>
                                {tokens.find((row) => row.id === shownToken.id)?.name ?? shownToken.name} has its key
                            </h2>
                            <p>
                                Copy it now, it is <strong>never shown again</strong>
                            </p>
                            <div className="key-value">
                                <input
                                    readOnly
                                    ref={tokenInput}
                                    value={shownToken.token}
                                    aria-label="The new key"
                                    onFocus={(event) => event.target.select()}
                                />
                                {copyButton("token", shownToken.token, "Copy key")}
                            </div>
                            <details>
                                <summary>Settings for an assistant that asks for JSON</summary>
                                <pre>{clientConfigSnippet(endpoint, shownToken.token)}</pre>
                            </details>
                            <div className="actions">
                                {copyButton(
                                    "snippet",
                                    clientConfigSnippet(endpoint, shownToken.token),
                                    "Copy the JSON",
                                )}
                                {copyButton("card-endpoint", endpoint, "Copy the address")}
                                <button type="button" className="quiet" onClick={() => setRevealedToken(null)}>
                                    I saved it
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {view && tokens.length > 0 && (
                <section
                    className="panel sheet-stack"
                    aria-label="Keys for this server"
                    data-connecting={isConnecting ? "true" : undefined}
                >
                    {activeCount > 0 && tokenList(active)}
                    {full && (
                        <p className="notice" role="status">
                            {MCP_MAX_TOKENS_PER_SERVER} keys are in use, which is the most a server can have. Remove one
                            to create another
                        </p>
                    )}
                    {inactive.length > 0 && (
                        <details>
                            <summary>Keys that no longer work ({inactive.length})</summary>
                            {tokenList(inactive)}
                        </details>
                    )}
                </section>
            )}

            {loading && (
                <p className="visually-hidden" role="status">
                    Loading keys…
                </p>
            )}
            {!full && (
                <NewItem
                    key={loading ? "loading" : (revealedToken?.id ?? "new")}
                    label="Create a key"
                    open={!revealedToken && activeCount === 0}
                    draftKey="mcp-key"
                >
                    <form
                        className="key-form"
                        inert={loading}
                        aria-busy={loading || undefined}
                        aria-label="Create a key"
                        data-connecting={isConnecting ? "true" : undefined}
                        onSubmit={(event) => void handleCreate(event)}
                    >
                        <label>
                            Name
                            <input
                                required
                                maxLength={MCP_NAME_MAX_LENGTH}
                                placeholder="Assistant on my laptop"
                                value={name}
                                disabled={creating || !connected || full}
                                onChange={(event) => setName(event.target.value)}
                            />
                        </label>

                        <div className="modes" role="radiogroup" aria-label="What it may do">
                            {TOKEN_MODES.map((option, index) => {
                                const selected = mode === option.id
                                const titleId = `mcp-mode-${option.id}-title`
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
                                        data-mode={option.id}
                                        disabled={creating || !connected}
                                        className="mode"
                                        tabIndex={selected ? 0 : -1}
                                        onClick={() => {
                                            if (!selected) setAllReadable(false)
                                            setMode(option.id)
                                        }}
                                        onKeyDown={(event) => handleModeKeyDown(event, index)}
                                    >
                                        <strong id={titleId}>{option.title}</strong>
                                    </button>
                                )
                            })}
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
                                    <div className="segmented-bar" role="radiogroup" aria-label="Channels it may read">
                                        {(
                                            [
                                                ["allowlist", "Only these"],
                                                ["denylist", "All but these"],
                                            ] as const
                                        ).map(([id, label]) => (
                                            <button
                                                key={id}
                                                type="button"
                                                role="radio"
                                                aria-checked={channelFilterMode === id}
                                                tabIndex={channelFilterMode === id ? 0 : -1}
                                                disabled={creating || !connected}
                                                onKeyDown={(event) => {
                                                    if (!event.key.startsWith("Arrow")) return
                                                    event.preventDefault()
                                                    setChannelFilterMode(id === "allowlist" ? "denylist" : "allowlist")
                                                    setAllReadable(false)
                                                    const { currentTarget } = event
                                                    const other =
                                                        currentTarget.nextElementSibling ??
                                                        currentTarget.previousElementSibling
                                                    ;(other as HTMLElement | null)?.focus()
                                                }}
                                                className={channelFilterMode === id ? "seg-btn is-active" : "seg-btn"}
                                                onClick={() => {
                                                    setChannelFilterMode(id)
                                                    setAllReadable(false)
                                                }}
                                            >
                                                {label}
                                            </button>
                                        ))}
                                    </div>
                                    <SearchPicker
                                        label={
                                            channelFilterMode === "allowlist"
                                                ? "Channels and categories it may read"
                                                : "Channels and categories it may not read"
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
                                    {channelIds.length === 0 && (
                                        <label>
                                            <input
                                                type="checkbox"
                                                checked={allReadable}
                                                disabled={creating || !connected}
                                                onChange={(event) => setAllReadable(event.target.checked)}
                                            />
                                            Let it read every channel, also new ones
                                        </label>
                                    )}
                                </div>
                            </div>
                        )}

                        <LifetimeField value={ttlDays} disabled={creating || !connected} onChange={setTtlDays} />
                        {formError && (
                            <p className="notice error" role="alert">
                                {formError}
                            </p>
                        )}
                        <div className="actions">
                            <button
                                type="submit"
                                data-saving={creating ? "true" : undefined}
                                disabled={creating || !connected || needsConfirmation || full}
                            >
                                {creating ? "Creating…" : "Create key"}
                            </button>
                            {needsConfirmation && (
                                <span className="muted">Choose channels first, or let it read every channel</span>
                            )}
                        </div>
                    </form>
                </NewItem>
            )}

            <details>
                <summary>MCP address</summary>
                <div className="fold-body">
                    <div className="key-value">
                        <input readOnly value={endpoint} aria-label="MCP address" />
                        {copyButton("endpoint", endpoint, "Copy address")}
                    </div>
                    <pre>{clientConfigSnippet(endpoint, "<your-key>")}</pre>
                </div>
            </details>
            <details>
                <summary>What no key ever gets</summary>
                <div className="fold-body">
                    <p>
                        Private cases, appeals, member history, anti-nuke incidents, personal data, downloads of the
                        server's data and restoring a backup
                    </p>
                </div>
            </details>
        </>
    )
} // A new key can be read only once, so it stays in this tab until someone says that it is kept
const shownKeys = new WeakMap<ConvexReactClient, { scope: string; token: RevealedToken }>()
registerLiveCacheCleaner((client) => {
    shownKeys.delete(client)
})
