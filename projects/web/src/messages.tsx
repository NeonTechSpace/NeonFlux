import { isId } from "@neonflux/contracts/common"
import { useEffect, useRef, useState } from "react"
import type { ConvexReactClient } from "convex/react"
import type { DashboardCatalog, DashboardMessageJob } from "@neonflux/backend/dashboard-contracts"
import { dashboardApi } from "./dashboard-api"
import type { SectionProps } from "./dashboard-sections"
import { useStoredDraft } from "./drafts"
import type { ConnectionStatus } from "./live-client"
import { useLiveQuery } from "./live-query"
import { jobWording } from "./job-status"
import { useNamed } from "./mentions"
import { requestError } from "./request-error"
import { SearchPicker } from "./search-picker"
import { FluxerMessagePreview } from "./fluxer-preview"
import { MessageBuilder } from "./message-builder"
import { excerpt, validateMessage } from "./message-content"
import { Item, Items } from "./page-parts"
import { AskFirst, Mark, Named, whenText } from "./form-parts"
import { FormInputError } from "./settings-form"
import { SectionSkeleton } from "./section-skeleton"
import { publicationChannels } from "./catalog-options"
import { LoadProblem } from "./load-problem"

export function MessagesSection(props: SectionProps) {
    const { client, sessionToken, serverId } = props,
        { data, error } = useLiveQuery(client, dashboardApi.messages, { sessionToken, serverId })
    return (
        <>
            {error && <LoadProblem>Recent messages could not be loaded. Unsaved changes are kept</LoadProblem>}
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
                openSection={props.openSection}
            />
        </>
    )
}
/** What to do about a message that did not arrive for sure */
function trouble(job: DashboardMessageJob, named: (text: string) => string) {
    const { next, tone } = jobWording(job.state, "message")
    if (tone !== "problem") return undefined
    return (
        <>
            {job.error && <span className="error-text">{named(job.error)}. </span>}
            {next}
        </>
    )
}
const tones = { done: "on", pending: "setup", problem: "setup" } as const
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
    openSection,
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
    openSection?: SectionProps["openSection"] | undefined
}) {
    const named = useNamed()
    const status: ConnectionStatus = connectionStatus ?? (connected ? "live" : "offline")
    const isConnecting = !connected && (status === "connecting" || status === "reconnecting")
    const compose = useStoredDraft("compose", emptyCompose, "Message"),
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
    const composer = useRef<HTMLElement>(null)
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
        setError(submittedJob?.error ? `Not sent: ${named(submittedJob.error)}` : "Not sent. Try again")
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
    const nameOf = (id: string) => catalog?.channels.find((row) => row.id === id)?.name,
        channelName = channel ? (nameOf(channel) ?? channel) : undefined
    const problemsLink = openSection && (
        <button type="button" className="secondary" onClick={() => openSection("recovery")}>
            Open Problems
        </button>
    )
    const writeAgain = (job: DashboardMessageJob) => {
        submittedRef.current = undefined
        setSubmitted(undefined)
        request.current = undefined
        setError("")
        setQueued("")
        update({ channel: job.channelId, content: JSON.stringify(job.content) })
        composer.current?.scrollIntoView?.({ block: "start" })
    }
    return (
        <div className="role-section">
            <section className="panel" aria-label="Send a message" ref={composer}>
                <form
                    className="talk-compose"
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
                    {compose.restored && (
                        <p className="notice draft-note" role="status">
                            <span>What you wrote earlier is back</span>
                            <button
                                type="button"
                                className="secondary"
                                disabled={sending}
                                onClick={() => {
                                    compose.clear()
                                    setError("")
                                }}
                            >
                                Start over
                            </button>
                        </p>
                    )}
                    <SearchPicker
                        catalog
                        label="Channel"
                        options={publicationChannels(catalog)}
                        loading={catalogLoading}
                        allowManual={catalogError}
                        disabled={sending}
                        value={channel ? [channel] : []}
                        onChange={(ids) => editChannel(ids[0] ?? "")}
                    />
                    <MessageBuilder
                        value={content}
                        onChange={editContent}
                        disabled={sending}
                        channelLabel={channelName}
                        names={catalog}
                    />
                    <div className="actions">
                        <button type="submit" disabled={!connected || sending || locked || !channel}>
                            {sending
                                ? "Sending…"
                                : !locked
                                  ? "Send message"
                                  : submittedJob?.state === "sent"
                                    ? "Sent"
                                    : submittedJob?.state === "uncertain"
                                      ? "Maybe sent"
                                      : "Sending…"}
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
                                Write another
                            </button>
                        )}
                    </div>
                </form>
                {error && (
                    <p className="notice error" role="alert">
                        {error}
                    </p>
                )}
                {locked && submittedJob?.state === "sent" && (
                    <p className="success" role="status">
                        {`Sent to #${nameOf(submittedJob.channelId) ?? submittedJob.channelId}`}
                    </p>
                )}
                {locked && submittedJob?.state === "uncertain" && (
                    <p className="notice" role="alert">
                        <span>{trouble(submittedJob, named)}</span>
                        {problemsLink}
                    </p>
                )}
                {queued && !submittedJob && (
                    <p className="success" role="status">
                        Sending message. Check the status below
                    </p>
                )}
            </section>
            {!jobs && !jobsUnavailable && <SectionSkeleton inline label="Loading recent messages…" />}
            {jobs && jobs.length > 0 && (
                <section className="talk-more" aria-labelledby="recent-messages">
                    <h2 id="recent-messages">Sent lately</h2>
                    <Items label="Sent lately">
                        {jobs.map((job) => (
                            <Item
                                key={job.id}
                                row={`message:${job.id}`}
                                name={
                                    <Named fact={`in #${nameOf(job.channelId) ?? job.channelId}`}>
                                        {excerpt(job.content)}
                                    </Named>
                                }
                                about={trouble(job, named)}
                                mark={
                                    <Mark tone={tones[jobWording(job.state, "message").tone]}>
                                        {jobWording(job.state, "message").label}
                                    </Mark>
                                }
                            >
                                {() => (
                                    <>
                                        <FluxerMessagePreview
                                            message={job.content}
                                            channelLabel={nameOf(job.channelId)}
                                            timestampLabel={whenText(job.createdAt)}
                                            names={catalog}
                                        />
                                        <div className="actions">
                                            {content !== emptyCompose.content &&
                                            !locked &&
                                            content !== JSON.stringify(job.content) ? (
                                                <AskFirst
                                                    disabled={sending}
                                                    question="The text you are writing above was not sent and goes away"
                                                    confirm="Replace it"
                                                    onConfirm={() => writeAgain(job)}
                                                >
                                                    Write it again
                                                </AskFirst>
                                            ) : (
                                                <button
                                                    type="button"
                                                    className="secondary"
                                                    disabled={sending}
                                                    onClick={() => writeAgain(job)}
                                                >
                                                    Write it again
                                                </button>
                                            )}
                                            {job.state === "uncertain" && problemsLink}
                                        </div>
                                    </>
                                )}
                            </Item>
                        ))}
                    </Items>
                </section>
            )}
        </div>
    )
}
