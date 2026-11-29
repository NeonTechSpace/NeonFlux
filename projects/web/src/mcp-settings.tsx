import {
    MCP_DEFAULT_TTL_DAYS,
    MCP_MAX_TOKENS_PER_SERVER,
    MCP_NAME_MAX_LENGTH,
    type McpTokenScope,
    type McpTokenSummary,
} from "@neonflux/contracts/mcp"
import { useState, type FormEvent } from "react"
import { dashboardApi } from "./dashboard-api"
import type { SectionProps } from "./dashboard-sections"
import { useLiveQuery } from "./live-query"
import { requestError } from "./request-error"
import { localTime } from "./time"

const TTL_CHOICES = [7, 30, 60, 90] as const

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

/** Dashboard section for creating, copying and revoking scoped per-server MCP bearer tokens */
export function McpSection({ client, sessionToken, serverId, connected }: SectionProps) {
    const { data: view, error } = useLiveQuery(client, dashboardApi.mcpList, { sessionToken, serverId })
    const [name, setName] = useState("")
    const [scope, setScope] = useState<McpTokenScope>("read")
    const [ttlDays, setTtlDays] = useState<number>(MCP_DEFAULT_TTL_DAYS)
    const [creating, setCreating] = useState(false)
    const [revokingId, setRevokingId] = useState<string | null>(null)
    const [formError, setFormError] = useState<string | null>(null)
    const [revealedToken, setRevealedToken] = useState<{ token: string; name: string; scope: McpTokenScope } | null>(
        null,
    )
    const [copied, setCopied] = useState<"endpoint" | "token" | "snippet" | null>(null)

    const endpoint = mcpEndpointUrl()
    const now = Date.now()
    const tokens = view?.tokens ?? []
    const activeCount = tokens.filter((row) => tokenStatus(row, now) === "active").length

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
        setCreating(true)
        try {
            const created = await client.action(dashboardApi.mcpCreate, {
                sessionToken,
                serverId,
                name: trimmed,
                scope,
                ttlDays,
            })
            setRevealedToken({ token: created.token, name: created.record.name, scope: created.record.scope })
            setName("")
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
                    Connect MCP-compatible AI clients directly to this server's NeonFlux dashboard over Streamable HTTP.
                    Each token stays bound to this server, records every change in the audit log and stops working
                    immediately when revoked or expired
                </p>
                <p className="muted">
                    Security-sensitive controls stay blocked over MCP regardless of token scope: Anti-nuke, bot-only
                    staff rights, server lockdown, jail, moderation rules, security alerts and private moderation cases
                    still require the dashboard or chat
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
                            value={scope}
                            disabled={creating || !connected}
                            onChange={(event) => setScope(event.target.value === "read-write" ? "read-write" : "read")}
                        >
                            <option value="read">Read only (overview, health checks, settings, audit log)</option>
                            <option value="read-write">
                                Read and configure (also edits allowed bot features through revision-checked jobs)
                            </option>
                        </select>
                    </label>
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
                            return (
                                <li key={row.id} className="list-row">
                                    <div>
                                        <strong>{row.name}</strong> <code>{row.tokenPrefix}…</code>{" "}
                                        <span className="pill">{row.scope}</span> <span className="pill">{status}</span>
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
                    Use this configuration with MCP clients that support Streamable HTTP servers, replacing the
                    placeholder with a token created above
                </p>
                <pre className="code-block">{clientConfigSnippet(endpoint, "<your-mcp-token>")}</pre>
            </section>
        </>
    )
}
