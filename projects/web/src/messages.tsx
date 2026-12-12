import { isId } from "@neonflux/contracts/common"
import { useEffect, useRef, useState } from "react"
import type { ConvexReactClient } from "convex/react"
import type { DashboardCatalog, DashboardMessageJob } from "@neonflux/backend/dashboard-contracts"
import { dashboardApi } from "./dashboard-api"
import type { SectionProps } from "./dashboard-sections"
import { useDraftScope, useStoredDraft } from "./drafts"
import type { ConnectionStatus } from "./live-client"
import { useLiveQuery } from "./live-query"
import { JobStatus } from "./job-status"
import { requestError } from "./request-error"
import { SearchPicker } from "./search-picker"
import { MessageBuilder } from "./message-builder"
import { validateMessage } from "./message-content"
import { FormInputError } from "./settings-form"
import { SectionSkeleton } from "./section-skeleton"
import { publicationChannels } from "./catalog-options"

export function MessagesSection(props: SectionProps) {
    const { client, sessionToken, serverId } = props,
        { data, error } = useLiveQuery(client, dashboardApi.messages, { sessionToken, serverId })
    return (
        <>
            {error && (
                <p className="notice error" role="alert">
                    Recent messages are unavailable. Refresh your sign-in or check your server permission. Your draft
                    has been kept
                </p>
            )}
            <Messages
                client={client}
                sessionToken={sessionToken}
                serverId={serverId}
                connected={props.connected && !error}
                connectionStatus={props.connectionStatus}
                catalog={props.catalog}
                catalogLoading={props.catalogLoading}
                catalogError={props.catalogError}
                jobs={data?.jobs}
                jobsUnavailable={error}
            />
        </>
    )
}
const emptyCompose = { channel: "", content: JSON.stringify({ content: "" }) }
export function Messages({
    client,
    sessionToken,
    serverId,
    connected,
    connectionStatus,
    catalog,
    catalogLoading,
    catalogError,
    jobs,
    jobsUnavailable = false,
}: {
    client: ConvexReactClient
    sessionToken: string
    serverId: string
    connected: boolean
    connectionStatus?: ConnectionStatus | undefined
    catalog?: DashboardCatalog | undefined
    catalogLoading: boolean
    catalogError: boolean
    jobs?: DashboardMessageJob[] | undefined
    /** The request list failed to load, which the section reports itself */
    jobsUnavailable?: boolean
}) {
    const serverName = useDraftScope()?.serverName
    const status: ConnectionStatus = connectionStatus ?? (connected ? "live" : "offline")
    const isConnecting = !connected && (status === "connecting" || status === "reconnecting")
    const compose = useStoredDraft("compose", emptyCompose),
        { channel, content } = compose.value
    const update = (next: typeof emptyCompose) =>
        JSON.stringify(next) === JSON.stringify(emptyCompose) ? compose.clear() : compose.set(next)
    const setChannel = (value: string) => update({ ...compose.value, channel: value }),
        setContent = (value: string) => update({ ...compose.value, content: value })
    const [sending, setSending] = useState(false),
        [error, setError] = useState(""),
        [queued, setQueued] = useState(""),
        [submitted, setSubmitted] = useState<{ key: string; jobId: string }>()
    const sendingRef = useRef(false)
    const mountedRef = useRef(true)
    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
        }
    }, [])
    const request = useRef<{ key: string; id: string } | undefined>(undefined)
    const submittedRef = useRef<{ key: string; jobId: string } | undefined>(undefined)
    const key = JSON.stringify({ channel, content }),
        locked = submitted?.key === key
    const dirty = Boolean(channel || content !== JSON.stringify({ content: "" }))
    // A request that failed sent nothing, so its draft is stored again and can be requested again with a new request ID
    const submittedJob = submitted ? jobs?.find((job) => job.id === submitted.jobId) : undefined
    const failedJobKey = submittedJob?.state === "failed" ? `${submittedJob.id}:${submittedJob.state}` : undefined
    useEffect(() => {
        if (!failedJobKey || !submittedRef.current) return
        if (submittedRef.current.key === key) compose.set(compose.value)
        submittedRef.current = undefined
        setSubmitted(undefined)
        request.current = undefined
        setQueued("")
    }, [failedJobKey])
    useEffect(() => {
        const listener = (event: BeforeUnloadEvent) => {
            if (dirty && !locked) {
                event.preventDefault()
                event.returnValue = ""
            }
        }
        window.addEventListener("beforeunload", listener)
        return () => window.removeEventListener("beforeunload", listener)
    }, [dirty, locked])
    const editChannel = (value: string) => {
        setChannel(value)
        setError("")
        setQueued("")
    }
    const editContent = (value: string) => {
        setContent(value)
        setError("")
        setQueued("")
    }
    return (
        <div className="role-section">
            <section className="panel">
                <h2>Send a message</h2>
                <p className="muted">Write a message or embed and send it to a channel</p>
                <form
                    data-connecting={isConnecting ? "true" : undefined}
                    onSubmit={async (event) => {
                        event.preventDefault()
                        if (!connected || sendingRef.current || locked || submittedRef.current?.key === key) return
                        setError("")
                        setQueued("")
                        let message: ReturnType<typeof validateMessage>
                        try {
                            if (!isId(channel)) throw new FormInputError("Choose a channel")
                            message = validateMessage(JSON.parse(content))
                        } catch (error) {
                            setError(
                                error instanceof FormInputError
                                    ? error.message
                                    : requestError(
                                          error,
                                          "Send request failed. Your draft is kept. Retry to check the same request safely",
                                      ),
                            )
                            return
                        }
                        if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() }
                        sendingRef.current = true
                        setSending(true)
                        try {
                            const result = await client.action(dashboardApi.queueMessage, {
                                sessionToken,
                                serverId,
                                channelId: channel,
                                content: message,
                                requestId: request.current.id,
                            })
                            if (!result.jobId) throw new Error("Request was not queued")
                            const nextSubmitted = { key, jobId: result.jobId }
                            submittedRef.current = nextSubmitted
                            // The draft stays on screen. Leaving the section before the bot answers drops it
                            compose.forget()
                            if (mountedRef.current) {
                                setSubmitted(nextSubmitted)
                                setQueued(result.jobId)
                            }
                        } catch (error) {
                            if (mountedRef.current) {
                                setError(
                                    error instanceof FormInputError
                                        ? error.message
                                        : requestError(
                                              error,
                                              "Send request failed. Your draft is kept. Retry to check the same request safely",
                                          ),
                                )
                            }
                        } finally {
                            sendingRef.current = false
                            if (mountedRef.current) setSending(false)
                        }
                    }}
                >
                    <SearchPicker
                        catalog
                        label="Destination channel"
                        options={publicationChannels(catalog)}
                        loading={catalogLoading}
                        allowManual={catalogError}
                        disabled={sending}
                        value={channel ? [channel] : []}
                        onChange={(ids) => editChannel(ids[0] ?? "")}
                    />
                    <p className="field-help">
                        Choose a search result to set the destination. Typing alone leaves the selection unchanged
                    </p>
                    <MessageBuilder value={content} onChange={editContent} disabled={sending} />
                    <p role="status">
                        {serverName ? serverName + " (" + serverId + ")" : "Server " + serverId} ·{" "}
                        {channel ? (
                            <strong>
                                #{catalog?.channels.find((row) => row.id === channel)?.name ?? channel} ({channel})
                            </strong>
                        ) : (
                            "No channel selected"
                        )}
                    </p>
                    <div className="actions">
                        <button type="submit" disabled={!connected || sending || locked || !channel}>
                            {sending ? "Sending…" : locked ? "Sent to bot" : "Send message"}
                        </button>
                        {locked && (
                            <button
                                type="button"
                                className="secondary"
                                onClick={() => {
                                    submittedRef.current = undefined
                                    setSubmitted(undefined)
                                    request.current = undefined
                                    setQueued("")
                                    compose.clear()
                                }}
                            >
                                Compose another message
                            </button>
                        )}
                    </div>
                </form>
                {compose.restored && (
                    <p className="notice draft-note" role="status">
                        <span>
                            <strong>Unsaved draft.</strong> Your earlier message draft was restored
                        </span>
                        <button
                            type="button"
                            className="secondary"
                            disabled={sending}
                            onClick={() => {
                                compose.clear()
                                setError("")
                            }}
                        >
                            Discard draft
                        </button>
                    </p>
                )}
                {error && (
                    <p className="notice error" role="alert">
                        {error}
                    </p>
                )}
                {queued && !submittedJob && (
                    <p className="success" role="status">
                        Sending message. Check the status below
                    </p>
                )}
            </section>
            <section className="panel">
                <h2>Recent messages</h2>
                {!jobs ? (
                    !jobsUnavailable && <SectionSkeleton inline variant="compact" label="Loading recent messages…" />
                ) : jobs.length === 0 ? (
                    <p className="muted">No recent messages</p>
                ) : (
                    <ul className="request-list">
                        {jobs.map((job) => (
                            <li key={job.id}>
                                <strong>
                                    {catalog?.channels.find((channel) => channel.id === job.channelId)?.name ??
                                        `Channel ${job.channelId}`}
                                </strong>
                                : <JobStatus state={job.state} error={job.error} kind="message" />
                                <details>
                                    <summary>Delivery reference</summary>
                                    <code>{job.id}</code>
                                    <p className="field-help">
                                        {job.state === "uncertain"
                                            ? "Find this request in the recovery inbox before sending again"
                                            : job.state === "sent"
                                              ? "Search the audit log for this request"
                                              : "Keep this reference to check the delivery outcome"}
                                    </p>
                                </details>
                                {job.messageId && <span className="field-help">Message {job.messageId}</span>}
                            </li>
                        ))}
                    </ul>
                )}
                <p className="muted">The bot checks channel permissions before sending</p>
            </section>
        </div>
    )
}
