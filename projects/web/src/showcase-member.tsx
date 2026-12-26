import type { ConvexReactClient } from "convex/react"
import { useEffect, useRef, useState } from "react"
import type { JSX } from "react"
import type { Showcase, ShowcaseContent, ShowcaseMemberOperation } from "@neonflux/contracts/showcases"
import { dashboardApi, sessionIdentity } from "./dashboard-api"
import { useLiveQuery } from "./live-query"
import { requestError } from "./request-error"
import { SectionSkeleton } from "./section-skeleton"
import { localTime } from "./time"
import { MemberRequests } from "./member-requests"
import { AskFirst, Mark, Mine, plural, Posted, shortTime, Split } from "./form-parts"
import { hasDraft, useStoredDraft, useTextScope } from "./drafts"

const statusMarks: Record<Showcase["status"], JSX.Element> = {
    posting: <Mark tone="setup">Being posted</Mark>,
    posted: <Mark tone="on">Posted</Mark>,
    unconfirmed: <Mark tone="setup">Not confirmed by Fluxer. Staff can check it</Mark>,
    failed: <Mark tone="off">Not posted</Mark>,
}
/** Links typed one per line, as the backend expects them */
export const linkLines = (value: string) =>
    value
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)

/** The stored name of what someone wrote for a showcase, or for a new one */
const draftOf = (showcaseNo?: number) => `showcase:${showcaseNo ?? "new"}`
function ShowcaseForm({
    initial,
    showcaseNo,
    submitLabel,
    disabled,
    onSubmit,
    onCancel,
}: {
    initial: ShowcaseContent
    showcaseNo?: number | undefined
    submitLabel: string
    disabled: boolean
    /** Resolves to whether the bot has it now, so the written text need not be kept anymore */
    onSubmit: (content: ShowcaseContent) => Promise<boolean>
    onCancel?: () => void
}) {
    const [start] = useState({ title: initial.title, text: initial.text, links: initial.links.join("\n") })
    const draft = useStoredDraft(draftOf(showcaseNo), start, "Showcase"),
        { title, text, links } = draft.value
    const change = (patch: Partial<typeof start>) => {
        const next = { ...draft.value, ...patch }
        if (JSON.stringify(next) === JSON.stringify(start)) draft.clear()
        else draft.set(next)
    }
    return (
        <form
            className="role-section"
            onSubmit={(event) => {
                event.preventDefault()
                if (disabled || linkLines(links).length > 3) return
                void onSubmit({ title: title.trim(), text: text.trim(), links: linkLines(links) }).then((sent) => {
                    if (sent) draft.forget()
                })
            }}
        >
            <Split
                preview={
                    <Posted
                        message={{
                            content: "",
                            embed: {
                                author: { name: "You" },
                                title: title.trim() || "Your project",
                                description: [
                                    text.trim() || "What it is and how you made it",
                                    ...linkLines(links),
                                ].join("\n\n"),
                            },
                        }}
                    />
                }
            >
                <label>
                    Title
                    <input
                        required
                        maxLength={100}
                        value={title}
                        disabled={disabled}
                        onChange={(event) => change({ title: event.target.value })}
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
                        onChange={(event) => change({ text: event.target.value })}
                    />
                </label>
                <label>
                    Links, one per line
                    <textarea
                        rows={3}
                        placeholder={"https://example.org/picture.png\nhttps://example.org/project"}
                        value={links}
                        disabled={disabled}
                        onChange={(event) => change({ links: event.target.value })}
                    />
                    {linkLines(links).length > 3 && <span className="field-help error-text">Three links fit</span>}
                </label>
            </Split>
            <div className="actions">
                <button type="submit" disabled={disabled || linkLines(links).length > 3}>
                    {submitLabel}
                </button>
                {onCancel && (
                    <button
                        type="button"
                        className="secondary"
                        onClick={() => {
                            if (!disabled) draft.clear()
                            onCancel()
                        }}
                    >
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
    return (
        <Mine summary="My own showcases">
            {() => (
                <ShowcasePage key={JSON.stringify([sessionIdentity(props.sessionToken), props.serverId])} {...props} />
            )}
        </Mine>
    )
}
function ShowcasePage({ client, sessionToken, serverId, connected }: ShowcaseProps) {
    const [cursors, setCursors] = useState<string[]>([])
    const cursor = cursors.at(-1) ?? null,
        texts = useTextScope()
    const view = useLiveQuery(client, dashboardApi.showcaseMember, { sessionToken, serverId, cursor })
    const [sending, setSending] = useState(false),
        [notice, setNotice] = useState(""),
        [editing, setEditing] = useState<number>(),
        [closed, setClosed] = useState<string[]>([]),
        [writing, setWriting] = useState<boolean>(),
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
            if (job.state === "applied" && operation.type === "create") setWriting(undefined)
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
                (hasDraft(texts, draftOf(showcaseNo)) ||
                    (job?.operation.type === "edit" && !closed.includes(job.id) && job.state !== "applied"))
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
        if (!connected || !view.fresh || sendingRef.current) return false
        if (operation.type === "create" && createPending) return false
        if (operation.type !== "create" && pending(operation.showcaseNo)) return false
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
            return true
        } catch (cause) {
            if (mountedRef.current) setNotice(requestError(cause))
            return false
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
    if (!remote) return <SectionSkeleton label="Loading your showcases…" />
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
    // The limits show once they are reached. The newest ones are on the first page
    const kept = remote.showcases.filter((row) => row.status !== "failed"),
        nextAt =
            settings.intervalMinutes === null || cursor || !kept.length
                ? 0
                : Math.max(...kept.map((row) => row.createdAt)) + settings.intervalMinutes * 60000
    const reached =
        settings.maxPerMember !== null && !cursor && kept.length >= settings.maxPerMember
            ? `Only ${plural(settings.maxPerMember, "showcase")} at once. Delete one to post another`
            : nextAt > Date.now()
              ? `The next one can go out ${shortTime(nextAt)}`
              : ""
    // Open while there is nothing yet, and when an attempt needs another look
    const open =
        writing ??
        (createPending || Boolean(recoverCreate) || hasDraft(texts, draftOf()) || (!cursor && !remote.showcases.length))
    return (
        <>
            <h2 className="visually-hidden">Your showcases</h2>
            <section className="items" aria-label="Your showcases">
                {cursor && !remote.showcases.length && <p className="play-aside">No older showcases</p>}
                {remote.showcases.map((row) => (
                    <article className="panel play-showcase-row" key={row.showcaseNo}>
                        <header>
                            <h3>{row.title}</h3>
                            {statusMarks[row.status]}
                        </header>
                        <div className="phase-stage" key={editor === row.showcaseNo ? "edit" : "view"}>
                            {editor === row.showcaseNo ? (
                                <>
                                    <ShowcaseForm
                                        initial={editContent(row)}
                                        showcaseNo={row.showcaseNo}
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
                                            send({ type: "edit", showcaseNo: row.showcaseNo, ...content })
                                        }
                                    />
                                    {result(row.showcaseNo)}
                                </>
                            ) : (
                                <>
                                    <p className="play-showcase-text">{row.text}</p>
                                    {row.links.length > 0 && (
                                        <ul className="play-showcase-links">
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
                                        <AskFirst
                                            className="danger-secondary"
                                            disabled={!connected || !view.fresh || sending || pending(row.showcaseNo)}
                                            label={`Delete ${row.title}`}
                                            question={`${row.title} and its post in the server go away for good`}
                                            confirm="Delete both"
                                            onConfirm={() => void send({ type: "delete", showcaseNo: row.showcaseNo })}
                                        >
                                            {pending(row.showcaseNo) ? "Pending…" : "Delete"}
                                        </AskFirst>
                                        <span className="muted">Changed {localTime(row.updatedAt)}</span>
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
            </section>
            <details
                className="new-item"
                open={open}
                onToggle={(event) => {
                    if (event.currentTarget.open !== open) setWriting(event.currentTarget.open)
                }}
            >
                <summary>New showcase</summary>
                <section aria-label="Post a showcase">
                    {!settings.channelId && <p className="notice">Staff have not chosen a channel yet</p>}
                    {reached && <p className="notice">{reached}</p>}
                    <ShowcaseForm
                        key={recoverCreate ? creation?.id : "new"}
                        initial={recoverCreate ?? { title: "", text: "", links: [] }}
                        submitLabel="Post showcase"
                        disabled={!connected || !view.fresh || sending || createPending || !settings.channelId}
                        onSubmit={(content) => send({ type: "create", ...content })}
                    />
                    {result()}
                </section>
            </details>
            {notice && (
                <p role="alert" className="notice error">
                    {notice}
                </p>
            )}
            <MemberRequests requests={remote.requests} label={label} />
        </>
    )
}
