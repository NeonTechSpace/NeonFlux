import { useEffect, useRef, useState } from "react"
import type { ConvexReactClient } from "convex/react"
import { isId } from "@neonflux/contracts/common"
import { deliverablePublishingContent } from "@neonflux/contracts/publishing-base"
import type { PublishingDraft } from "@neonflux/contracts/publishing"
import type { DashboardCatalog } from "@neonflux/backend/dashboard-contracts"
import { dashboardApi } from "./dashboard-api"
import { JobStatus } from "./job-status"
import { useLiveQuery } from "./live-query"
import { validateMessage } from "./message-content"
import { publicationChannels } from "./catalog-options"
import { requestError } from "./request-error"
import { SearchPicker } from "./search-picker"
import { FormInputError } from "./settings-form"

/** Sends a saved message to a channel through the same queue as the Send page. What is sent is the saved version at the click, and it
 *  follows live changes to that version. While the message has unsaved edits nothing is sent, so nobody sends the older text by mistake */
export function SavedMessageSend({
    client,
    sessionToken,
    serverId,
    connected,
    catalog,
    catalogLoading,
    catalogError,
    draft,
    unsaved = false,
}: {
    client: ConvexReactClient
    sessionToken: string
    serverId: string
    connected: boolean
    catalog?: DashboardCatalog | undefined
    catalogLoading: boolean
    catalogError: boolean
    draft: PublishingDraft
    unsaved?: boolean | undefined
}) {
    const { data, error: jobsError } = useLiveQuery(client, dashboardApi.messages, { sessionToken, serverId })
    const [channel, setChannel] = useState(""),
        [sending, setSending] = useState(false),
        [error, setError] = useState(""),
        [sent, setSent] = useState<{ key: string; jobId: string }>()
    const sendingRef = useRef(false)
    const mountedRef = useRef(true)
    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
        }
    }, [])
    const request = useRef<{ key: string; id: string } | undefined>(undefined)
    const key = JSON.stringify({ channel, content: draft.content }),
        job = data?.jobs.find((value) => value.id === sent?.jobId),
        locked = sent?.key === key && job?.state !== "failed",
        empty = !deliverablePublishingContent(draft.content),
        effectiveConnected = connected && !jobsError,
        blocked = !effectiveConnected || locked || empty || unsaved,
        jobStateKey = job ? `${job.id}:${job.state}` : undefined
    // A failed request sent nothing, so the same message can be requested again with a new request ID. Its status stays shown
    useEffect(() => {
        if (job?.state === "failed") request.current = undefined
    }, [jobStateKey])
    const refused = (cause: unknown) =>
        cause instanceof FormInputError
            ? cause.message
            : requestError(cause, "Send request failed. Retry to check the same request safely")
    return (
        <section className="saved-send" aria-label={`Send ${draft.name}`}>
            {jobsError && (
                <p className="notice error" role="alert">
                    Sending is not available right now. Refresh your sign-in or check your server permission
                </p>
            )}
            <form
                onSubmit={async (event) => {
                    event.preventDefault()
                    if (sendingRef.current || blocked) return
                    setError("")
                    let message: ReturnType<typeof validateMessage>
                    try {
                        if (!isId(channel)) throw new FormInputError("Choose a channel")
                        message = validateMessage(draft.content)
                    } catch (cause) {
                        setError(refused(cause))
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
                        if (mountedRef.current) setSent({ key, jobId: result.jobId })
                    } catch (cause) {
                        if (mountedRef.current) setError(refused(cause))
                    } finally {
                        sendingRef.current = false
                        if (mountedRef.current) setSending(false)
                    }
                }}
            >
                <SearchPicker
                    catalog
                    label="Send to channel"
                    options={publicationChannels(catalog)}
                    loading={catalogLoading}
                    allowManual={catalogError}
                    disabled={sending}
                    value={channel ? [channel] : []}
                    onChange={(ids) => {
                        setChannel(ids[0] ?? "")
                        setError("")
                    }}
                />
                {(empty || unsaved) && (
                    <p className="notice" role="status">
                        {unsaved
                            ? "Save your changes first, then send"
                            : "This message is empty. Write something first"}
                    </p>
                )}
                <div className="actions">
                    <button type="submit" disabled={sending || blocked}>
                        {sending ? "Sending…" : locked ? "Sent to bot" : "Send"}
                    </button>
                    {locked && (
                        <button
                            type="button"
                            className="secondary"
                            onClick={() => {
                                request.current = undefined
                                setSent(undefined)
                            }}
                        >
                            Send it again
                        </button>
                    )}
                </div>
            </form>
            {error && (
                <p className="notice error" role="alert">
                    {error}
                </p>
            )}
            {sent && (
                <p role="status">
                    {job ? <JobStatus state={job.state} error={job.error} kind="message" /> : "Sending message"}
                </p>
            )}
        </section>
    )
}
