import { useEffect, useRef, useState } from "react"
import { useClosedNotices } from "./closed-notices"
import { requestError } from "./request-error"

/** A request the live list did not name by then got lost, so the page stops waiting for it */
const LOST_MS = 10_000

interface PageRequest<O> {
    id: string
    operation: O
    state: "queued" | "applied" | "failed"
    error?: string
    /** Fluxer did not confirm it, so it still waits, for staff */
    unconfirmed?: boolean
    /** It ended before this visit, so it is no news */
    old?: boolean
}
type Sent<O> = PageRequest<O> & { jobId?: string }

export const waits = (request: PageRequest<unknown> | undefined) =>
    request?.state === "queued" || request?.unconfirmed === true

/**
 * What the bot was asked on a page. Each request shows at once and goes out beside the others, and one that was refused stands there with the
 * reason until a newer one of its kind follows or it is closed. The bot and the backend still decide
 */
export function useRequests<O>({
    rows,
    kind,
    ask,
    applied,
}: {
    /** The live requests, newest first. Undefined while they load */
    rows: readonly PageRequest<O>[] | undefined
    /** What a request is about. Only the newest one about a thing says how it stands */
    kind: (operation: O) => string
    ask: (operation: O, requestId: string) => Promise<{ jobId: string }>
    /** Called once for each request that worked while the page was open */
    applied?: (operation: O) => void
}) {
    const [sent, setSent] = useState<ReadonlyArray<Sent<O>>>([]),
        [closed, close] = useClosedNotices(),
        watched = useRef(new Set<string>()),
        earlier = useRef<ReadonlySet<string>>(undefined),
        onApplied = useRef(applied)
    onApplied.current = applied
    if (rows && !earlier.current) earlier.current = new Set(rows.filter((row) => !waits(row)).map((row) => row.id))
    useEffect(() => {
        if (!rows) return
        for (const { jobId } of sent) if (jobId) watched.current.add(jobId)
        for (const row of rows)
            if (waits(row)) watched.current.add(row.id)
            else if (watched.current.delete(row.id) && row.state === "applied") onApplied.current?.(row.operation)
        const known = new Set(rows.map((row) => row.id))
        if (sent.some(({ jobId }) => jobId && known.has(jobId)))
            setSent((current) => current.filter(({ jobId }) => !jobId || !known.has(jobId)))
    }, [rows, sent])
    useEffect(() => {
        if (!sent.some(({ jobId }) => jobId)) return
        const timer = setTimeout(() => setSent((current) => current.filter(({ jobId }) => !jobId)), LOST_MS)
        return () => clearTimeout(timer)
    }, [sent])
    /** Resolves to whether the bot has the request */
    async function send(operation: O): Promise<boolean> {
        const id = crypto.randomUUID(),
            settle = (change: Partial<Sent<O>>) =>
                setSent((current) => current.map((row) => (row.id === id ? { ...row, ...change } : row)))
        setSent((current) => [
            { id, operation, state: "queued" },
            ...current.filter((row) => row.state !== "failed" || kind(row.operation) !== kind(operation)),
        ])
        try {
            const { jobId } = await ask(operation, id)
            settle({ jobId })
            return true
        } catch (cause) {
            settle({ state: "failed", error: requestError(cause) })
            return false
        }
    }
    const known = new Set(rows?.map((row) => row.id)),
        open = new Map<string, PageRequest<O>>()
    for (const row of [...sent.filter(({ jobId }) => !jobId || !known.has(jobId)), ...(rows ?? [])])
        if (!open.has(kind(row.operation)))
            open.set(kind(row.operation), earlier.current?.has(row.id) ? { ...row, old: true } : row)
    // What worked shows in the page itself
    for (const [about, row] of open)
        if (closed.has(row.id) || (!waits(row) && row.state === "applied")) open.delete(about)
    return {
        /** The newest request about each thing, while it waits or did not work, newest first */
        open: open as ReadonlyMap<string, PageRequest<O>>,
        send,
        close,
    }
}

/** Why a request did not work, beside the thing it was about */
export function Refused({
    request,
    close,
}: {
    request: PageRequest<unknown> | undefined
    close: (id: string) => void
}) {
    if (request?.state !== "failed") return null
    return (
        <p className={request.old ? "notice" : "notice error"} role={request.old ? "status" : "alert"}>
            <span>{request.error}</span>
            {!request.unconfirmed && (
                <button type="button" className="quiet" onClick={() => close(request.id)}>
                    Close
                </button>
            )}
        </p>
    )
}

/** What a member asked for that still waits or did not work, where the page has no better place for it */
export function MemberRequests<O>({
    requests,
    label,
    close,
    className = "panel request-list",
}: {
    requests: readonly PageRequest<O>[]
    label: (operation: O) => string
    close: (id: string) => void
    className?: string
}) {
    if (!requests.length) return null
    return (
        <ul className={className} aria-label="Not done yet">
            {requests.map((row) => (
                <li key={row.id}>
                    <strong>{label(row.operation)}</strong>
                    <span className="muted">
                        {row.unconfirmed
                            ? "Fluxer did not confirm it"
                            : row.state === "queued"
                              ? "Waiting for the bot"
                              : "Did not work"}
                    </span>
                    {row.error && <p className="error-text">{row.error}</p>}
                    {!waits(row) && (
                        <button type="button" className="quiet" onClick={() => close(row.id)}>
                            Close
                        </button>
                    )}
                </li>
            ))}
        </ul>
    )
}
