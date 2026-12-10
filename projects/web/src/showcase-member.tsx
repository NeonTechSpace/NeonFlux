import type { ConvexReactClient } from "convex/react"
import { useEffect, useRef, useState } from "react"
import type { Showcase, ShowcaseContent, ShowcaseMemberOperation } from "@neonflux/contracts/showcases"
import { dashboardApi } from "./dashboard-api"
import { useLiveQuery } from "./live-query"
import { requestError } from "./request-error"
import { SectionSkeleton } from "./section-skeleton"
import { localTime } from "./time"
import { MemberRequests } from "./member-requests"

const REQUEST_SAFETY_MS = 10_000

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
                    <button type="button" className="secondary" disabled={disabled} onClick={onCancel}>
                        Cancel
                    </button>
                )}
            </div>
        </form>
    )
}

// The member view. The bot reads the member, checks the server's rules and posts, edits or deletes its message, so each request shows as pending first
export function ShowcaseMember({
    client,
    sessionToken,
    serverId,
    connected,
}: {
    client: ConvexReactClient
    sessionToken: string
    serverId: string
    connected: boolean
}) {
    const [cursors, setCursors] = useState<string[]>([])
    const cursor = cursors.at(-1) ?? null
    const view = useLiveQuery(client, dashboardApi.showcaseMember, { sessionToken, serverId, cursor })
    const [sending, setSending] = useState(false),
        [notice, setNotice] = useState(""),
        [editing, setEditing] = useState<number>(),
        [creating, setCreating] = useState(0),
        [pendingJobs, setPendingJobs] = useState<
            Array<{ jobId: string; operation: ShowcaseMemberOperation; at: number }>
        >([])
    const sendingRef = useRef(false)
    const mountedRef = useRef(true)
    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
        }
    }, [])
    const remote = view.data
    const activePendingJobs = pendingJobs.filter(
        (item) => !(remote?.requests.some((row) => row.id === item.jobId) ?? false),
    )
    useEffect(() => {
        if (activePendingJobs.length !== pendingJobs.length) {
            setPendingJobs(activePendingJobs)
        }
    }, [activePendingJobs.length, pendingJobs.length])
    useEffect(() => {
        if (!pendingJobs.length) return
        const now = Date.now()
        const earliest = Math.min(...pendingJobs.map((item) => item.at + REQUEST_SAFETY_MS))
        const delay = Math.max(0, earliest - now)
        const timer = setTimeout(() => {
            if (!mountedRef.current) return
            const cutoff = Date.now() - REQUEST_SAFETY_MS
            setPendingJobs((current) => current.filter((item) => item.at > cutoff))
        }, delay)
        return () => clearTimeout(timer)
    }, [pendingJobs])
    const createPending =
        (remote?.requests.some((row) => row.state === "queued" && row.operation.type === "create") ?? false) ||
        activePendingJobs.some((item) => item.operation.type === "create")
    const pending = (showcaseNo: number) =>
        (remote?.requests.some(
            (row) =>
                row.state === "queued" && row.operation.type !== "create" && row.operation.showcaseNo === showcaseNo,
        ) ??
            false) ||
        activePendingJobs.some((item) => item.operation.type !== "create" && item.operation.showcaseNo === showcaseNo)
    async function send(operation: ShowcaseMemberOperation) {
        if (!connected || sendingRef.current) return false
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
            const jobId =
                result && typeof result === "object" && "jobId" in result
                    ? (result as { jobId?: unknown }).jobId
                    : undefined
            if (mountedRef.current && typeof jobId === "string" && jobId) {
                setPendingJobs((current) => [...current, { jobId, operation, at: Date.now() }])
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
                    key={creating}
                    initial={{ title: "", text: "", links: [] }}
                    submitLabel="Post showcase"
                    disabled={!connected || sending || createPending || !settings.channelId}
                    onSubmit={(content) =>
                        void send({ type: "create", ...content }).then((sent) => {
                            if (mountedRef.current && sent) setCreating((value) => value + 1)
                        })
                    }
                />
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
                        <div className="phase-stage" key={editing === row.showcaseNo ? "edit" : "view"}>
                            {editing === row.showcaseNo ? (
                                <ShowcaseForm
                                    initial={row}
                                    submitLabel="Save changes"
                                    disabled={!connected || sending || pending(row.showcaseNo)}
                                    onCancel={() => setEditing(undefined)}
                                    onSubmit={(content) =>
                                        void send({ type: "edit", showcaseNo: row.showcaseNo, ...content }).then(
                                            (sent) => {
                                                if (mountedRef.current && sent) setEditing(undefined)
                                            },
                                        )
                                    }
                                />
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
                                            disabled={!connected || sending || pending(row.showcaseNo)}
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
                            disabled={!cursors.length || !view.current}
                            onClick={() => setCursors((current) => current.slice(0, -1))}
                        >
                            Newer
                        </button>
                        <button
                            type="button"
                            className="secondary"
                            disabled={!next}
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
