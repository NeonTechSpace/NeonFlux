import { useEffect, useRef, useState } from "react"
import type { ConvexReactClient } from "convex/react"
import { isId } from "@neonflux/contracts/common"
import { deliverablePublishingContent } from "@neonflux/contracts/publishing-base"
import type { PublishingDraft } from "@neonflux/contracts/publishing"
import type { DashboardCatalog } from "@neonflux/backend/dashboard-contracts"
import { useDraftScope } from "./drafts"
import { dashboardApi } from "./dashboard-api"
import { ChoiceField } from "./configuration-fields"
import { JobStatus } from "./job-status"
import { useLiveQuery } from "./live-query"
import { MessagePreview } from "./message-builder"
import { validateMessage } from "./message-content"
import { publicationChannels } from "./catalog-options"
import { requestError } from "./request-error"
import { SearchPicker } from "./search-picker"
import { FormInputError } from "./settings-form"

const idOf = (draft: Pick<PublishingDraft, "kind" | "name">) => `${draft.kind}:${draft.name}`
/** Sends a saved draft or template to a channel through the same queue as the Messages section. What is sent is the saved
 *  version on screen at the click, and it follows live changes to that version */
export function SavedMessageSend({
    client,
    sessionToken,
    serverId,
    connected,
    catalog,
    catalogLoading,
    catalogError,
    drafts,
}: {
    client: ConvexReactClient
    sessionToken: string
    serverId: string
    connected: boolean
    catalog?: DashboardCatalog | undefined
    catalogLoading: boolean
    catalogError: boolean
    drafts: PublishingDraft[]
}) {
    const serverName = useDraftScope()?.serverName
    const { data, error: jobsError } = useLiveQuery(client, dashboardApi.messages, { sessionToken, serverId })
    const [selected, setSelected] = useState(""),
        [channel, setChannel] = useState(""),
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
    const draft = drafts.find((value) => idOf(value) === selected)
    const selectedChannelLabel = channel
        ? (catalog?.channels.find((item) => item.id === channel)?.name ??
          (isId(channel) ? `channel-${channel}` : undefined))
        : undefined
    const key = JSON.stringify({ channel, draft: selected, content: draft?.content }),
        job = data?.jobs.find((value) => value.id === sent?.jobId),
        locked = sent?.key === key && job?.state !== "failed",
        empty = draft !== undefined && !deliverablePublishingContent(draft.content),
        effectiveConnected = connected && !jobsError,
        jobStateKey = job ? `${job.id}:${job.state}` : undefined
    // A failed request sent nothing, so the same message can be requested again with a new request ID. Its status stays shown
    useEffect(() => {
        if (job?.state === "failed") request.current = undefined
    }, [jobStateKey])
    return (
        <section className="panel" aria-labelledby="saved-send-title">
            <h2 id="saved-send-title">Send a saved message</h2>
            <p className="muted">
                Pick a draft or template and a channel to send it now. The version shown below will be sent
            </p>
            {jobsError && (
                <p className="notice error" role="alert">
                    Recent message status is unavailable. Refresh your sign-in or check your server permission before
                    sending
                </p>
            )}
            {drafts.length === 0 ? (
                <p className="muted">No saved messages are loaded yet. Create a draft or template first</p>
            ) : (
                <form
                    onSubmit={async (event) => {
                        event.preventDefault()
                        if (!effectiveConnected || sendingRef.current || locked || !draft || empty) return
                        setError("")
                        let message: ReturnType<typeof validateMessage>
                        try {
                            if (!isId(channel)) throw new FormInputError("Choose a channel")
                            message = validateMessage(draft.content)
                        } catch (cause) {
                            setError(
                                cause instanceof FormInputError
                                    ? cause.message
                                    : requestError(
                                          cause,
                                          "Send request failed. Retry to check the same request safely",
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
                            if (mountedRef.current) setSent({ key, jobId: result.jobId })
                        } catch (cause) {
                            if (mountedRef.current) {
                                setError(
                                    cause instanceof FormInputError
                                        ? cause.message
                                        : requestError(
                                              cause,
                                              "Send request failed. Retry to check the same request safely",
                                          ),
                                )
                            }
                        } finally {
                            sendingRef.current = false
                            if (mountedRef.current) setSending(false)
                        }
                    }}
                >
                    <ChoiceField
                        label="Saved message"
                        value={selected}
                        disabled={sending}
                        onChange={(value) => {
                            setSelected(value)
                            setError("")
                        }}
                        options={[
                            { value: "", label: "Choose a saved message" },
                            ...drafts.map((value) => ({
                                value: idOf(value),
                                label: `${value.kind === "draft" ? "Draft" : "Template"}: ${value.name}, version ${value.revision}`,
                            })),
                        ]}
                    />
                    {draft && (
                        <MessagePreview
                            message={draft.content}
                            heading="Saved message"
                            channelLabel={selectedChannelLabel}
                        />
                    )}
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
                    {empty && (
                        <p className="notice" role="status">
                            This saved version is empty. Add content before sending
                        </p>
                    )}
                    <p aria-live="polite">
                        {serverName || "Server " + serverId} ·{" "}
                        {selectedChannelLabel
                            ? "#" + selectedChannelLabel + " (" + channel + ")"
                            : "Choose a channel from the search results"}
                    </p>
                    <div className="actions">
                        <button type="submit" disabled={!effectiveConnected || sending || locked || !draft || empty}>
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
            )}
            {error && (
                <p className="notice error" role="alert">
                    {error}
                </p>
            )}
            {sent && (
                <p className="field-help" role="status">
                    {job ? <JobStatus state={job.state} error={job.error} kind="message" /> : "Sending message"}
                </p>
            )}
        </section>
    )
}
