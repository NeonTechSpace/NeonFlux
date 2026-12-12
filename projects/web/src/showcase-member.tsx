import type { ConvexReactClient } from "convex/react"
import { useEffect, useRef, useState } from "react"
import type { Showcase, ShowcaseContent, ShowcaseMemberOperation } from "@neonflux/contracts/showcases"
import { dashboardApi, sessionIdentity } from "./dashboard-api"
import { useLiveQuery } from "./live-query"
import { requestError } from "./request-error"
import { SectionSkeleton } from "./section-skeleton"
import { localTime } from "./time"
import { MemberRequests } from "./member-requests"

const statusText: Record<Showcase["status"], string> = {
    posting: "Being posted",
    posted: "Posted",
    unconfirmed: "Not confirmed by Fluxer. Staff can check it",
    failed: "Not posted",
}
/** Links typed one per line, as the backend expects them */
export const linkLines = (value: string) =>
    value
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)

function ShowcaseForm({
    initial,
    submitLabel,
    disabled,
    onSubmit,
    onCancel,
}: {
    initial: ShowcaseContent
    submitLabel: string
    disabled: boolean
    onSubmit: (content: ShowcaseContent) => void
    onCancel?: () => void
}) {
    const [title, setTitle] = useState(initial.title),
        [text, setText] = useState(initial.text),
        [links, setLinks] = useState(initial.links.join("\n"))
    return (
        <form
            className="role-section"
            onSubmit={(event) => {
                event.preventDefault()
                if (disabled || linkLines(links).length > 3) return
                onSubmit({ title: title.trim(), text: text.trim(), links: linkLines(links) })
            }}
        >
            <label>
                Title
                <input
                    required
                    maxLength={100}
                    value={title}
                    disabled={disabled}
                    onChange={(event) => setTitle(event.target.value)}
                />
            </label>
            <label>
                Text
                <textarea
                    required
                    maxLength={1000}
                    rows={5}
                    value={text}
                    disabled={disabled}
                    onChange={(event) => setText(event.target.value)}
                />
            </label>
            <label>
                Links, one per line
                <textarea
                    rows={3}
                    value={links}
                    disabled={disabled}
                    onChange={(event) => setLinks(event.target.value)}
                />
            </label>
            <p className="field-help">
                Up to three web addresses. The first HTTPS link to a PNG, JPEG, GIF or WebP image becomes the picture.
                You cannot upload files
            </p>
            <div className="actions">
                <button type="submit" disabled={disabled || linkLines(links).length > 3}>
                    {submitLabel}
                </button>
                {onCancel && (
                    <button type="button" className="secondary" onClick={onCancel}>
                        {disabled ? "Close editor" : "Cancel"}
                    </button>
                )}
            </div>
        </form>
    )
}

// The member view. The bot reads the member, checks the server's rules and posts, edits or deletes its message, so each request shows as pending first
type ShowcaseProps = {
    client: ConvexReactClient
    sessionToken: string
    serverId: string
    connected: boolean
}

export function ShowcaseMember(props: ShowcaseProps) {
    return <ShowcasePage key={JSON.stringify([sessionIdentity(props.sessionToken), props.serverId])} {...props} />
}
function ShowcasePage({ client, sessionToken, serverId, connected }: ShowcaseProps) {
    const [cursors, setCursors] = useState<string[]>([])
    const cursor = cursors.at(-1) ?? null
    const view = useLiveQuery(client, dashboardApi.showcaseMember, { sessionToken, serverId, cursor })
    const [sending, setSending] = useState(false),
        [notice, setNotice] = useState(""),
        [editing, setEditing] = useState<number>(),
        [closed, setClosed] = useState<string[]>([]),
        [pendingJobs, setPendingJobs] = useState<Array<{ jobId: string; operation: ShowcaseMemberOperation }>>([])
    const sendingRef = useRef(false)
    const mountedRef = useRef(true)
    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
        }
    }, [])
    const remote = view.data?.serverId === serverId ? view.data : undefined
    // Keep the submitted fields until the matching job settles, even if the subscription is slow or disconnected.
    useEffect(() => {
        if (!view.fresh || !remote || !pendingJobs.length) return
        const remaining = pendingJobs.filter(({ jobId, operation }) => {
            const job = remote.requests.find((row) => row.id === jobId)
            if (!job || job.state === "queued" || job.unconfirmed) return true
            if (job.state === "applied" && operation.type === "edit")
                setEditing((current) => (current === operation.showcaseNo ? undefined : current))
            return false
        })
        if (remaining.length !== pendingJobs.length) setPendingJobs(remaining)
    }, [remote, view.fresh, pendingJobs])
    const matches = (operation: ShowcaseMemberOperation, no?: number) =>
        operation.type === "create" ? no === undefined : operation.showcaseNo === no
    const pending = (no?: number) =>
        pendingJobs.some((item) => matches(item.operation, no)) ||
        !!remote?.requests.some((row) => (row.state === "queued" || row.unconfirmed) && matches(row.operation, no))
    // Recent requests already belong to this session's member and server. Recover a submitted draft on returning.
    const latest = (no?: number) => remote?.requests.find((job) => matches(job.operation, no))
    const creation = latest()
    const recoverCreate =
        creation && creation.state !== "applied" && creation.operation.type === "create"
            ? creation.operation
            : undefined
    const createPending = pending()
    const editor =
        editing ??
        remote?.showcases.find(({ showcaseNo, status }) => {
            const job = latest(showcaseNo)
            return (
                status !== "failed" &&
                job?.operation.type === "edit" &&
                !closed.includes(job.id) &&
                job.state !== "applied"
            )
        })?.showcaseNo
    const result = (no?: number) => {
        const job = latest(no)
        if (job?.unconfirmed)
            return (
                <p role="alert" className="notice error">
                    {job.error}
                </p>
            )
        if (pending(no)) return <p role="status">Waiting for the bot to confirm this request</p>
        return job?.state === "failed" && !closed.includes(job.id) && job.operation.type !== "delete" ? (
            <p role="alert" className="notice error">
                {job.error}
            </p>
        ) : null
    }
    async function send(operation: ShowcaseMemberOperation) {
        if (!connected || !view.fresh || sendingRef.current) return
        if (operation.type === "create" && createPending) return
        if (operation.type !== "create" && pending(operation.showcaseNo)) return
        sendingRef.current = true
        setSending(true)
        setNotice("")
        try {
            const result = await client.mutation(dashboardApi.showcaseRequest, {
                sessionToken,
                serverId,
                requestId: crypto.randomUUID(),
                operation,
            })
            if (mountedRef.current) {
                setPendingJobs((current) => [...current, { jobId: result.jobId, operation }])
            }
        } catch (cause) {
            if (mountedRef.current) setNotice(requestError(cause))
        } finally {
            sendingRef.current = false
            if (mountedRef.current) setSending(false)
        }
    }
    if (view.error)
        return (
            <section className="panel">
                <p role="alert" className="notice error">
                    Showcases are not available in this server right now. They may have been turned off, or your sign-in
                    needs a refresh
                </p>
            </section>
        )
    if (!remote) return <SectionSkeleton variant="cards" label="Loading your showcases…" />
    const { settings } = remote,
        next = view.current ? remote.nextCursor : null
    const titled = (showcaseNo: number) =>
        remote.showcases.find((row) => row.showcaseNo === showcaseNo)?.title ?? `showcase ${showcaseNo}`
    const label = (operation: ShowcaseMemberOperation) =>
        operation.type === "create"
            ? `Post ${operation.title}`
            : operation.type === "edit"
              ? `Edit ${operation.title}`
              : `Delete ${titled(operation.showcaseNo)}`
    const editContent = (row: Showcase) => {
        const job = latest(row.showcaseNo)
        return job && !closed.includes(job.id) && job.state !== "applied" && job.operation.type === "edit"
            ? job.operation
            : row
    }
    const limits = [
        settings.maxPerMember !== null ? `up to ${settings.maxPerMember} showcases per member` : "",
        settings.intervalMinutes !== null ? `one every ${settings.intervalMinutes} minutes` : "",
    ]
        .filter(Boolean)
        .join(" and ")
    return (
        <>
            <section className="panel" aria-label="Post a showcase">
                <h2>Post a showcase</h2>
                <p className="muted">
                    NeonFlux posts your showcase in{" "}
                    {settings.channelId
                        ? "the server's showcase channel"
                        : "the showcase channel once staff choose one"}
                    , with your name. The server's automod rules check the text and links, and mentions never notify
                    anyone{limits ? `. This server allows ${limits}` : ""}
                </p>
                <ShowcaseForm
                    key={recoverCreate ? creation?.id : "new"}
                    initial={recoverCreate ?? { title: "", text: "", links: [] }}
                    submitLabel="Post showcase"
                    disabled={!connected || !view.fresh || sending || createPending || !settings.channelId}
                    onSubmit={(content) => void send({ type: "create", ...content })}
                />
                {result()}
                {notice && (
                    <p role="alert" className="notice error">
                        {notice}
                    </p>
                )}
            </section>
            <section className="panel" aria-label="Your showcases">
                <h2>Your showcases</h2>
                {!remote.showcases.length && (
                    <p className="muted">{cursor ? "No older showcases" : "You have no showcases here yet"}</p>
                )}
                {remote.showcases.map((row) => (
                    <article className="mapping-row" key={row.showcaseNo}>
                        <h3>{row.title}</h3>
                        <p className="muted">
                            {statusText[row.status]}. Last changed {localTime(row.updatedAt)}
                        </p>
                        <div className="phase-stage" key={editor === row.showcaseNo ? "edit" : "view"}>
                            {editor === row.showcaseNo ? (
                                <>
                                    <ShowcaseForm
                                        initial={editContent(row)}
                                        submitLabel="Save changes"
                                        disabled={
                                            !connected ||
                                            !view.fresh ||
                                            sending ||
                                            pending(row.showcaseNo) ||
                                            row.status !== "posted"
                                        }
                                        onCancel={() => {
                                            const job = latest(row.showcaseNo)
                                            if (job)
                                                setClosed((ids) => [
                                                    ...ids.filter((id) =>
                                                        remote.requests.some((request) => request.id === id),
                                                    ),
                                                    job.id,
                                                ])
                                            setEditing(undefined)
                                        }}
                                        onSubmit={(content) =>
                                            void send({ type: "edit", showcaseNo: row.showcaseNo, ...content })
                                        }
                                    />
                                    {result(row.showcaseNo)}
                                </>
                            ) : (
                                <>
                                    <p style={{ whiteSpace: "pre-wrap" }}>{row.text}</p>
                                    {row.links.length > 0 && (
                                        <ul className="panel-list">
                                            {row.links.map((link, index) => (
                                                <li key={`${index}:${link}`}>
                                                    <a href={link} target="_blank" rel="noopener noreferrer nofollow">
                                                        {link}
                                                    </a>
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                    <div className="actions">
                                        <button
                                            type="button"
                                            className="secondary"
                                            disabled={
                                                !connected ||
                                                !view.fresh ||
                                                editor !== undefined ||
                                                sending ||
                                                pending(row.showcaseNo) ||
                                                row.status !== "posted"
                                            }
                                            onClick={() => setEditing(row.showcaseNo)}
                                        >
                                            Edit
                                        </button>
                                        <button
                                            type="button"
                                            className="secondary danger-secondary"
                                            disabled={!connected || !view.fresh || sending || pending(row.showcaseNo)}
                                            aria-label={`Delete ${row.title}`}
                                            onClick={() => void send({ type: "delete", showcaseNo: row.showcaseNo })}
                                        >
                                            {pending(row.showcaseNo) ? "Pending…" : "Delete"}
                                        </button>
                                    </div>
                                </>
                            )}
                        </div>
                    </article>
                ))}
                {(cursors.length > 0 || remote.nextCursor) && (
                    <div className="actions">
                        <button
                            type="button"
                            className="secondary"
                            disabled={!cursors.length || !view.current || editing !== undefined}
                            onClick={() => setCursors((current) => current.slice(0, -1))}
                        >
                            Newer
                        </button>
                        <button
                            type="button"
                            className="secondary"
                            disabled={!next || editing !== undefined}
                            onClick={() => {
                                if (next) setCursors((current) => [...current, next])
                            }}
                        >
                            Older
                        </button>
                    </div>
                )}
                <p className="field-help">Deleting a showcase also deletes its message in the server</p>
            </section>
            <MemberRequests requests={remote.requests} label={label} />
        </>
    )
}
